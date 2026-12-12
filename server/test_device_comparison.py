from contextlib import closing
from copy import deepcopy
from io import BytesIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from .public import project, summarize
from .result import InvalidResult, read_package
from .result_fixture import FIXTURE_ADAPTER as LUID, legacy_package, pack
from .store import Store


SUITE = "11111111-1111-4111-8111-111111111111"


def paired_run(number):
    with ZipFile(BytesIO(legacy_package(number, gpu_observed=True))) as archived:
        result = json.loads(archived.read("result.json"))
        screenshot = archived.read("capture.png")
    result["benchmarkSuite"] = {"id": SUITE, "index": number, "count": 2, "completion": "suite-archive"}
    result["data"]["sha256"].update(scenarioFile="b" * 64, targetEntry=str(number) * 64)
    result["target"]["id"] = f"viewer-{number}"
    result["metrics"]["environment"].update(displayRefreshHz=60, powerSource="ac")
    return result, screenshot


class DeviceComparisonTest(unittest.TestCase):
    def test_only_matching_workload_and_device_environment_pair(self):
        first, _ = paired_run(1)
        second, _ = paired_run(2)
        # With a known draw area, browser borders can differ from a native window.
        second["metrics"]["display"]["initial"]["clientWidth"] = 1000
        second["metrics"]["fpsMethod"] = "presentmon"
        key = summarize(first)["deviceComparisonKey"]
        self.assertRegex(key, r"^[0-9a-f]{64}$")
        self.assertEqual(summarize(second)["deviceComparisonKey"], key)

        for path, value in (
            (("benchmarkSuite", "id"), "22222222-2222-4222-8222-222222222222"),
            (("data", "sha256", "scenarioFile"), "c" * 64),
            (("settings", "durationMs"), 6000),
            (("metrics", "environment", "computerName"), "Another PC"),
            (("metrics", "environment", "displayRefreshHz"), 120),
            (("metrics", "environment", "powerSource"), "dc"),
            (("metrics", "display", "mapViewportAtReady", "width"), 1280),
            (("metrics", "gpu", "status"), "unverified"),
        ):
            with self.subTest(path=path):
                other = deepcopy(second)
                parent = other
                for field in path[:-1]:
                    parent = parent[field]
                parent[path[-1]] = value
                self.assertNotEqual(summarize(other)["deviceComparisonKey"], key)

        other = deepcopy(first)
        gpu = other["metrics"]["gpu"]
        other_luid = "0x00000000_0x00000124"
        gpu["adapters"][0]["luid"] = other_luid
        gpu["observedEvidence"]["adapters"][0]["luid"] = other_luid
        self.assertNotEqual(summarize(other)["deviceComparisonKey"], key)

    def test_evidence_explains_binding_mismatches_within_the_same_suite(self):
        first, _ = paired_run(1)
        second, _ = paired_run(2)
        original = summarize(first)
        matched = summarize(second)
        self.assertEqual(original["deviceComparisonEvidence"], matched["deviceComparisonEvidence"])

        second["data"]["sha256"]["scenarioFile"] = "c" * 64
        changed = summarize(second)
        self.assertNotEqual(original["deviceComparisonKey"], changed["deviceComparisonKey"])
        left, right = (summary["deviceComparisonEvidence"] for summary in (original, changed))
        self.assertEqual(left["suite"], right["suite"])
        self.assertEqual([field for field, value in left["fields"].items() if right["fields"][field] != value], ["binding"])
        self.assertNotIn("c" * 64, json.dumps(right))
        self.assertNotIn(SUITE, json.dumps(right))
        self.assertNotIn(LUID, json.dumps(right))

        second["metrics"]["gpu"]["status"] = "unverified"
        missing = summarize(second)
        self.assertIsNone(missing["deviceComparisonKey"])
        self.assertEqual(missing["deviceComparisonEvidence"], {"suite": left["suite"], "reason": "gpu_unverified"})
        del second["benchmarkSuite"]
        self.assertEqual(summarize(second)["deviceComparisonEvidence"], {"reason": "missing_suite"})

    def test_pinned_comparisons_require_equivalent_settings_and_exclude_selected_retries(self):
        first, _ = paired_run(1)
        second, _ = paired_run(2)
        period = {"sprintId": SUITE, "releaseId": "a" * 32, "bundleId": "full", "sourceSha256": "b" * 64}
        first["benchmarkPeriod"] = second["benchmarkPeriod"] = period
        first["data"]["sha256"]["targetArtifacts"] = "1" * 64
        second["data"]["sha256"]["targetArtifacts"] = "2" * 64
        second["data"]["sha256"]["scenarioFile"] = "c" * 64
        original = summarize(first)
        alternate = summarize(second)
        self.assertTrue(original["deviceComparisonKey"])
        self.assertEqual(alternate["deviceComparisonKey"], original["deviceComparisonKey"])
        self.assertTrue(original["applicationComparisonKey"])
        self.assertEqual(alternate["applicationComparisonKey"], original["applicationComparisonKey"])
        self.assertEqual(alternate["deviceComparisonEvidence"], original["deviceComparisonEvidence"])

        second["benchmarkSuite"]["id"] = "22222222-2222-4222-8222-222222222222"
        another_session = summarize(second)
        self.assertNotEqual(another_session["deviceComparisonKey"], original["deviceComparisonKey"])
        self.assertEqual(another_session["applicationComparisonKey"], original["applicationComparisonKey"])

        for label, changes in (
            ("package", {"benchmarkPeriod": {**period, "sourceSha256": "c" * 64}}),
            ("duration", {"settings": {**second["settings"], "durationMs": 3000}}),
        ):
            with self.subTest(label=label):
                changed = summarize({**second, **changes})
                self.assertNotEqual(changed["applicationComparisonKey"], original["applicationComparisonKey"])

        retry = summarize({**second, "benchmarkRetry": {"suiteId": SUITE, "slot": 2},
                           "settings": {**second["settings"], "comparison": {"seed": 42, "repetition": 2, "repetitions": 3}}})
        self.assertTrue(retry["benchmarkRetry"])
        for key in ("comparisonKey", "deviceComparisonKey", "applicationComparisonKey", "repetition"):
            self.assertIsNone(retry[key])
        scoped = summarize({**second, "applicationId": second["target"]["id"]})
        self.assertIsNone(scoped["deviceComparisonKey"])
        self.assertIsNone(scoped["applicationComparisonKey"])

    def test_exact_adapter_must_match_corroborated_renderer(self):
        result, _ = paired_run(1)
        gpu = result["metrics"]["gpu"]
        pci = r"PCI\VEN_10DE&DEV_1F91&SUBSYS_10641D05&REV_A1"
        gpu["adapters"][0]["pnpId"] = pci
        gpu["renderer"] = {"source": "chrome_cdp_angle_d3d11", "status": "verified", "adapterLuid": LUID,
                           "vendorId": 0x10DE, "deviceId": 0x1F91, "gpuProcessId": 100, "atMs": 500,
                           "reason": None}
        requested = {"name": "Fixture adapter", "luid": LUID, "pnpId": pci}
        result["settings"]["requestedAdapter"] = requested
        self.assertIsNotNone(summarize(result)["deviceComparisonKey"])
        self.assertIsNotNone(summarize(result)["comparisonKey"])

        cases = (
            ("reported mismatch", "mismatch", LUID, True, "gpu_mismatch"),
            ("different observed adapter", "verified", "0x00000000_0x00000124", True, "gpu_mismatch"),
            ("explicit uncertainty", "unverified", LUID, True, "gpu_unverified"),
            ("renderer lacks corroboration", "verified", LUID, False, "gpu_unverified"),
        )
        for name, status, requested_luid, corroborated, blocker in cases:
            with self.subTest(name=name):
                candidate = deepcopy(result)
                candidate["settings"]["requestedAdapter"]["luid"] = requested_luid
                candidate_gpu = candidate["metrics"]["gpu"]
                candidate_gpu["requestedAdapterStatus"] = status
                if not corroborated:
                    candidate_gpu["renderer"]["gpuProcessId"] = 1234
                summary = summarize(candidate)
                self.assertEqual(summary["comparisonBlocker"], blocker)
                self.assertEqual(summary["deviceComparisonEvidence"]["reason"], blocker)
                for key in ("comparisonKey", "deviceComparisonKey", "applicationComparisonKey"):
                    self.assertIsNone(summary[key])

    def test_native_d3d11_uses_device_luid_with_two_active_adapters(self):
        result, screenshot = paired_run(1)
        result["target"]["kind"] = "native"
        result["runtime"] = {"kind": "native", "version": None}
        result["metrics"]["environment"]["targetRuntimeVersion"] = None
        gpu = result["metrics"]["gpu"]
        gpu.update(status="unverified", observed=None, reason="multiple_3d_gpu_adapters_observed")
        other_luid = "0x00000000_0x00000124"
        gpu["adapters"][0]["pnpId"] = r"PCI\VEN_10DE&DEV_1F91&SUBSYS_10641D05"
        gpu["adapters"].append({
            "name": "Other adapter", "pnpId": r"PCI\VEN_8086&DEV_3E9B&SUBSYS_10641D05",
            "luid": other_luid, "integrated": True,
        })
        gpu["observedEvidence"]["adapters"].append({
            "luid": other_luid, "processIds": [100], "sampleCount": 4, "peakUtilizationPercent": 65,
        })
        gpu["renderer"] = {
            "source": "d3d11_dxgi_device", "status": "verified", "reason": None, "adapterLuid": LUID,
            "vendorId": 0x10DE, "deviceId": 0x1F91, "gpuProcessId": 100, "atMs": 500,
        }

        def parsed(run):
            archive = pack({"result.json": json.dumps(run).encode(), "capture.png": screenshot})
            return read_package(archive)[0]

        original = summarize(parsed(result))
        self.assertEqual((original["renderGpuStatus"], original["renderGpu"]), ("verified", "Fixture adapter"))
        self.assertIsNone(original["comparisonBlocker"])
        self.assertIsNotNone(original["comparisonKey"])
        self.assertIsNotNone(original["deviceComparisonKey"])

        same_model = deepcopy(result)
        same_model["metrics"]["gpu"]["adapters"][1]["pnpId"] = gpu["adapters"][0]["pnpId"]
        self.assertEqual(summarize(parsed(same_model))["renderGpu"], "Fixture adapter")

        for field, value in (("adapterLuid", other_luid), ("gpuProcessId", 999), ("deviceId", 1), ("atMs", 4000)):
            with self.subTest(field=field):
                candidate = deepcopy(result)
                candidate["metrics"]["gpu"]["renderer"][field] = value
                unavailable = summarize(parsed(candidate))
                self.assertEqual(unavailable["renderGpuStatus"], "unavailable")
                self.assertEqual(unavailable["comparisonBlocker"], "gpu_unverified")
                self.assertIsNone(unavailable["deviceComparisonKey"])

        web = deepcopy(result)
        web["target"]["kind"] = web["runtime"]["kind"] = "web"
        with self.assertRaises(InvalidResult):
            parsed(web)

    def test_old_cached_comparisons_exclude_missing_gpu_proof_and_lost_focus(self):
        with TemporaryDirectory() as directory:
            store = Store(Path(directory) / "measurements.sqlite3")
            for number, blocker in enumerate(("gpu_unverified", "target_window_not_foreground"), 1):
                result, screenshot = paired_run(number)
                previous = summarize(result)
                self.assertTrue(all(previous[key] for key in ("comparisonKey", "deviceComparisonKey", "applicationComparisonKey")))
                del previous["comparisonBlocker"]
                metrics = result["metrics"]
                if number == 1:
                    metrics["gpu"]["observedEvidence"] = None
                else:
                    metrics["status"] = "partial"
                    metrics["display"]["reason"] = blocker
                archive = pack({"result.json": json.dumps(result).encode(), "capture.png": screenshot})
                store.insert(archive, read_package(archive), "local-cli", publish=True, publish_image=True)
                with closing(sqlite3.connect(store.path)) as db, db:
                    db.execute("UPDATE runs SET summary=? WHERE id=?", (json.dumps(previous), result["runId"]))

                listed = next(row for row in store.list_runs(False, 2) if row["id"] == result["runId"])
                detail = store.detail(result["runId"], False)
                for row in (project(listed, False, False), project(detail, False, False, detail=True)):
                    with self.subTest(blocker=blocker):
                        self.assertTrue(row["imagePublished"])
                        self.assertEqual(row["comparisonBlocker"], blocker)
                        self.assertEqual(row["deviceComparisonEvidence"]["reason"], blocker)
                        for key in ("comparisonKey", "deviceComparisonKey", "applicationComparisonKey"):
                            self.assertIsNone(row[key])

    def test_blocker_is_a_run_property_without_a_suite(self):
        result, screenshot = paired_run(1)
        del result["benchmarkSuite"]
        result["metrics"]["gpu"]["observedEvidence"] = None
        archive = pack({"result.json": json.dumps(result).encode(), "capture.png": screenshot})
        with TemporaryDirectory() as directory:
            store = Store(Path(directory) / "measurements.sqlite3")
            store.insert(archive, read_package(archive), "local-cli", publish=True)
            with closing(sqlite3.connect(store.path)) as db, db:
                db.execute("UPDATE runs SET summary=json_remove(summary,'$.comparisonBlocker')")
            [listed] = store.list_runs(False, 1)
            projected = project(listed, False, False)
            self.assertEqual(projected["comparisonBlocker"], "gpu_unverified")
            self.assertEqual(projected["deviceComparisonEvidence"], {"reason": "missing_suite"})

    def test_public_feed_pairs_old_and_new_indexes_using_an_opaque_key(self):
        with TemporaryDirectory() as directory:
            store = Store(Path(directory) / "measurements.sqlite3")
            first, first_capture = paired_run(1)
            second, second_capture = paired_run(2)
            for result, screenshot in ((first, first_capture), (second, second_capture)):
                archive = pack({"result.json": json.dumps(result).encode(), "capture.png": screenshot})
                store.insert(archive, read_package(archive), "local-cli", publish=True, publish_image=False)
            with closing(sqlite3.connect(store.path)) as db, db:
                db.execute("UPDATE runs SET summary=json_remove(summary,'$.deviceComparisonEvidence') WHERE id=?", (first["runId"],))
            listed = [project(row, False, False) for row in store.list_runs(False, 2)]
            detail = project(store.detail(first["runId"], False), False, False, detail=True)
            key = detail["deviceComparisonKey"]
            self.assertRegex(key, r"^[0-9a-f]{64}$")
            self.assertEqual([item["deviceComparisonKey"] for item in listed], [key, key])
            for item in [*listed, detail]:
                self.assertIsNone(item["gpu"])
                self.assertNotIn(LUID, json.dumps(item))
                self.assertNotIn(SUITE, json.dumps(item))
                evidence = item["deviceComparisonEvidence"]
                self.assertEqual(evidence, detail["deviceComparisonEvidence"])
                self.assertEqual(set(evidence["fields"]), {"binding", "inputs", "settings", "display", "release"})
