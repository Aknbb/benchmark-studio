"""Check portable report encodings and their shared measurement semantics."""

from base64 import b64decode
from copy import deepcopy
import csv
from io import BytesIO, StringIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile
import xml.etree.ElementTree as ET

from PIL import Image

from .reports import write_report
from .result_fixture import add_gpu_observation


RESULT = {
    "target": {"id": "web", "version": "1.3", "kind": "web"},
    "scenario": {"id": "icons", "version": "1.0"},
    "runnerVersion": "0.5.3",
    "runtime": {"version": "121.0"},
    "data": {"version": "1.0"},
    "workload": {"kind": "icons"},
    "metrics": {
        "status": "partial",
        "reason": "one_or_more_measurements_unavailable",
        "environment": {"computerName": "=1+1 | <img src=x> Çalışma", "memoryModules": [
            {"capacityBytes": 8589934592, "configuredSpeedMHz": 2667},
        ]},
        "timing": {"elapsedMs": 10000, "samplePeriodMs": 500},
        "gpu": {"requested": "discrete", "observed": "NVIDIA GeForce GTX 1650"},
        "display": {"initial": {"monitorWidth": 1920, "monitorHeight": 1080, "clientWidth": 1000, "clientHeight": 800},
                    "mapViewportAtReady": {"width": 1000, "height": 800}},
        "cpu": {"averagePercent": 0.0, "source": "process_cpu", "scope": "target_tree"},
        "ram": {"averageBytes": 2147483648, "source": "working_set", "scope": "target_tree"},
        "frames": {"fps": None, "reason": "presentmon_etw_permission_denied", "source": "presentmon"},
        "hudFps": {"fps": 21.2, "source": "windows_ocr_target_hud", "scope": "target_window_client", "count": 10},
        "applicationFrames": {"fps": 22.3, "source": "canvas2d_draw_complete"},
        "windowUpdates": {"rateHz": 23.4, "source": "window_capture"},
        "samples": [{"atMs": 700, "intervalMs": 700, "cpuSeconds": 0, "cpuPercent": 0,
                     "ramBytes": None, "ramPercent": None, "ramReason": "not_available"}],
    },
}
NS = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


class ReportsTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE sprints (id TEXT, name TEXT, start_date TEXT, end_date TEXT);
            CREATE TABLE runs (id TEXT, recorded_utc TEXT, visible INTEGER, result TEXT, summary TEXT, sprint_id TEXT, image BLOB);
            INSERT INTO sprints VALUES ('p1', 'Ölçüm | Haziran', '2026-06-01', '2026-06-05');
        """)

    def add_run(self, id, visible=0, period=None, result=RESULT, image=None):
        self.db.execute(
            "INSERT INTO runs VALUES (?, ?, ?, ?, '{}', ?, ?)",
            (id, "2026-06-05T10:00:00Z", visible, json.dumps(result), period, image),
        )

    def export(self, format):
        with TemporaryDirectory(ignore_cleanup_errors=False) as tmp:
            path = Path(tmp) / f"report.{format}"
            write_report(self.db, format, path)
            return path.read_bytes()

    def test_empty_collection(self):
        header, *data = list(csv.reader(StringIO(self.export("csv").decode("utf-8-sig"))))
        self.assertIn("Run ID", header)
        self.assertEqual(data, [])
        self.assertIn(b"No runs have been recorded.", self.export("md"))
        self.assertTrue(self.export("pdf").startswith(b"%PDF-"))
        with ZipFile(BytesIO(self.export("xlsx"))) as workbook:
            self.assertIsNone(workbook.testzip())
        with ZipFile(BytesIO(self.export("md-zip"))) as archive:
            self.assertEqual(archive.namelist(), ["benchmark-measurements.md"])
            self.assertIn(b"No runs have been recorded.", archive.read("benchmark-measurements.md"))

    def test_csv_exports_hud_ocr_preserves_zero_and_protects_text(self):
        self.add_run("one", visible=1, period="p1")
        mixed = deepcopy(RESULT)
        mixed["metrics"]["frames"] = {
            "fps": 76.1, "p95Ms": 12.3, "source": "presentmon", "scope": "target_window_pid_single_swap_chain",
        }
        mixed["metrics"]["hudFps"]["fps"] = 0
        self.add_run("two", result=mixed)
        presentmon = deepcopy(mixed)
        del presentmon["metrics"]["hudFps"]
        presentmon["metrics"]["fpsMethod"] = "presentmon"
        self.add_run("three", result=presentmon)
        records = {row["Run ID"]: row for row in csv.DictReader(StringIO(self.export("csv").decode("utf-8-sig")))}
        published, hidden, legacy = (records[key] for key in ("one", "two", "three"))
        self.assertEqual(published["Benchmark period"], "Ölçüm | Haziran")
        self.assertEqual(hidden["Benchmark period"], "Standalone")
        self.assertEqual([published["Publication"], hidden["Publication"]], ["Published", "Hidden"])
        self.assertEqual(published["Computer"], "'" + RESULT["metrics"]["environment"]["computerName"])
        self.assertEqual(float(published["CPU Average (%)"]), 0)
        self.assertEqual(int(published["RAM Average (bytes)"]), 2147483648)
        self.assertEqual(published["FPS Rate (FPS)"], "21.2")
        self.assertEqual(published["FPS Method"], "HUD OCR")
        self.assertEqual(published["FPS Source"], "windows_ocr_target_hud")
        self.assertEqual(hidden["FPS Rate (FPS)"], "0")
        self.assertEqual(hidden["FPS Method"], "HUD OCR")
        self.assertEqual((legacy["FPS Rate (FPS)"], legacy["FPS Method"], legacy["FPS Reason"]),
                         ("76.1", "PresentMon", ""))
        self.assertEqual(legacy["95% of frame intervals at or below (P95, ms)"], "12.3")
        self.assertEqual(hidden["95% of frame intervals at or below (P95, ms)"], "")
        self.assertEqual(legacy["99% of frame intervals at or below (P99, ms)"], "")
        self.assertNotIn("FPS P95 displayed interval (ms)", published)
        self.assertNotIn("Application draws Rate (FPS)", published)

    def test_configured_ocr_failure_never_substitutes_another_fps(self):
        failed = deepcopy(RESULT)
        failed["metrics"].update(
            fpsMethod="ocr",
            hudFps={"fps": None, "reason": "hud_ocr_no_valid_samples"},
            frames={"fps": 99.0, "source": "presentmon"},
        )
        self.add_run("one", result=failed)
        [data] = list(csv.DictReader(StringIO(self.export("csv").decode("utf-8-sig"))))
        self.assertEqual((data["FPS Rate (FPS)"], data["FPS Method"], data["FPS Reason"]),
                         ("", "HUD OCR", "hud_ocr_no_valid_samples"))

    def test_export_preserves_early_exit_as_the_missing_fps_reason(self):
        run = deepcopy(RESULT)
        run["metrics"].update(
            status="partial", reason="target_exited_early",
            hudFps={"fps": None, "reason": "hud_ocr_measurement_incomplete"},
        )
        self.add_run("one", result=run)
        [data] = list(csv.DictReader(StringIO(self.export("csv").decode("utf-8-sig"))))
        self.assertEqual((data["FPS Rate (FPS)"], data["FPS Method"], data["FPS Reason"]),
                         ("", "HUD OCR", "target_exited_early"))

    def test_missing_frame_report_and_independent_probe_are_exported_separately(self):
        run = deepcopy(RESULT)
        metrics = run["metrics"]
        metrics.update(fpsMethod="custom", reason="custom_frame_report_missing",
                       applicationFrames={"fps": None, "count": None, "reason": "custom_frame_report_missing"},
                       capture={"atMs": 10000})
        self.add_run("old", result=run)
        metrics["targetLiveness"] = {"source": "chrome_cdp_renderer_main_thread", "status": "unresponsive",
                                     "samples": 5, "unresponsiveSamples": 4, "reason": None}
        self.add_run("probed", result=run)
        rows = {row["Run ID"]: row for row in csv.DictReader(StringIO(self.export("csv").decode("utf-8-sig")))}
        self.assertEqual(rows["old"]["FPS Rate (FPS)"], "")
        self.assertIn("insufficient independent evidence", rows["old"]["Target responsiveness"])
        self.assertEqual(rows["probed"]["FPS Rate (FPS)"], "")
        self.assertIn("missed 4 of 5", rows["probed"]["Target responsiveness"])
        self.assertIn("frame count by the deadline", rows["probed"]["Frame delivery"])

    def test_partial_frame_gap_and_screenshot_use_observed_times(self):
        from openpyxl import load_workbook
        from .report_pdf import _measurements
        from .reports import _runs

        run = deepcopy(RESULT)
        run["settings"] = {"durationMs": 30_000}
        run["metrics"]["timing"]["elapsedMs"] = 30_010
        run["metrics"].update(
            fpsMethod="custom", reason="custom_frame_report_missing",
            applicationFrames={"fps": None, "count": None, "windowMs": None, "source": "draw", "reason": "custom_frame_report_missing"},
            frameTimeline={"version": 1, "source": "draw", "startMs": 20, "endMs": 700, "frameMs": [100, 300], "complete": False},
            capture={"atMs": 180, "pixelsReadAtMs": 400},
            targetLiveness={"source": "chrome_cdp_renderer_main_thread", "status": "unknown", "samples": 1,
                            "unresponsiveSamples": 1, "reason": "target_liveness_insufficient_evidence",
                            "checks": [{"startMs": 150, "endMs": 2150, "outcome": "timeout"}]},
        )
        self.add_run("partial", result=run, image=b"snapshot")
        [row] = csv.DictReader(StringIO(self.export("csv").decode("utf-8-sig")))
        self.assertEqual((row["Longest observed frame gap (ms)"], row["Frame gap start (ms)"],
                          row["Frame gap end (ms)"], row["FPS Scope"]), ("400", "300", "700", "observed_frame_lower_bound"))
        self.assertEqual((float(row["FPS Rate (FPS)"]), int(row["FPS Count"]), int(row["FPS Window (ms)"])), (2 / 30, 2, 30_000))
        book = load_workbook(BytesIO(self.export("xlsx")), read_only=True)
        self.addCleanup(book.close)
        self.assertEqual(list(book["Timeline"].values)[1:], [
            ("partial", "Completed frame", 100, 100), ("partial", "Response timeout", 150, 2150),
            ("partial", "Screenshot acquisition", 180, 400), ("partial", "Completed frame", 300, 300),
        ])
        header, reading = list(book["Runs"].values)
        self.assertEqual(reading[header.index("FPS Count")], 2)
        self.assertAlmostEqual(reading[header.index("FPS Rate (FPS)")], 2 / 30)
        for text in ("Pixels read at 0.400 s", "≥ 0.0666", "2 completed frames"):
            self.assertIn(text, self.export("md").decode())
        [pdf_fps] = [row for row in _measurements(next(_runs(self.db))) if row[0] == "FPS"]
        self.assertEqual(pdf_fps[1], "≥ 0.0666 FPS")

    def test_export_statistics_use_only_complete_matching_repetitions(self):
        for index, value, status, source, refresh in [
            (1, 10, "complete", "scene.present.v1", 60),
            (2, 30, "complete", "scene.present.v1", 60),
            (3, 99, "partial", "scene.present.v1", 60),
            (3, 98, "complete", "scene.present.v1", 60),
            (3, 97, "complete", "scene.present.v1", 60),
            (3, 88, "complete", "other.source", 60),
            (3, 77, "complete", "scene.present.v1", 120),
        ]:
            result = deepcopy(RESULT)
            result["benchmarkSuite"] = {"id": "suite-test"}
            result["settings"] = {"warmupMs": 1000, "durationMs": 1000, "captureMs": 500, "requestedGpu": "default",
                                  "comparison": {"seed": 0, "repetition": index, "repetitions": 3}}
            add_gpu_observation(result)
            metrics = result["metrics"]
            metrics.update(status=status, fpsMethod="custom", applicationFrames={
                "fps": value, "count": value, "windowMs": 1000, "source": source, "reason": None,
            })
            metrics["display"]["changed"] = False
            metrics["gpu"]["requested"] = "default"
            if value == 98:
                metrics["display"]["reason"] = "target_window_not_foreground"
            if value == 97:
                metrics["gpu"]["observedEvidence"] = None
            metrics["environment"]["displayRefreshHz"] = refresh
            self.add_run(str(value), result=result)
        rows = {row["Run ID"]: row for row in csv.DictReader(StringIO(self.export("csv").decode("utf-8-sig")))}
        for id in ("10", "30", "99"):
            self.assertEqual(rows[id]["Comparable FPS repetitions"], "2")
            self.assertEqual(rows[id]["Median FPS"], "20.0")
            self.assertEqual(rows[id]["Mean FPS"], "20")
            self.assertAlmostEqual(float(rows[id]["Sample standard deviation (FPS)"]), 2 ** 0.5 * 10)
            self.assertAlmostEqual(float(rows[id]["FPS coefficient of variation (%)"]), 2 ** 0.5 * 50)
            self.assertEqual(rows[id]["FPS Method"], "Custom FPS")
        for id in ("77", "88"):
            self.assertEqual(rows[id]["Comparable FPS repetitions"], "1")

    def test_xlsx_contains_literal_strings_and_linked_numeric_samples(self):
        self.add_run("one", period="p1")
        with ZipFile(BytesIO(self.export("xlsx"))) as workbook:
            names = ET.fromstring(workbook.read("xl/workbook.xml")).findall(".//x:sheet", NS)
            self.assertEqual([sheet.attrib["name"] for sheet in names], ["Runs", "Samples"])
            runs = ET.fromstring(workbook.read("xl/worksheets/sheet1.xml"))
            self.assertEqual(runs.findall(".//x:f", NS), [])
            computer = runs.find(".//x:c[@r='C2']/x:is/x:t", NS)
            self.assertEqual(computer.text, RESULT["metrics"]["environment"]["computerName"])
            samples = ET.fromstring(workbook.read("xl/worksheets/sheet2.xml"))
            self.assertEqual(samples.find(".//x:c[@r='A2']/x:is/x:t", NS).text, "one")
            self.assertEqual(samples.find(".//x:c[@r='D2']/x:v", NS).text, "0")
            self.assertIsNone(samples.find(".//x:c[@r='F2']", NS))
            self.assertIsNotNone(runs.find(".//x:autoFilter", NS))
            self.assertIn(b"HUD OCR", workbook.read("xl/worksheets/sheet1.xml"))
            self.assertIn(b"Typical frame interval (P50, ms)", workbook.read("xl/worksheets/sheet1.xml"))

    def test_markdown_escapes_uploaded_names_and_keeps_measurement_context(self):
        self.add_run("one", period="p1")
        content = self.export("md").decode()
        self.assertIn(r"Ölçüm \| Haziran", content)
        self.assertIn(r"\<img src=x\>", content)
        self.assertNotRegex(content, r"(?<!\\)<img")
        self.assertIn("CPU Average (%) | 0.0 | process_cpu", content)
        self.assertIn("FPS Rate (FPS) | 21.2 | windows_ocr_target_hud", content)
        self.assertIn("FPS Method | HUD OCR", content)
        self.assertNotIn("P95", content)
        self.assertIn("Run ID** one", content)
        self.assertIn("**Publication** Hidden", content)

    def test_markdown_and_pdf_include_hidden_capture(self):
        buffer = BytesIO()
        with Image.new("RGBA", (620, 348), (29, 91, 78, 255)) as image:
            image.save(buffer, "PNG")
        capture = buffer.getvalue()
        self.add_run("one", image=capture)
        self.add_run("two", visible=1)
        plain = self.export("md").decode()
        report, img = plain.split("[capture-one]: data:image/png;base64,", 1)
        self.assertIn("![Captured target window · web · Run one][capture-one]", report)
        self.assertNotIn("capture-two", plain)
        self.assertEqual(b64decode(img.strip(), validate=True), capture)
        with ZipFile(BytesIO(self.export("md-zip"))) as archive:
            self.assertIsNone(archive.testzip())
            markdown = archive.read("benchmark-measurements.md").decode()
            self.assertIn("![Captured target window · web · Run one](screenshots/capture-one.png)", markdown)
            self.assertNotIn("data:image", markdown)
            self.assertEqual(archive.namelist(), ["benchmark-measurements.md", "screenshots/capture-one.png"])
            self.assertEqual(archive.read("screenshots/capture-one.png"), capture)
        self.assertIn(b"/Subtype /Image", self.export("pdf"))

    def test_pdf_splits_paginated_report(self):
        for id in range(7):
            self.add_run(str(id), period="p1")
        document = self.export("pdf")
        self.assertTrue(document.startswith(b"%PDF-"))
        self.assertGreater(document.count(b"/Type /Page\n"), 1)
        self.assertIn(b"Benchmark Studio measurements", document)
        self.assertTrue(document.rstrip().endswith(b"%%EOF"))
