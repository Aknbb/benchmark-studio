"""Reconstruct the version-one resource assessment from the uploaded time series."""

from math import isclose


def _percent(value):
    return value if type(value) in (int, float) and 0 <= value <= 100 else None


class _Reading:
    def __init__(self):
        self.weighted = self.ms = self.peak = 0.0
        self.count = 0

    def add(self, value, span):
        if value is not None:
            self.weighted += value * span
            self.peak = max(self.peak, value)
            self.ms += span
            self.count += 1

    def stats(self):
        return {"meanPercent": min(100.0, self.weighted / self.ms) if self.count else None,
                "peakPercent": self.peak if self.count else None, "validMs": self.ms, "count": self.count}


def _verified(metrics, load):
    renderer = metrics.get("gpu", {}).get("renderer") or {}
    luid = load.get("gpuAdapterLuid")
    return bool(luid and renderer.get("status") == "verified"
                and luid.lower() == (renderer.get("adapterLuid") or "").lower())


def analyze_resource_load(result):
    metrics = result["metrics"]
    load = metrics.get("resourceLoad")
    if not isinstance(load, dict) or load.get("version") != 1:
        return None
    ids = load["logicalProcessors"]
    logical = [_Reading() for _ in ids]
    thread, gpu = _Reading(), _Reading()
    duration = result["settings"]["durationMs"]
    timing = metrics.get("timing") or {}
    period = timing.get("samplePeriodMs") or 1000
    verified = _verified(metrics, load)
    last_end = paired = gpu_ms = cpu_ms = both_ms = 0.0
    count = 0
    for sample in metrics.get("samples", []):
        end, interval = sample["atMs"], sample["intervalMs"]
        span = min(end, duration) - max(end - interval, last_end)
        if span <= 0:
            continue
        last_end = min(end, duration)
        for core, value in zip(logical, sample.get("cpuLogicalPercent") or ()):
            core.add(_percent(value), span)
        t = _percent(sample.get("targetThreadPercent"))
        g = _percent(sample.get("gpu3dPercent")) if verified else None
        job = _percent(sample.get("cpuPercent"))
        thread.add(t, span)
        gpu.add(g, span)
        if None in (t, g, job) or interval > 2.5 * period:
            continue
        paired += span
        count += 1
        cpu = max(t, job)
        if g >= 90 and cpu < 80:
            gpu_ms += span
        elif cpu >= 90 and g < 80:
            cpu_ms += span
        elif g >= 90 and cpu >= 90:
            both_ms += span
    stream_name = {"custom": "applicationFrames", "presentmon": "frames"}.get(metrics.get("fpsMethod"))
    stream = metrics.get(stream_name) or {}
    fps = stream.get("fps") if (stream.get("reason") is None and stream.get("windowMs") == duration
                                and type(stream.get("count")) is int) else None
    hz = (metrics.get("environment") or {}).get("displayRefreshHz")
    if (metrics.get("status") not in ("complete", "partial")
            or metrics.get("reason") in ("target_exited_early", "custom_measurement_incomplete", "Incomplete icon rounds")
            or (timing.get("elapsedMs") or 0) < duration):
        assessment = "insufficient_data"
    elif (metrics.get("targetLiveness") or {}).get("status") == "unresponsive":
        assessment = "unresponsive"
    elif fps is None or fps <= 0:
        assessment = "no_frames"
    elif count < 3 or paired + 1e-6 < max(3000, .80 * duration):
        assessment = "insufficient_data"
    elif hz and abs(fps - hz) <= hz * .05:
        assessment = "near_refresh"
    elif gpu_ms + 1e-6 >= .70 * duration:
        assessment = "gpu_likely"
    elif cpu_ms + 1e-6 >= .70 * duration:
        assessment = "cpu_likely"
    elif both_ms + 1e-6 >= .70 * duration:
        assessment = "both_busy"
    else:
        assessment = "no_clear_limit"
    return {"logicalProcessors": ids, "assessment": assessment,
            "summary": {"logicalCpu": [core.stats() for core in logical], "targetThread": thread.stats(),
                        "gpu3d": gpu.stats(), "pairedMs": paired, "pairedSamples": count,
                        "gpuLimitedMs": gpu_ms, "cpuLimitedMs": cpu_ms, "bothBusyMs": both_ms}}


def _matches(expected, actual):
    if isinstance(expected, dict):
        return isinstance(actual, dict) and expected.keys() == actual.keys() and all(
            _matches(value, actual[key]) for key, value in expected.items())
    if isinstance(expected, list):
        return isinstance(actual, list) and len(expected) == len(actual) and all(map(_matches, expected, actual))
    if type(expected) is float:
        return type(actual) in (int, float) and isclose(expected, actual, abs_tol=1e-5, rel_tol=1e-8)
    return expected == actual


def consistent_resource_load(result):
    metrics = result["metrics"]
    load = metrics.get("resourceLoad")
    samples = metrics["samples"]
    if load is None:
        return not any({"cpuLogicalPercent", "targetThreadPercent", "gpu3dPercent"}.intersection(s) for s in samples)
    valid_gpu = _verified(metrics, load)
    if load["gpuAdapterLuid"] is not None and not valid_gpu:
        return False
    size = len(load["logicalProcessors"])
    prev = -1
    for sample in samples:
        cores = sample.get("cpuLogicalPercent")
        if (cores is not None and len(cores) != size or not valid_gpu and sample.get("gpu3dPercent") is not None
                or sample["atMs"] < prev):
            return False
        prev = sample["atMs"]
    expected = analyze_resource_load(result)
    return (expected is not None and expected["assessment"] == load["assessment"]
            and _matches(expected["summary"], load["summary"]))
