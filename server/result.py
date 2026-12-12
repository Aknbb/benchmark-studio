"""Read the versioned local result contract without extracting archive files."""

from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from io import BytesIO
import json
import math
from pathlib import Path
import re
import struct
from tempfile import SpooledTemporaryFile
from typing import BinaryIO
from uuid import UUID
from zipfile import BadZipFile, ZIP_STORED, ZipFile, ZipInfo
import zlib

from jsonschema import Draft202012Validator, FormatChecker
from .resource_load import consistent_resource_load

ROOT = Path(__file__).resolve().parents[1]
MEMBER_LIMITS = {
    "result.json": 8 * 1024 * 1024,
    "integrity.json": 2048,
    "capture.png": 64 * 1024 * 1024,
}
ZIP_LIMIT = sum(MEMBER_LIMITS.values()) + 4096
SUITE_LIMIT = 256 * 1024 * 1024
SUITE_MAX_RUNS = 4096
SUITE_MANIFEST_LIMIT = 4096
RUN_ARCHIVE = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.benchmark\.zip")
APPLICATION_ID = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}")
RESULT_SCHEMA = Draft202012Validator(
    json.loads((ROOT / "schemas" / "result-v1.schema.json").read_text(encoding="utf-8")),
    format_checker=FormatChecker(),
)
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PIXEL_LIMIT = 16_777_216


class InvalidResult(ValueError):
    pass


class SuiteArchiveRequired(InvalidResult):
    pass


@dataclass(frozen=True)
class SuiteMember:
    entry: ZipInfo
    run_id: str
    digest: str
    recorded: str
    offset: int
    result_size: int
    image_size: int
    scope: dict


@dataclass(frozen=True)
class ValidatedSuite:
    id: str
    digest: str
    members: tuple[SuiteMember, ...]
    archive: ZipFile
    cache: BinaryIO

    def load(self, member):
        self.cache.seek(member.offset)
        result = json.loads(self.cache.read(member.result_size))
        image = self.cache.read(member.image_size) if member.image_size else None
        return self.archive.read(member.entry), (result, member.recorded, member.digest, image)


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


LIVENESS_SOURCES = ("win32_window_message_pump", "chrome_cdp_renderer_main_thread")
LIVENESS_REASONS = ("target_liveness_unavailable", "target_liveness_insufficient_evidence", "target_liveness_observation_interrupted")


def target_liveness(reading):
    if not isinstance(reading, dict) or "reason" not in reading:
        return None
    source, status, count, missed, reason = (reading.get(key) for key in (
        "source", "status", "samples", "unresponsiveSamples", "reason",
    ))
    if (source not in LIVENESS_SOURCES or status not in ("responsive", "unresponsive", "unknown")
            or type(count) is not int or type(missed) is not int or not 0 <= missed <= count <= 4096):
        return None
    if (status == "unknown" and reason not in LIVENESS_REASONS
            or status != "unknown" and reason is not None
            or status == "responsive" and (count < 2 or missed != 0)
            or status == "unresponsive" and missed < 2):
        return None
    return {"source": source, "status": status, "samples": count, "unresponsiveSamples": missed, "reason": reason}


def _unique_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError("duplicate JSON key")
        value[key] = item
    return value


