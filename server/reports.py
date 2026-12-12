"""Export an administrator's read-only snapshot of recorded benchmark runs."""

from base64 import b64encode
import csv
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from heapq import merge
from io import TextIOWrapper
from itertools import chain
import json
import re
import unicodedata
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from .public import (
    FPS_METHODS, comparison_blocker, effective_fps, repetition_context, repetition_groups, repetition_statistics,
    target_liveness,
)
from .resource_load import analyze_resource_load


REPORT_TYPES = {
    "pdf": "application/pdf",
    "csv": "text/csv; charset=utf-8",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "md": "text/markdown; charset=utf-8",
    "md-zip": "application/zip",
}

METADATA = (
    ("Run ID", "run.id"),
    ("Recorded UTC", "run.recorded_utc"),
    ("Computer", "metrics.environment.computerName"),
    ("Target", "target.id"),
    ("Target version", "target.version"),
    ("Target kind", "target.kind"),
    ("Application ID", "applicationId"),
    ("Scenario", "scenario.id"),
    ("Scenario version", "scenario.version"),
    ("Benchmark period", "run.period"),
    ("Benchmark period ID", "run.sprint_id"),
    ("Period start date (UTC)", "run.period_start"),
    ("Period end date (UTC)", "run.period_end"),
    ("Run status", "metrics.status"),
    ("Status reason", "metrics.reason"),
    ("Publication", "run.publication"),
    ("Runner version", "runnerVersion"),
    ("Runtime version", "runtime.version"),
    ("Dataset version", "data.version"),
    ("Workload", "workload.kind"),
    ("Comparable configuration key", "run.comparison_key"),
    ("Comparison seed", "settings.comparison.seed"),
    ("Repetition", "settings.comparison.repetition"),
    ("Planned repetitions", "settings.comparison.repetitions"),
    ("Comparable FPS repetitions", "run.repetition.count"),
    ("Median FPS", "run.repetition.median"),
    ("Mean FPS", "run.repetition.mean"),
    ("Sample standard deviation (FPS)", "run.repetition.stddev"),
    ("FPS coefficient of variation (%)", "run.repetition.cv"),
    ("Measured frame intervals", "run.fps.frameTimes.sampleCount"),
    ("Typical frame interval (P50, ms)", "run.fps.frameTimes.p50Ms"),
    ("95% of frame intervals at or below (P95, ms)", "run.fps.frameTimes.p95Ms"),
    ("99% of frame intervals at or below (P99, ms)", "run.fps.frameTimes.p99Ms"),
    ("CPU model", "metrics.environment.cpuName"),
    ("Logical processors", "metrics.environment.logicalProcessors"),
    ("System RAM (bytes)", "metrics.environment.totalPhysicalBytes"),
    ("RAM modules", "run.memory_modules"),
    ("RAM inventory reason", "run.memory_reason"),
    ("Windows build", "metrics.environment.windowsBuild"),
    ("Display refresh rate (Hz)", "metrics.environment.displayRefreshHz"),
    ("Power source", "metrics.environment.powerSource"),
    ("Chrome Energy Saver preference", "metrics.environment.chromeEnergySaverPreference"),
    ("Rendering GPU verification", "metrics.gpu.renderer.status"),
    ("Requested GPU preference", "metrics.gpu.requested"),
    ("Observed GPU", "metrics.gpu.observed"),
    ("GPU detection method", "metrics.gpu.method"),
    ("GPU verification status", "metrics.gpu.status"),
    ("GPU detection reason", "metrics.gpu.reason"),
    ("Monitor width (px)", "metrics.display.initial.monitorWidth"),
    ("Monitor height (px)", "metrics.display.initial.monitorHeight"),
    ("Target content width (px)", "metrics.display.initial.clientWidth"),
    ("Target content height (px)", "metrics.display.initial.clientHeight"),
    ("Viewport width (px)", "metrics.display.mapViewportAtReady.width"),
    ("Viewport height (px)", "metrics.display.mapViewportAtReady.height"),
    ("Display changed", "metrics.display.changed"),
    ("Capture elapsed (ms)", "metrics.capture.atMs"),
    ("Capture available", "run.capture_available"),
    ("Frame delivery", "run.frame_delivery"),
    ("Target responsiveness", "run.response_checks"),
    ("Observed frame coverage start (ms)", "metrics.frameTimeline.startMs"),
    ("Observed frame coverage end (ms)", "metrics.frameTimeline.endMs"),
    ("Complete frame trace", "metrics.frameTimeline.complete"),
    ("Longest observed frame gap (ms)", "run.gap.duration"),
    ("Frame gap start (ms)", "run.gap.start"),
    ("Frame gap end (ms)", "run.gap.end"),
    ("Frame observed at gap end", "run.gap.followed"),
    ("Pixel read completed (ms)", "metrics.capture.pixelsReadAtMs"),
    ("Resource assessment", "run.resource_assessment"),
    ("Busiest target thread, mean (%)", "run.resource.summary.targetThread.meanPercent"),
    ("Verified rendering GPU 3D, mean (%)", "run.resource.summary.gpu3d.meanPercent"),
    ("Paired CPU and GPU observation (ms)", "run.resource.summary.pairedMs"),
    ("Host logical CPU mean (%) by group and index", "run.logical_means"),
)

