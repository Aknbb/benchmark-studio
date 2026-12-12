"""Create the printable benchmark summary from the shared run projection."""

from datetime import UTC, datetime
from html import escape
from io import BytesIO
from pathlib import Path

from PIL import Image
import reportlab
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph, Table, TableStyle

from .reports import METADATA, TIMING, _lower_bound_text, _runs


INK = colors.HexColor("#182833")
MUTED = colors.HexColor("#425765")
ACCENT = colors.HexColor("#286A59")
LINE = colors.HexColor("#D4DEE1")
TINT = colors.HexColor("#ECF5F1")
REVERSE = colors.HexColor("#F5FAF8")
WIDTH, HEIGHT = A4
MARGIN = 38
BODY_WIDTH = WIDTH - MARGIN * 2
BODY_BOTTOM = 57
BODY_TOP = HEIGHT - 126
CAPTURE_WIDTH = BODY_WIDTH - 18
CAPTURE_HEIGHT = 315


def _register_fonts():
    directory = Path(reportlab.__file__).parent / "fonts"
    pdfmetrics.registerFont(TTFont("StudioVera", str(directory / "Vera.ttf")))
    pdfmetrics.registerFont(TTFont("StudioVeraBold", str(directory / "VeraBd.ttf")))


_register_fonts()


def _paragraph(value, *, size=8, color=INK, bold=False, limit=200):
    name = "StudioVeraBold" if bold else "StudioVera"
    supported = pdfmetrics.getFont(name).face.charToGlyph
    text = "".join(char if ord(char) in supported else ascii(char)[1:-1] for char in str(value)[:limit + 1])
    if len(text) > limit:
        text = text[:limit - 1] + "…"
    style = ParagraphStyle("Run report", fontName=name, fontSize=size, leading=size * 1.35, textColor=color)
    return Paragraph(escape(text), style)


def _number(value, unit):
    if value is None:
        return "Unavailable"
    return f"{value:.6g} {unit}" if isinstance(value, float) else f"{value} {unit}"


def _measurements(run):
    metrics = dict(run.metrics())
    cpu = metrics["CPU"]
    ram = metrics["RAM"]
    fps = metrics["FPS"]
    average_ram = ram["Average (bytes)"]
    fps_reading = "Unknown" if fps["Rate (FPS)"] is None else _number(fps["Rate (FPS)"], "FPS")
    if fps["Scope"] == "observed_frame_lower_bound":
        fps_reading = _lower_bound_text(fps["Count"], fps["Window (ms)"]) + " FPS"
    rows = [
        ("CPU average", _number(cpu["Average (%)"], "%"), cpu),
        ("RAM average", _number(average_ram / 1048576 if average_ram is not None else None, "MiB"), ram),
        ("FPS", fps_reading, fps),
    ]
    for name, reading, values in rows:
        provenance = (values.get("Method"), values["Source"], values["Scope"], values["Reason"])
        yield name, reading, " · ".join(str(value).replace("_", " ") for value in provenance if value)
    gap = run.data["run"]["gap"]
    if gap:
        after = "A frame followed" if gap["followed"] else "No further frame in the observed interval"
        yield "Longest observed frame gap", _number(gap["duration"], "ms"), f"{gap['start']}–{gap['end']} ms · {after}"
    resource = run.data["run"]["resource"]
    if resource:
        stats = resource["summary"]
        yield "Resource assessment", run.data["run"]["resource_assessment"], (
            f"Paired observations: {stats['pairedMs'] / 1000:.1f} s of {run.data['settings']['durationMs'] / 1000:g} s")
        yield "Busiest target thread", _number(stats["targetThread"]["meanPercent"], "%"), "Mean · one logical processor = 100%"
        yield "Rendering GPU 3D", _number(stats["gpu3d"]["meanPercent"], "%"), "Mean · busiest 3D engine attributed to target"
    frame_times = run.data["run"]["fps"]["frameTimes"]
    if frame_times:
        for label, key in (("Typical interval (P50)", "p50Ms"), ("95% at or below (P95)", "p95Ms"),
                           ("99% at or below (P99)", "p99Ms")):
            if frame_times[key] is not None:
                count = frame_times["sampleCount"]
                scope = "Frame intervals" if count is None else f"{count} frame intervals"
                yield label, _number(frame_times[key], "ms"), f"{scope} · {fps['Method']}"
    statistics = run.data["run"].get("repetition")
    if statistics is not None:
        comparison = run.data["settings"]["comparison"]
        yield "Comparable FPS repetitions", f"{statistics['count']} / {comparison['repetitions']}", (
            f"Repetition {comparison['repetition']} · seed {comparison['seed']} · "
            f"median {_number(statistics['median'], 'FPS')} · mean {_number(statistics['mean'], 'FPS')} · "
            f"sample standard deviation {_number(statistics['stddev'], 'FPS')} · CV {_number(statistics['cv'], '%')}"
        )