def _number(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("non-finite JSON number")
    return number


def _integer(value):
    number = int(value)
    if abs(number) >= 2**64:
        raise ValueError("oversize JSON integer")
    return number


def strict_json(data):
    return json.loads(
        data.decode("utf-8"),
        object_pairs_hook=_unique_object,
        parse_float=_number,
        parse_int=_integer,
        parse_constant=_number,
    )


def _open_zip(body):
    if not body.startswith(b"PK\x03\x04") or len(body) > ZIP_LIMIT:
        raise InvalidResult("Choose a valid benchmark result ZIP.")
    tail = body.rfind(b"PK\x05\x06", max(0, len(body) - (22 + 4096)))
    if tail < 0 or tail + 22 > len(body):
        raise InvalidResult("The ZIP file directory is missing.")
    _, disk, index_disk, local_entries, total_entries, index_size, index_at, comment = struct.unpack_from("<4s4H2IH", body, tail)
    if (
        disk or index_disk or local_entries != total_entries or not 2 <= total_entries <= 3
        or index_size > 4096 or index_at + index_size != tail or tail + 22 + comment != len(body)
    ):
        raise InvalidResult("The ZIP file directory is invalid.")
    with ZipFile(BytesIO(body)) as archive:
        entries = archive.infolist()
        names = {entry.filename for entry in entries}
        if len(names) != total_entries or len(entries) != total_entries or not {"result.json", "integrity.json"} <= names <= MEMBER_LIMITS.keys():
            raise InvalidResult("The ZIP contains an unexpected or duplicate file.")
        contents = {}
        for entry in entries:
            limit = MEMBER_LIMITS[entry.filename]
            if (
                entry.orig_filename != entry.filename
                or entry.file_size > limit
                or entry.compress_type != ZIP_STORED
                or entry.flag_bits & 1
                or entry.compress_size != entry.file_size
            ):
                raise InvalidResult("The ZIP contains an incorrectly encoded file.")
            with archive.open(entry) as stream:
                data = stream.read(limit + 1)
            if len(data) != entry.file_size:
                raise InvalidResult("The ZIP contains a file with an invalid size.")
            contents[entry.filename] = data
        return contents


def _upload_directory(stream):
    size = stream.seek(0, 2)
    if not 22 <= size <= SUITE_LIMIT:
        raise InvalidResult("The benchmark upload ZIP has an invalid size.")
    stream.seek(0)
    if stream.read(4) != b"PK\x03\x04":
        raise InvalidResult("Choose a valid benchmark upload ZIP.")
    start = max(0, size - (22 + 4096))
    stream.seek(start)
    end = stream.read(size - start)
    tail = end.rfind(b"PK\x05\x06")
    if tail < 0 or tail + 22 > len(end):
        raise InvalidResult("The ZIP file directory is missing.")
    _, disk, index_disk, local, total, index_size, index_at, comment = struct.unpack_from("<4s4H2IH", end, tail)
    if (disk or index_disk or local != total or not 2 <= total <= SUITE_MAX_RUNS + 1
            or index_size > 1024 * 1024 or index_at + index_size != start + tail
            or tail + 22 + comment != len(end)):
        raise InvalidResult("The ZIP file directory is invalid.")
    return total, size


def _suite_members(archive, cache, entries):
    manifest = entries["suite.json"]
    for entry in entries.values():
        name = entry.filename
        limit = SUITE_MANIFEST_LIMIT if entry == manifest else ZIP_LIMIT
        if (entry.orig_filename != name or not 0 < entry.file_size <= limit
                or entry.compress_type != ZIP_STORED or entry.compress_size != entry.file_size
                or entry.flag_bits & ~0x0808 or (entry != manifest and not RUN_ARCHIVE.fullmatch(name))):
            raise InvalidResult("The benchmark suite ZIP contains an invalid file.")
    control = strict_json(archive.read(manifest))
    if (not isinstance(control, dict) or control.keys() - {"applicationId"} != {"schemaVersion", "suiteId", "count"}
            or type(control["schemaVersion"]) is not int or control["schemaVersion"] != 1
            or type(control["suiteId"]) is not str or str(UUID(control["suiteId"])) != control["suiteId"]
            or type(control["count"]) is not int or control["count"] != len(entries) - 1):
        raise InvalidResult("The benchmark suite manifest is invalid or incomplete.")
    application_id = control.get("applicationId")
    if "applicationId" in control and (not isinstance(application_id, str) or not APPLICATION_ID.fullmatch(application_id)):
        raise InvalidResult("The benchmark suite application ID is invalid.")
    suite_id = control["suiteId"]
    count = control["count"]
    members = {}
    context = None
    retry_source = None
    retry_slots = set()
    for name, entry in entries.items():
        if entry == manifest:
            continue
        result, recorded, digest, image = read_package(archive.read(entry))
        if result.get("applicationId") != application_id:
            raise InvalidResult("All benchmark suite members must match the suite application scope.")
        if members and result.get("benchmarkPeriod") != context:
            raise InvalidResult("All measurements must use the same benchmark period and client package.")
        context = result.get("benchmarkPeriod")
        retry = result.get("benchmarkRetry")
        parent = retry["suiteId"] if retry else None
        if (members and parent != retry_source) or (retry and retry["slot"] in retry_slots):
            raise InvalidResult("Selected repeat measurements must use distinct steps from the same original suite.")
        retry_source = parent
        if retry:
            retry_slots.add(retry["slot"])
        scope = {key: result[key] for key in ("target", "scenario", "applicationId", "benchmarkPeriod", "data") if key in result}
        run_id = result["runId"]
        member = result.get("benchmarkSuite")
        metrics = result["metrics"]
        if (not member or member["id"] != suite_id or member["count"] != count or member["index"] in members
                or name != f"{run_id}.benchmark.zip" or metrics["status"] not in {"complete", "partial"}
                or metrics["reason"] == "target_exited_early"):
            raise InvalidResult("The benchmark suite contains an incomplete, duplicate, or unrelated result.")
        data = json_bytes(result)
        offset = cache.tell()
        if offset + len(data) + len(image or b"") > SUITE_LIMIT:
            raise InvalidResult("The validated benchmark suite exceeds its size limit.")
        cache.write(data)
        if image is not None:
            cache.write(image)
        members[member["index"]] = SuiteMember(entry, run_id, digest, recorded, offset, len(data), len(image or b""), scope)
    ordered = tuple(members[index] for index in range(1, count + 1))
    digest = sha256(b"".join(bytes.fromhex(member.digest) for member in ordered)).hexdigest()
    return ValidatedSuite(suite_id, digest, ordered, archive, cache)


def _read_upload(stream, archive, cache, count, size):
    try:
        entries = {entry.filename: entry for entry in archive.infolist()}
        if len(entries) != count or len(archive.infolist()) != count:
            raise InvalidResult("The benchmark upload ZIP contains duplicate files.")
        if "suite.json" in entries:
            return _suite_members(archive, cache, entries)
        if size > ZIP_LIMIT:
            raise InvalidResult("The standalone result ZIP exceeds its size limit.")
        stream.seek(0)
        body = stream.read(size)
        parsed = read_package(body)
        if parsed[0].get("benchmarkSuite") is not None:
            raise SuiteArchiveRequired("Upload the completed benchmark suite ZIP to submit its results together.")
        return body, parsed
    except InvalidResult:
        raise
    except (BadZipFile, KeyError, RuntimeError, ValueError, RecursionError, EOFError, NotImplementedError) as error:
        raise InvalidResult("The benchmark upload ZIP could not be read.") from error


@contextmanager
def read_upload(stream):
    count, size = _upload_directory(stream)
    try:
        archive = ZipFile(stream)
    except (BadZipFile, ValueError) as error:
        raise InvalidResult("The benchmark upload ZIP could not be read.") from error
    with archive, SpooledTemporaryFile(max_size=8 * 1024 * 1024) as cache:
        yield _read_upload(stream, archive, cache, count, size)


def _clean_png(data, capture):
    """Check the required PNG chunks and keep only pixels and palette data."""
    if not data.startswith(PNG_SIGNATURE):
        raise InvalidResult("The screenshot must be a valid PNG.")
    view = memoryview(data)
    pos = len(PNG_SIGNATURE)
    chunks = []
    compressed = []
    chunk_count = 0
    groups = 0
    header = palette = transparency = None
    saw_end = False
    inflate_size = None
    row_bytes = None
    while pos + 12 <= len(view):
        chunk_count += 1
        if chunk_count > 16384:
            raise InvalidResult("The PNG contains too many chunks.")
        size, kind = struct.unpack_from(">I4s", view, pos)
        end = pos + size + 12
        if end > len(view) or not re.fullmatch(rb"[A-Za-z]{4}", kind):
            raise InvalidResult("A PNG chunk is invalid.")
        payload = view[pos + 8 : end - 4]
        expected = struct.unpack_from(">I", view, end - 4)[0]
        if (zlib.crc32(payload, zlib.crc32(kind)) & 0xffffffff) != expected:
            raise InvalidResult("A PNG checksum is invalid.")
        if header is None and kind != b"IHDR":
            raise InvalidResult("The PNG header is missing.")
        if kind == b"IHDR":
            if header is not None or size != 13:
                raise InvalidResult("The PNG header is invalid.")
            width, height, depth, color, compression, filtering, interlace = struct.unpack(">IIBBBBB", payload)
            channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
            depths = {0: (1, 2, 4, 8, 16), 2: (8, 16), 3: (1, 2, 4, 8), 4: (8, 16), 6: (8, 16)}
            if (
                not (0 < width <= 8192 and 0 < height <= 8192 and width * height <= PIXEL_LIMIT)
                or (width, height) != (capture["width"], capture["height"])
                or depth not in depths.get(color, ())
                or any((compression, filtering, interlace))
            ):
                raise InvalidResult("The PNG has invalid dimensions or a disallowed pixel format.")
            row_bytes = (width * channels[color] * depth + 7) // 8 + 1
            inflate_size = row_bytes * height
            if inflate_size > PIXEL_LIMIT * 4 + height:
                raise InvalidResult("The PNG pixel data exceeds the allowed limit.")
            header = True
            chunks.append(view[pos:end])
        elif kind == b"PLTE":
            if palette is not None or groups or color in (0, 4) or not (0 < size <= 768 and size % 3 == 0):
                raise InvalidResult("The PNG color palette is invalid.")
            palette = size // 3
            if color == 3 and palette > 2**depth:
                raise InvalidResult("The PNG color palette does not match its bit depth.")
            chunks.append(view[pos:end])
        elif kind == b"tRNS":
            expected_sizes = {0: (2,), 2: (6,), 3: range(1, (palette or 0) + 1)}
            if transparency is not None or groups or size not in expected_sizes.get(color, ()):
                raise InvalidResult("The PNG transparency data is invalid.")
            transparency = True
            chunks.append(view[pos:end])
        elif kind == b"IDAT":
            if groups == 2 or (color == 3 and palette is None):
                raise InvalidResult("The PNG pixel chunks are invalid.")
            groups = 1
            compressed.append(payload)
            chunks.append(view[pos:end])
        elif kind == b"IEND":
            if size or end != len(view) or not compressed:
                raise InvalidResult("The PNG has an invalid end marker.")
            saw_end = True
            chunks.append(view[pos:end])
            break
        else:
            if kind[0] < ord("a") or kind in (b"acTL", b"fcTL", b"fdAT"):
                raise InvalidResult("The PNG pixel format is unsupported.")
            if groups == 1:
                groups = 2
        pos = end
    if not saw_end:
        raise InvalidResult("The PNG pixel data is incomplete.")
    decoder = zlib.decompressobj()
    pixels = decoder.decompress(b"".join(compressed), inflate_size + 1)
    if (
        len(pixels) != inflate_size
        or not decoder.eof
        or decoder.unused_data
        or any(filter_type > 4 for filter_type in pixels[::row_bytes])
    ):
        raise InvalidResult("The PNG pixel data is invalid.")
    return b"".join((PNG_SIGNATURE, *chunks))


def _repair_early_exit_ram_percent(result):
    # The 0.7.2 PowerShell helper serialized its empty final percentage as an empty object.
    if not isinstance(result, dict) or result.get("runnerVersion") != "0.7.2":
        return
    metrics = result.get("metrics")
    if not isinstance(metrics, dict) or (metrics.get("status"), metrics.get("reason")) != (
        "partial", "target_exited_early",
    ):
        return
    samples = metrics.get("samples")
    if not isinstance(samples, list) or not samples:
        return
    final = samples[-1]
    if isinstance(final, dict) and final.get("ramPercent") == {} and final.get("ramBytes") is None and (
        final.get("processIds") == [] and final.get("ramReason") == "target_processes_unavailable"
    ):
        final["ramPercent"] = None


def _validate_frame_times(stream, duration):
    times = stream.get("frameTimes")
    if times is None:
        return
    percentiles = [times[key] for key in ("p50Ms", "p95Ms", "p99Ms") if times[key] is not None]
    if (stream["reason"] is not None or stream["fps"] is None or stream["count"] is None
            or stream.get("windowMs") != duration or times["sampleCount"] != max(0, stream["count"] - 1)
            or percentiles != sorted(percentiles) or (percentiles and percentiles[-1] >= duration)
            or ("p95Ms" in stream and stream["p95Ms"] != times["p95Ms"])):
        raise InvalidResult("Frame-time percentiles, sample count or measurement window are inconsistent.")


def observed_frame_rate(metrics, duration):
    """Return a conservative rate over the configured window when the terminal count was lost."""
    report = metrics.get("applicationFrames")
    trace = metrics.get("frameTimeline")
    timing = metrics.get("timing")
    if not all(isinstance(section, dict) for section in (report, trace, timing)):
        return None
    elapsed = timing.get("elapsedMs")
    if (metrics.get("fpsMethod") != "custom" or metrics.get("status") != "partial"
            or metrics.get("reason") != "custom_frame_report_missing" or report.get("reason") != metrics["reason"]
            or any(report.get(key) is not None for key in ("fps", "count", "windowMs"))
            or type(duration) is not int or not 1000 <= duration <= 600000
            or type(elapsed) not in (int, float) or elapsed < duration or (isinstance(elapsed, float) and not math.isfinite(elapsed))
            or type(trace.get("version")) is not int or trace["version"] != 1 or trace.get("complete") is not False
            or not isinstance(report.get("source"), str) or not report["source"] or trace.get("source") != report["source"]):
        return None
    start, end, events = (trace.get(key) for key in ("startMs", "endMs", "frameMs"))
    if (type(start) is not int or type(end) is not int or not 0 <= start <= end <= duration
            or not isinstance(events, list) or not 1 <= len(events) <= 65536):
        return None
    previous = start
    for stamp in events:
        if type(stamp) is not int or not previous <= stamp <= end or stamp >= duration:
            return None
        previous = stamp
    return {"kind": "lower_bound", "count": len(events), "windowMs": duration, "fps": len(events) * 1000 / duration}


def _validate_timeline(metrics, duration):
    capture = metrics["capture"]
    if "pixelsReadAtMs" in capture and (not capture["file"] or capture["atMs"] is None
                                       or capture["pixelsReadAtMs"] < capture["atMs"]):
        raise InvalidResult("The recorded pixel read precedes capture or lacks an image.")
    live = metrics.get("targetLiveness") or {}
    checks = live.get("checks")
    if checks is not None:
        previous_end = 0
        for check in checks:
            if not previous_end <= check["startMs"] <= check["endMs"] <= duration:
                raise InvalidResult("Response checks overlap or exceed the measurement window.")
            previous_end = check["endMs"]
        if len(checks) != live["samples"] or sum(c["outcome"] == "timeout" for c in checks) != live["unresponsiveSamples"]:
            raise InvalidResult("Response check events and totals disagree.")
    timeline = metrics.get("frameTimeline")
    if "observedFrameRate" in metrics:
        submitted = metrics["observedFrameRate"]
        expected = observed_frame_rate(metrics, duration)
        if (expected is None or type(submitted["count"]) is not int or type(submitted["windowMs"]) is not int
                or any(submitted[key] != expected[key] for key in ("kind", "windowMs", "count"))
                or not math.isclose(submitted["fps"], expected["fps"], rel_tol=1e-12)):
            raise InvalidResult("Observed frame rate does not match the timeline and configured window.")
    if timeline is None:
        return
    method = metrics.get("fpsMethod")
    stream = metrics.get({"custom": "applicationFrames", "presentmon": "frames"}.get(method)) or {}
    start, end, events = timeline["startMs"], timeline["endMs"], timeline["frameMs"]
    if not 0 <= start <= end <= duration or timeline["source"] != stream.get("source"):
        raise InvalidResult("Frame timeline source or coverage does not match the measurement.")
    previous = start
    for stamp in events:
        if not previous <= stamp <= end:
            raise InvalidResult("Frame events are unordered or outside the observed interval.")
        previous = stamp
    count = stream.get("count")
    if ((count is not None and len(events) > count)
            or (timeline["complete"] and (count is None or end != duration or stream.get("reason") is not None))
            or (method == "presentmon" and (count is None or start != 0 or
                (timeline["complete"] and len(events) != count)))):
        raise InvalidResult("Frame timeline coverage disagrees with the selected frame counter.")


def read_package(body):
    try:
        files = _open_zip(body)
        index = strict_json(files.pop("integrity.json"))
        indexed = index.get("members")
        if not isinstance(indexed, dict) or type(index.get("schemaVersion")) is not int or index["schemaVersion"] != 1:
            raise InvalidResult("The archive integrity manifest version is unsupported.")
        if set(indexed) != set(files):
            raise InvalidResult("The integrity manifest does not match the archive files.")
        for name, data in files.items():
            expected = indexed[name]
            if (
                not isinstance(expected, dict)
                or type(expected.get("bytes")) is not int
                or expected != {"bytes": len(data), "sha256": sha256(data).hexdigest()}
            ):
                raise InvalidResult("An archive file failed its SHA-256 or size check.")
        result = strict_json(files["result.json"])
        _repair_early_exit_ram_percent(result)
        # Early 0.1.0 probes preceded the target draw-surface handshake.
        if isinstance(result, dict) and result.get("runnerVersion") == "0.1.0":
            earlier_metrics = result.get("metrics")
            earlier_display = earlier_metrics.get("display") if isinstance(earlier_metrics, dict) else None
            if isinstance(earlier_display, dict) and "mapViewportAtReady" not in earlier_display:
                earlier_display["mapViewportAtReady"] = {
                    "width": None, "height": None, "unit": "physical_px", "source": "unavailable",
                    "reason": "target_viewport_not_reported",
                }
        error = next(RESULT_SCHEMA.iter_errors(result), None)
        if error:
            field = ".".join(map(str, error.absolute_path)) or "result.json"
            raise InvalidResult(f"The result does not match its schema ({field}).")
        draws = result["metrics"].get("applicationFrames")
        method = result["metrics"].get("fpsMethod")
        if draws and draws["reason"] is None:
            expected_source = {"web": "canvas2d_draw_complete", "java": "swing_paint_complete"}.get(result["target"]["kind"])
            if (draws["windowMs"] != result["settings"]["durationMs"]
                    or (method != "custom" and draws["source"] != expected_source)
                    or not math.isclose(draws["fps"], draws["count"] * 1000 / draws["windowMs"], rel_tol=1e-9)):
                raise InvalidResult("Application draw rate, source or measurement window is inconsistent.")
        canonical_id = str(UUID(result["runId"]))
        if result["runId"] != canonical_id:
            raise InvalidResult("The run ID must use standard UUID format.")
        suite = result.get("benchmarkSuite")
        if suite is not None and (
            suite["id"] != str(UUID(suite["id"]))
            or type(suite["index"]) is not int
            or type(suite["count"]) is not int
            or not 1 <= suite["index"] <= suite["count"] <= 4096
        ):
            raise InvalidResult("The benchmark suite ID or member index is invalid.")
        retry = result.get("benchmarkRetry")
        if retry and (retry["suiteId"] != str(UUID(retry["suiteId"])) or retry["suiteId"] == suite["id"]):
            raise InvalidResult("A selected repeat must reference its original benchmark suite.")
        application_id = result.get("applicationId")
        if "applicationId" in result and (
            not suite or not isinstance(application_id, str) or not APPLICATION_ID.fullmatch(application_id)
            or application_id != result["target"]["id"]
        ):
            raise InvalidResult("An application result requires a benchmark suite and a matching target ID.")
        recorded = datetime.fromisoformat(result["recordedUtc"].replace("Z", "+00:00"))
        if recorded.tzinfo is None:
            raise InvalidResult("The run timestamp must include a UTC offset.")
        recorded = recorded.astimezone(UTC).isoformat(timespec="microseconds")
        capture = result["metrics"]["capture"]
        settings = result["settings"]
        metrics = result["metrics"]
        liveness = metrics.get("targetLiveness")
        if liveness is not None:
            if (target_liveness(liveness) is None
                    or (liveness["samples"] > 0 and (metrics["timing"]["elapsedMs"] or 0) <= 0)
                    or (liveness["source"] == "chrome_cdp_renderer_main_thread" and result["target"]["kind"] != "web")):
                raise InvalidResult("Target responsiveness is inconsistent with the recorded probes.")
        workload = result["workload"]
        frames = metrics["frames"]
        _validate_frame_times(frames, settings["durationMs"])
        if draws is not None:
            _validate_frame_times(draws, settings["durationMs"])
        comparison = settings.get("comparison")
        if "timingProfile" in settings and (settings["timingProfile"] == "comparison") != (comparison is not None):
            raise InvalidResult("The timing profile must match the repetition settings.")
        if comparison is not None and (
            not suite or suite["count"] < comparison["repetitions"] or method not in {"presentmon", "custom"}
            or any(type(comparison[key]) is not int for key in ("seed", "repetition", "repetitions"))
            or (method == "presentmon" and "windowMs" not in frames)
        ):
            raise InvalidResult("A repeated measurement requires a benchmark suite and an identified FPS source.")
        if method == "presentmon" and "windowMs" in frames:
            if frames["fps"] is None:
                if not frames["reason"] or frames["windowMs"] is not None:
                    raise InvalidResult("Unavailable PresentMon FPS requires a reason and no measurement window.")
            elif (frames["windowMs"] != settings["durationMs"] or not frames["pid"] or not frames["swapChain"]
                  or frames["count"] is None
                  or not math.isclose(frames["fps"], frames["count"] * 1000 / frames["windowMs"], rel_tol=1e-9)):
                raise InvalidResult("PresentMon FPS, attribution or measurement window is inconsistent.")
        hud = metrics.get("hudFps")
        if hud and hud["count"] > hud["attempts"]:
            raise InvalidResult("HUD FPS sample count exceeds the number of attempts.")
        if (
            settings["durationMs"] not in range(1000, 600001)
            or settings["warmupMs"] > 120000
            or settings["captureMs"] >= settings["durationMs"]
            or settings["requestedGpu"] != metrics["gpu"]["requested"]
            or result["target"]["kind"] != result["runtime"]["kind"]
            or len(metrics["samples"]) > 602
            or any(len(sample["processIds"]) > 8192 for sample in metrics["samples"])
            or (workload["kind"] == "icons" and (len(workload["rounds"]) > 600 or len(workload["missingIndices"]) > 600))
        ):
            raise InvalidResult("The run settings or number of samples exceed the allowed limits.")
        if not consistent_resource_load(result):
            raise InvalidResult("The resource assessment is inconsistent with the recorded samples or rendering adapter.")
        _validate_timeline(metrics, settings["durationMs"])
        png = files.get("capture.png")
        if (png is not None) != (capture["file"] == "capture.png") or (png is None and not capture["reason"]):
            raise InvalidResult("The screenshot does not match the result manifest.")
        image = _clean_png(png, capture) if png is not None else None
        digest = sha256(json_bytes({name: indexed[name]["sha256"] for name in sorted(indexed)})).hexdigest()
        return result, recorded, digest, image
    except InvalidResult:
        raise
    except (ArithmeticError, BadZipFile, KeyError, AttributeError, ValueError, TypeError, OSError, RecursionError, EOFError, NotImplementedError, struct.error, zlib.error) as error:
        raise InvalidResult("The ZIP, JSON, or PNG could not be read.") from error
