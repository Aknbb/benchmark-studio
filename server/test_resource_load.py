import unittest

from .resource_load import analyze_resource_load, consistent_resource_load


def run(thread=30, gpu=98):
    luid = "0x00000000_0x000123ab"
    return {"settings": {"durationMs": 4000}, "metrics": {
        "status": "complete", "timing": {"elapsedMs": 4010, "samplePeriodMs": 1000},
        "fpsMethod": "custom", "applicationFrames": {"count": 4, "windowMs": 4000, "fps": 1, "reason": None},
        "gpu": {"renderer": {"status": "verified", "adapterLuid": luid.upper()}},
        "resourceLoad": {"version": 1, "logicalProcessors": ["0:0", "0:1"], "gpuAdapterLuid": luid},
        "samples": [{"atMs": i * 1000, "intervalMs": 1000, "cpuPercent": 8,
                     "targetThreadPercent": thread, "gpu3dPercent": gpu, "cpuLogicalPercent": [100, None]}
                    for i in range(1, 5)]}}


class ResourceLoadTests(unittest.TestCase):
    def test_concurrent_classification_ignores_unrelated_host_pressure(self):
        for thread, gpu, expected in [(30, 98, "gpu_likely"), (90, 0, "cpu_likely"), (98, 95, "both_busy"),
                                      (89, 84, "no_clear_limit"), (0, 0, "no_clear_limit")]:
            with self.subTest(thread=thread, gpu=gpu):
                assessment = analyze_resource_load(run(thread, gpu))
                self.assertEqual(assessment["assessment"], expected)
                self.assertEqual(assessment["summary"]["pairedMs"], 4000)
                self.assertEqual(assessment["summary"]["logicalCpu"][1],
                                 {"count": 0, "validMs": 0, "meanPercent": None, "peakPercent": None})
        data = run(12, 11)
        for row in data["metrics"]["samples"]:
            row["cpuPercent"] = 91
        self.assertEqual(analyze_resource_load(data)["assessment"], "cpu_likely")

    def test_dropout_stall_refresh_and_exit(self):
        data = run()
        m = data["metrics"]
        m["samples"][0]["gpu3dPercent"] = None
        self.assertEqual(analyze_resource_load(data)["assessment"], "insufficient_data")
        m["samples"][0]["gpu3dPercent"] = 0
        m["environment"] = {"displayRefreshHz": 60}
        m["applicationFrames"].update(fps=59, count=236)
        self.assertEqual(analyze_resource_load(data)["assessment"], "near_refresh")
        m["applicationFrames"].update(fps=0, count=0)
        self.assertEqual(analyze_resource_load(data)["assessment"], "no_frames")
        m["applicationFrames"].update(fps=None, count=None, windowMs=None)
        m["targetLiveness"] = {"status": "unresponsive"}
        self.assertEqual(analyze_resource_load(data)["assessment"], "unresponsive")
        m["reason"] = "target_exited_early"
        self.assertEqual(analyze_resource_load(data)["assessment"], "insufficient_data")

    def test_noncoincident_peaks_and_overlapping_samples(self):
        data = run()
        m = data["metrics"]
        for i, row in enumerate(m["samples"]):
            row.update(targetThreadPercent=100 if i % 2 else 0, gpu3dPercent=0 if i % 2 else 100)
        s = analyze_resource_load(data)
        self.assertEqual(s["assessment"], "no_clear_limit")
        self.assertEqual(s["summary"]["bothBusyMs"], 0)
        m["samples"] = [{"atMs": e, "intervalMs": dt, "targetThreadPercent": t, "gpu3dPercent": 20, "cpuPercent": 8}
                        for e, dt, t in [(1000, 1000, 100), (2500, 2000, 0), (4200, 1000, 50)]]
        s = analyze_resource_load(data)["summary"]
        self.assertEqual(s["pairedMs"], 3300)
        self.assertAlmostEqual(s["targetThread"]["meanPercent"], 140000 / 3300)
        m["samples"][0].update(atMs=4000, intervalMs=4000)
        self.assertEqual(analyze_resource_load(data)["summary"]["pairedMs"], 0)

    def test_rejects_unverified_gpu_and_changed_summary(self):
        data = run()
        load = data["metrics"]["resourceLoad"]
        load.update(analyze_resource_load(data))
        self.assertTrue(consistent_resource_load(data))
        load["summary"]["gpu3d"]["meanPercent"] -= 1
        self.assertFalse(consistent_resource_load(data))
        load.update(analyze_resource_load(data))
        load["assessment"] = "cpu_likely"
        self.assertFalse(consistent_resource_load(data))
        load.update(analyze_resource_load(data))
        load["gpuAdapterLuid"] = None
        self.assertFalse(consistent_resource_load(data))
        self.assertIsNone(analyze_resource_load(data)["summary"]["gpu3d"]["meanPercent"])
        del data["metrics"]["resourceLoad"]
        self.assertIsNone(analyze_resource_load(data))
        self.assertFalse(consistent_resource_load(data))