def _display(fields):
    sizes = []
    for name, label in (("Monitor", "Monitor"), ("Target content", "Target"), ("Viewport", "Viewport")):
        width, height = fields[name + " width (px)"], fields[name + " height (px)"]
        if width is not None and height is not None:
            sizes.append(f"{label} {width} × {height} px")
    return "   ·   ".join(sizes)


def _run_block(run):
    fields = run.fields((*METADATA, *TIMING))
    computer = fields["Computer"] or "Unknown computer"
    target = f"{fields['Target']} {fields['Target version']}"
    scenario = f"{fields['Scenario']} {fields['Scenario version']}"
    status = str(fields["Run status"]).capitalize()
    if fields["Status reason"]:
        status += " (" + fields["Status reason"][:100].replace("_", " ") + ")"
    scope = fields["Application ID"] or "Shared benchmark"
    identity = f"{scope}  ·  {fields['Benchmark period'][:84]}  ·  {fields['Publication']}  ·  {status}"
    columns = (134, 96, BODY_WIDTH - 230)
    rows = [
        [_paragraph(computer, size=12, color=REVERSE, bold=True, limit=100), "", ""],
        [_paragraph(f"{target} / {scenario}  ·  {identity}", color=REVERSE, limit=370), "", ""],
        [_paragraph(f"Recorded {fields['Recorded UTC']}  ·  Run {fields['Run ID']}", color=MUTED), "", ""],
        [_paragraph(
            f"Window {_number(fields['Elapsed duration (ms)'], 'ms')}  ·  "
            f"Samples {fields['Sample count']}  ·  GPU {fields['Observed GPU'] or 'Unavailable'}",
            color=MUTED,
        ), "", ""],
    ]
    geometry = _display(fields)
    if geometry:
        rows.append([_paragraph(geometry, color=MUTED), "", ""])
    system = []
    if fields["Display refresh rate (Hz)"] is not None:
        system.append(_number(fields["Display refresh rate (Hz)"], "Hz"))
    if fields["Power source"]:
        system.append({"ac": "AC power", "battery": "Battery power"}.get(fields["Power source"], "Power source unknown"))
    if fields["Rendering GPU verification"]:
        system.append("Rendering GPU " + fields["Rendering GPU verification"])
    if fields["Chrome Energy Saver preference"]:
        system.append("Chrome Energy Saver preference " + fields["Chrome Energy Saver preference"])
    if system:
        rows.append([_paragraph(" · ".join(system), color=MUTED), "", ""])
    if fields["Frame delivery"] or fields["Target responsiveness"]:
        for observation in (fields["Frame delivery"], fields["Target responsiveness"]):
            if observation:
                rows.append([_paragraph(observation, bold=True), "", ""])
        rows.append([_paragraph("CPU usage is averaged across logical processors. A waiting thread can use little CPU.", color=MUTED), "", ""])
    header_row = len(rows)
    rows.append([_paragraph(label, color=ACCENT, bold=True) for label in ("Metric", "Reading", "Source / scope / reason")])
    for metric, reading, provenance in _measurements(run):
        rows.append([_paragraph(metric), _paragraph(reading, bold=True), _paragraph(provenance, color=MUTED, limit=150)])

    block = Table(rows, colWidths=columns)
    block.setStyle(TableStyle([
        *(("SPAN", (0, row), (-1, row)) for row in range(header_row)),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 9),
        ("RIGHTPADDING", (0, 0), (-1, -1), 9),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("TOPPADDING", (0, 0), (-1, 0), 7),
        ("BOTTOMPADDING", (0, 1), (-1, 1), 7),
        ("BACKGROUND", (0, 0), (-1, 1), INK),
        ("BACKGROUND", (0, header_row), (-1, header_row), TINT),
        ("LINEBELOW", (0, header_row), (-1, -1), .35, LINE),
        ("BOX", (0, 0), (-1, -1), .5, LINE),
    ]))
    return block