TIMING = (
    ("Measurement start UTC", "metrics.timing.startUtc"),
    ("Warm-up (ms)", "metrics.timing.warmupMs"),
    ("Planned duration (ms)", "metrics.timing.plannedDurationMs"),
    ("Elapsed duration (ms)", "metrics.timing.elapsedMs"),
    ("Sample period (ms)", "metrics.timing.samplePeriodMs"),
    ("Sample count", "run.sample_count"),
)

METRICS = (
    ("cpu", "CPU", (("averagePercent", "Average (%)"), ("peakPercent", "Peak (%)"), ("seconds", "Time (s)"))),
    ("ram", "RAM", (("averageBytes", "Average (bytes)"), ("peakBytes", "Peak (bytes)"),
                    ("averagePercent", "Average (%)"), ("peakPercent", "Peak (%)"))),
    ("effective_fps", "FPS", (("fps", "Rate (FPS)"), ("method", "Method"), ("version", "Source version"),
                              ("count", "Count"), ("windowMs", "Window (ms)"))),
)

SAMPLE_FIELDS = (
    ("atMs", "Elapsed (ms)"),
    ("intervalMs", "Interval (ms)"),
    ("cpuSeconds", "CPU time (s)"),
    ("cpuPercent", "CPU (%)"),
    ("ramBytes", "RAM (bytes)"),
    ("ramPercent", "RAM (%)"),
    ("ramReason", "RAM unavailability reason"),
    ("targetThreadPercent", "Busiest target thread (% of one logical processor)"),
    ("gpu3dPercent", "Target 3D engine on rendering GPU (%)"),
)
SAMPLE_HEADERS = ("Run ID", *(label for _, label in SAMPLE_FIELDS), "Host logical CPU (%) by group and index")
PROVENANCE = (("source", "Source"), ("scope", "Scope"), ("reason", "Reason"))
HEADERS = tuple(label for label, _ in (*METADATA, *TIMING)) + tuple(
    name + " " + label for _, name, fields in METRICS for _, label in (*fields, *PROVENANCE)
)

SELECT_RUNS = """
    SELECT runs.id, runs.recorded_utc, runs.visible, runs.result, runs.summary, runs.sprint_id,
           runs.image IS NOT NULL AS capture_available,
           sprints.name AS period, sprints.start_date AS period_start, sprints.end_date AS period_end
    FROM runs LEFT JOIN sprints ON runs.sprint_id = sprints.id
    ORDER BY runs.recorded_utc DESC, runs.id
"""
SELECT_IMAGES = "SELECT id,image FROM runs WHERE image IS NOT NULL ORDER BY recorded_utc DESC,id"
TEXT_CONTROLS = dict.fromkeys(
    chain(range(32), range(127, 160), range(0x202A, 0x202F), range(0x2066, 0x206A), (0xFEFF,)),
    " ",
)
MARKDOWN_SPECIAL = re.compile(r"([\\\`*\[\]<>#|~&]|(?<!\w)_|_(?!\w))")


def _text(value):
    if not isinstance(value, str):
        return value
    clean = value.translate(TEXT_CONTROLS).encode("utf-8", "replace").decode("utf-8")
    # XLSX cells accept at most 32767 characters. Leave room for the truncation marker.
    return clean if len(clean) <= 32760 else clean[:32759] + "…"


def _get(value, path):
    for key in path.split("."):
        if value is None:
            break
        value = value.get(key)
    return _text(value)


def _modules(environment):
    modules = environment.get("memoryModules")
    if modules is None:
        return None, "not_recorded"
    # A compact structured value avoids assuming every machine has the same number of DIMMs.
    return json.dumps(modules, ensure_ascii=False, separators=(",", ":")), environment.get("memoryModulesReason")


def _fps_summary(result):
    return {
        "fps": result["effectiveFps"],
        "method": FPS_METHODS[result["effectiveFpsMethod"]],
        "reason": result["effectiveFpsReason"],
        "source": result["effectiveFpsSource"],
        "scope": result["effectiveFpsScope"],
        "count": result["effectiveFpsCount"],
        "windowMs": result["effectiveFpsWindowMs"],
        "version": result["effectiveFpsVersion"],
        "frameTimes": result["frameTimes"],
    }


def _lower_bound_text(count, window_ms):
    # Rounding up a stated minimum can claim more frames than were observed.
    whole, fraction = divmod(count * 1000 * 10_000 // window_ms, 10_000)
    return f"≥ {whole}.{fraction:04d}".rstrip("0").rstrip(".")


@dataclass
class Run:
    data: dict

    def capture_caption(self):
        target, record = self.data["target"]["id"], self.data["run"]
        caption = f"Captured target window · {target} · Run {record['id']}"
        capture = self.data["metrics"].get("capture") or {}
        if capture.get("pixelsReadAtMs") is not None:
            caption += f" · Pixels read at {capture['pixelsReadAtMs'] / 1000:.3f} s"
        elif capture.get("atMs") is not None:
            caption += f" · Single snapshot requested at {capture['atMs'] / 1000:.3f} s"
        if record["frame_delivery"] or record["response_checks"]:
            caption += ". The last frame can remain visible after drawing stops."
        return caption

    def fields(self, columns):
        return {label: _get(self.data, path) for label, path in columns}

    def metrics(self):
        metrics = self.data["metrics"]
        for key, name, fields in METRICS:
            values = self.data["run"]["fps"] if key == "effective_fps" else metrics[key]
            yield name, {label: _text(values.get(field)) for field, label in (*fields, *PROVENANCE)}

    def row(self):
        return [*self.fields((*METADATA, *TIMING)).values(),
                *(value for _, values in self.metrics() for value in values.values())]

    def samples(self):
        resource = self.data["run"]["resource"]
        for sample in self.data["metrics"]["samples"]:
            core_values = sample.get("cpuLogicalPercent")
            cores = (json.dumps(dict(zip(resource["logicalProcessors"], core_values)), separators=(",", ":"))
                     if resource and core_values else None)
            yield [self.data["run"]["id"], *(_text(sample.get(field)) for field, _ in SAMPLE_FIELDS), cores]

    def events(self):
        metrics = self.data["metrics"]
        trace = metrics.get("frameTimeline") or {}
        probes = (metrics.get("targetLiveness") or {}).get("checks") or []
        if not trace and not probes:
            return
        frames = ((ms, ms, "Displayed frame" if metrics.get("fpsMethod") == "presentmon" else "Completed frame")
                  for ms in trace.get("frameMs", []))
        checks = ((p["startMs"], p["endMs"], "Response" if p["outcome"] == "response" else "Response timeout")
                  for p in probes)
        capture = metrics.get("capture") or {}
        captures = []
        if self.data["run"]["capture_available"] and capture.get("atMs") is not None:
            captures.append((capture["atMs"], capture.get("pixelsReadAtMs"), "Screenshot acquisition"))
        for start, end, kind in merge(frames, checks, captures, key=lambda event: event[0]):
            yield [self.data["run"]["id"], kind, start, end]


def _longest_observed_gap(trace):
    if not trace or trace["endMs"] <= trace["startMs"]:
        return None
    previous = trace["startMs"]
    gap = None
    for end, followed in chain(((stamp, True) for stamp in trace["frameMs"]), [(trace["endMs"], False)]):
        duration = end - previous
        if gap is None or duration > gap["duration"]:
            gap = {"start": previous, "end": end, "duration": duration, "followed": followed}
        previous = end
    return gap


ASSESSMENTS = {
    "gpu_likely": "Likely GPU limit", "cpu_likely": "Likely CPU limit",
    "both_busy": "Sustained demand on both CPU and GPU", "no_clear_limit": "No clear sustained limit",
    "near_refresh": "Frame rate near display refresh", "unresponsive": "Target missed responsiveness checks",
    "no_frames": "Insufficient final frame-rate evidence for resource attribution", "insufficient_data": "Insufficient paired evidence",
}


def _runs(db):
    statistics = repetition_groups(json.loads(body) for (body,) in db.execute(
        "SELECT result FROM runs WHERE json_type(result,'$.settings.comparison')='object'"))
    for row in db.execute(SELECT_RUNS):
        result = json.loads(row["result"])
        reading = effective_fps(result["metrics"], result.get("settings", {}).get("durationMs"))
        comparison_key = json.loads(row["summary"]).get("comparisonKey")
        if comparison_key and comparison_blocker(result):
            comparison_key = None
        metadata = {key: row[key] for key in ("id", "recorded_utc", "sprint_id", "period", "period_start", "period_end")}
        modules, memory_reason = _modules(result["metrics"]["environment"])
        metadata.update(
            period=metadata["period"] if metadata["period"] is not None else "Standalone",
            publication="Published" if row["visible"] else "Hidden",
            comparison_key=comparison_key,
            sample_count=len(result["metrics"]["samples"]),
            memory_modules=modules,
            memory_reason=memory_reason,
            capture_available=bool(row["capture_available"]),
            fps=_fps_summary(reading),
        )
        fps = metadata["fps"]
        delivery = None
        if fps["scope"] == "observed_frame_lower_bound":
            metadata["comparison_key"] = None
            seconds = fps["windowMs"] / 1000
            unit = "frame" if fps["count"] == 1 else "frames"
            delivery = (f"The timeline recorded {fps['count']} completed {unit} in a {seconds:g} s run "
                        f"({_lower_bound_text(fps['count'], fps['windowMs'])} FPS). The final count was unavailable.")
        elif fps["reason"] == "custom_frame_report_missing":
            delivery = "The target did not return its frame count by the deadline. FPS is unknown."
        elif fps["fps"] == 0 and fps["method"] == FPS_METHODS["custom"] and fps["count"] == 0:
            window = fps["windowMs"]
            interval = f" in {window / 1000:g} s" if window is not None else ""
            delivery = f"The target reported zero completed frames{interval}."
        metadata["frame_delivery"] = delivery
        live = target_liveness(result["metrics"].get("targetLiveness"))
        checks = None
        if live and (delivery or live["status"] == "unresponsive"):
            subject = "Chrome page main thread" if live["source"] == "chrome_cdp_renderer_main_thread" else "Target window"
            if live["status"] == "unresponsive":
                checks = f"{subject} missed {live['unresponsiveSamples']} of {live['samples']} timed checks during measurement."
            elif live["status"] == "responsive":
                checks = f"{subject} answered all {live['samples']} timed checks during measurement."
        if delivery and checks is None:
            checks = "There is insufficient independent evidence to determine whether the target stalled."
        metadata["response_checks"] = checks
        metadata["gap"] = _longest_observed_gap(result["metrics"].get("frameTimeline"))
        resource = analyze_resource_load(result)
        metadata["resource"] = resource
        if resource:
            metadata["resource_assessment"] = ASSESSMENTS[resource["assessment"]]
            means = dict(zip(resource["logicalProcessors"], (v["meanPercent"] for v in resource["summary"]["logicalCpu"])))
            metadata["logical_means"] = json.dumps({k: round(v, 2) if v is not None else None for k, v in means.items()},
                                                  separators=(",", ":"))
        context = repetition_context(result, reading)
        if context:
            metadata["repetition"] = statistics.get(context["group"], repetition_statistics([]))
        result["run"] = metadata
        yield Run(result)


def _csv_cell(value):
    if isinstance(value, str) and unicodedata.normalize("NFKC", value).lstrip().startswith(("=", "+", "-", "@")):
        # Spreadsheet programs can evaluate formula-looking text even in a quoted CSV field.
        return "'" + value
    return value


def _csv(db, path):
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(HEADERS)
        for run in _runs(db):
            writer.writerow(map(_csv_cell, run.row()))


def _md_cell(value):
    if value is None:
        return ""
    return MARKDOWN_SPECIAL.sub(r"\\\1", str(value))


def _capture_id(run_id):
    # Normal run IDs are UUIDs. Defensive fallback keeps ZIP names and Markdown references safe.
    suffix = run_id if re.fullmatch(r"[a-z0-9-]{1,64}", run_id) else sha256(run_id.encode()).hexdigest()
    return "capture-" + suffix


def _write_markdown(db, stream, *, relative_images):
    generated = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
    stream.write(
        f"# Benchmark Studio measurements\n\nGenerated {generated}. Includes published and hidden runs. "
        "Each FPS reading identifies its source. Blank cells indicate unavailable data. A zero is a recorded value.\n"
    )
    found = False
    for run in _runs(db):
        found = True
        metadata = run.fields((*METADATA, *TIMING))
        name = _md_cell(metadata["Computer"]) or "Unknown computer"
        stream.write(f"\n## {name} / {_md_cell(metadata['Scenario'])}\n\n")
        for label, value in metadata.items():
            if value is not None:
                stream.write(f"- **{label}** {_md_cell(value)}\n")
        if metadata["Frame delivery"] or metadata["Target responsiveness"]:
            stream.write("\nCPU usage is averaged across logical processors. A thread waiting for work or a resource can use little CPU.\n")
        stream.write("\n| Metric | Reading | Source | Scope | Reason |\n| --- | --- | --- | --- | --- |\n")
        for metric, values in run.metrics():
            details = [values[label] for _, label in PROVENANCE]
            for label, value in tuple(values.items())[:-len(PROVENANCE)]:
                if metric == "FPS" and label == "Rate (FPS)" and values["Scope"] == "observed_frame_lower_bound":
                    value = _lower_bound_text(values["Count"], values["Window (ms)"])
                cells = map(_md_cell, (metric + " " + label, value, *details))
                stream.write("| " + " | ".join(cells) + " |\n")
        if metadata["Capture available"]:
            capture_id = _capture_id(metadata["Run ID"])
            caption = _md_cell(run.capture_caption())
            destination = f"(screenshots/{capture_id}.png)" if relative_images else f"[{capture_id}]"
            stream.write(f"\n**{caption}**\n\n![{caption}]{destination}\n")
    if not found:
        stream.write("\nNo runs have been recorded.\n")


def _markdown(db, path):
    with path.open("w", encoding="utf-8", newline="\n") as stream:
        _write_markdown(db, stream, relative_images=False)
        stream.write("\n")
        for run_id, image in db.execute(SELECT_IMAGES):
            stream.write(f"[{_capture_id(run_id)}]: data:image/png;base64,")
            data = memoryview(image)
            chunk_size = 192 * 1024  # Multiples of three avoid padding inside the data URI.
            for offset in range(0, len(image), chunk_size):
                stream.write(b64encode(data[offset:offset + chunk_size]).decode("ascii"))
            stream.write("\n")


def _markdown_zip(db, path):
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        with archive.open("benchmark-measurements.md", "w", force_zip64=True) as markdown:
            with TextIOWrapper(markdown, encoding="utf-8", newline="\n") as stream:
                _write_markdown(db, stream, relative_images=True)
        for run_id, image in db.execute(SELECT_IMAGES):
            archive.writestr(f"screenshots/{_capture_id(run_id)}.png", image, compress_type=ZIP_STORED)


def _xlsx_sheet(book, name, headers, rows):
    from openpyxl.cell import WriteOnlyCell
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    def start(sheet_number):
        title = name if sheet_number == 1 else f"{name} {sheet_number}"
        sheet = book.create_sheet(title)
        sheet.freeze_panes = "B2"
        dark = PatternFill("solid", fgColor="172C39")
        white = Font(color="F7FAFC", bold=True)
        cells = []
        for index, label in enumerate(headers, 1):
            column = sheet.column_dimensions[get_column_letter(index)]
            column.width = min(42, max(16, len(label) + 2))
            cell = WriteOnlyCell(sheet, value=label)
            cell.font, cell.fill = white, dark
            cell.alignment = Alignment(vertical="center", wrap_text=True)
            cells.append(cell)
        sheet.row_dimensions[1].height = 32
        sheet.append(cells)
        return sheet

    def finish(sheet, rows_written):
        sheet.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{rows_written}"
        sheet.close()

    page = 1
    rows_written = 1
    sheet = start(page)
    for values in rows:
        if rows_written == 1_048_576:
            finish(sheet, rows_written)
            page += 1
            sheet = start(page)
            rows_written = 1
        cells = []
        for value in values:
            if isinstance(value, str):
                cell = WriteOnlyCell(sheet, value=value)
                # Set strings explicitly so literal user text is never written as an Excel formula.
                cell.data_type = "s"
                cells.append(cell)
            elif isinstance(value, int) and not isinstance(value, bool) and abs(value) >= 10**15:
                cells.append(str(value))  # Excel stores only 15 significant digits in a number.
            else:
                cells.append(value)
        sheet.append(cells)
        rows_written += 1
    finish(sheet, rows_written)


def _xlsx(db, path):
    from openpyxl import Workbook

    workbook = Workbook(write_only=True)
    workbook.properties.title = "Benchmark Studio measurements"
    _xlsx_sheet(workbook, "Runs", HEADERS, (run.row() for run in _runs(db)))
    _xlsx_sheet(workbook, "Samples", SAMPLE_HEADERS, (sample for run in _runs(db) for sample in run.samples()))
    if db.execute("""SELECT 1 FROM runs WHERE json_type(result,'$.metrics.frameTimeline')='object'
                     OR json_array_length(result,'$.metrics.targetLiveness.checks')>0 LIMIT 1""").fetchone():
        _xlsx_sheet(workbook, "Timeline", ("Run ID", "Event", "Start (ms)", "End (ms)"),
                    (event for run in _runs(db) for event in run.events()))
    workbook.save(path)


def write_report(db, format, path):
    """Write a complete report from the caller's authorized SQLite read snapshot."""
    if format == "csv":
        _csv(db, path)
    elif format == "xlsx":
        _xlsx(db, path)
    elif format == "md":
        _markdown(db, path)
    elif format == "md-zip":
        _markdown_zip(db, path)
    elif format == "pdf":
        from .report_pdf import write_pdf

        write_pdf(db, path)
    else:
        raise ValueError("Unknown report format.")