def _page(document, generated, count):
    document.setFont("StudioVeraBold", 9)
    document.setFillColor(ACCENT)
    document.drawString(MARGIN, HEIGHT - 46, "BENCHMARK STUDIO")
    document.setFont("StudioVeraBold", 24)
    document.setFillColor(INK)
    document.drawString(MARGIN, HEIGHT - 74, "Benchmark measurements")
    document.setFont("StudioVera", 9)
    document.setFillColor(MUTED)
    noun = "run" if count == 1 else "runs"
    document.drawString(MARGIN, HEIGHT - 94, f"{count} {noun}   ·   Generated {generated}")
    document.drawString(MARGIN, HEIGHT - 109, "Each FPS reading identifies its source. Zero is a recorded value.")
    document.setStrokeColor(LINE)
    document.line(MARGIN, 44, WIDTH - MARGIN, 44)
    document.drawString(MARGIN, 30, "Benchmark Studio  /  Measurement report")
    document.drawRightString(WIDTH - MARGIN, 30, str(document.getPageNumber()))
    return BODY_TOP


def _capture_preview(data):
    # Bound each embedded PDF image. The Markdown ZIP carries the original validated PNG.
    preview = BytesIO()
    with Image.open(BytesIO(data), formats=["PNG"]) as original:
        pixels = original.size
        original.thumbnail((1600, 1200), Image.Resampling.LANCZOS)
        rgba = original.convert("RGBA")
        with Image.new("RGB", rgba.size, (23, 36, 45)) as matte:
            matte.paste(rgba, mask=rgba.getchannel("A"))
            matte.save(preview, "JPEG", quality=88, subsampling=0)
    preview.seek(0)
    return ImageReader(preview), pixels


def _capture_layout(document, run, data):
    title = run.capture_caption()
    try:
        image, pixels = _capture_preview(data)
        caption = _paragraph(f"{title} · {pixels[0]} × {pixels[1]} px", color=MUTED, limit=320)
        source_width, source_height = image.getSize()
        scale = min(CAPTURE_WIDTH / source_width, CAPTURE_HEIGHT / source_height, 1)
        width, height = source_width * scale, source_height * scale
    except OSError:
        caption = _paragraph(f"{title} · Stored capture could not be opened", color=MUTED)
        image, width, height = None, 0, 0
    _, caption_height = caption.wrapOn(document, CAPTURE_WIDTH, HEIGHT)
    return caption, caption_height, image, width, height


def _draw_capture(document, capture, cursor):
    caption, caption_height, image, width, height = capture
    cursor -= caption_height
    caption.drawOn(document, MARGIN + 9, cursor)
    if image is not None:
        cursor -= height + 6
        image_x = MARGIN + (BODY_WIDTH - width) / 2
        document.drawImage(image, image_x, cursor, width, height)
        document.setStrokeColor(LINE)
        document.rect(image_x, cursor, width, height)
    return cursor - 13


def write_pdf(db, path):
    count = db.execute("SELECT count(*) FROM runs").fetchone()[0]
    generated = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
    document = canvas.Canvas(str(path), pagesize=A4, pageCompression=True)
    document.setTitle("Benchmark Studio measurements")
    document.setAuthor("Benchmark Studio")

    def new_page():
        document.showPage()
        return _page(document, generated, count)

    cursor = _page(document, generated, count)
    if count == 0:
        document.drawString(MARGIN, cursor - 12, "No runs have been recorded.")
    for run in _runs(db):
        capture = None
        if run.data["run"]["capture_available"]:
            run_id = run.data["run"]["id"]
            image = db.execute("SELECT image FROM runs WHERE id=?", (run_id,)).fetchone()[0]
            capture = _capture_layout(document, run, image)
        block = _run_block(run)
        _, height = block.wrapOn(document, BODY_WIDTH, cursor)
        capture_height = capture[1] + capture[4] + 6 if capture else 0
        together = height + 13 + capture_height
        required = together if capture and together <= BODY_TOP - BODY_BOTTOM else height
        if cursor - required < BODY_BOTTOM:
            cursor = new_page()
        block.drawOn(document, MARGIN, cursor - height)
        cursor -= height + 13
        if capture:
            if cursor - capture_height < BODY_BOTTOM:
                cursor = new_page()
            cursor = _draw_capture(document, capture, cursor)
    document.save()
