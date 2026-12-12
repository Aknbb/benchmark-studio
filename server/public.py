"""Explicit result projections for public and administration views."""

from hashlib import sha256
import json
import re
from statistics import mean, median, stdev

from .resource_load import analyze_resource_load
from .result import json_bytes, observed_frame_rate, target_liveness

PUBLIC_REASONS = frozenset("""
not_recorded fps_method_not_selected cancel_requested capture_time_not_reached cpu_normalization_denominator_unavailable
memory_module_inventory_unavailable memory_modules_not_reported memory_module_data_incomplete
hud_ocr_ambiguous hud_ocr_capture_failed hud_ocr_capture_too_large hud_ocr_invalid_region hud_ocr_language_unavailable
hud_ocr_measurement_incomplete hud_ocr_no_valid_samples hud_ocr_not_recorded hud_ocr_sample_timeout hud_ocr_target_window_ambiguous
hud_ocr_target_window_changed hud_ocr_target_window_minimized hud_ocr_target_window_protected
hud_ocr_target_unresponsive hud_ocr_frame_progress_unverified
hud_ocr_target_window_unavailable hud_ocr_unavailable hud_ocr_unreadable
window_capture_access_denied window_capture_baseline_unavailable window_capture_client_bounds_unavailable
window_capture_geometry_changed window_capture_initialization_failed window_capture_intervals_unavailable
window_capture_protected window_capture_surface_too_large window_capture_surface_unreadable
window_capture_timestamps_unavailable window_capture_unsupported window_capture_window_closed
window_capture_window_unavailable window_capture_window_incomplete
window_capture_not_started window_capture_target_window_unavailable window_capture_measurement_incomplete
window_capture_target_window_changed window_capture_collector_unavailable
insufficient_displayed_frame_intervals measurement_ended_before_frame_trace_completed
measurement_not_started multiple_3d_gpu_adapters_observed multiple_displayed_swap_chains_for_target_window_pid
no_displayed_frames_observed_for_target_window_pid no_presentmon_rows_for_target_window_pid
observed_3d_gpu_adapter_not_in_physical_inventory observed_gpu_type_does_not_match_request observed_gpu_type_unavailable
one_or_more_measurements_unavailable presentmon_csv_columns_unavailable presentmon_csv_unreadable
presentmon_diagnostic_unreadable presentmon_etw_data_loss presentmon_etw_permission_denied presentmon_launch_failed
presentmon_preflight_timeout presentmon_preflight_failed
presentmon_measurement_window_coverage_unconfirmed presentmon_not_available presentmon_trace_finish_timeout
private_working_set_counter_windows_build_unsupported private_working_set_unavailable some_ram_samples_unavailable
target_3d_gpu_engine_not_observed target_capture_timeout target_exited_early target_has_no_matching_windows_graphics_preference
target_draw_report_unavailable target_draw_reporting_unsupported target_draw_measurement_incomplete
target_ready_timeout target_render_adapter_unobserved target_window_pid_unavailable_for_presentmon
target_window_not_foreground requested_gpu_adapter_mismatch requested_gpu_adapter_unavailable
requested_gpu_renderer_unverified requested_gpu_adapter_unverified
target_window_swap_chain_attribution_ambiguous total_physical_memory_unavailable
custom_frame_report_missing custom_measurement_incomplete presentmon_missing presentmon_capture_ended_early presentmon_events_lost
presentmon_capture_start_timeout presentmon_capture_failed presentmon_capture_timeout presentmon_measurement_incomplete
presentmon_target_window_unavailable presentmon_presenting_process_unverified presentmon_target_window_changed
presentmon_no_frame_data presentmon_csv_too_large presentmon_csv_invalid presentmon_swap_chain_unavailable
presentmon_swap_chain_ambiguous presentmon_no_displayed_frames presentmon_probe_timeout presentmon_probe_failed
""".split())

APPLICATION_FRAME_SOURCES = frozenset(("canvas2d_draw_complete", "swing_paint_complete"))
FPS_METHODS = {"ocr": "HUD OCR", "presentmon": "PresentMon", "custom": "Custom FPS"}
GPU_ENGINE_SOURCE = "PDH.GPU Engine.engtype_3D+DXGI.AdapterLuid"
GPU_ENGINE_SCOPE = "windows_job_process_tree"
ADAPTER_LUID = re.compile(r"0x[0-9a-f]{8}_0x[0-9a-f]{8}", re.IGNORECASE)
ADAPTER_PCI = re.compile(r"PCI\\VEN_([0-9a-f]{4})&DEV_([0-9a-f]{4})(?:&|$)", re.IGNORECASE)
CHROME_VERSION = re.compile(r"[0-9]{1,9}(?:\.[0-9]{1,9}){3}")
JAVA_VERSION = re.compile(r"[0-9]{1,9}(?:\.[0-9]{1,9}){0,3}(?:[-+][A-Za-z0-9.+-]{1,40})?")
RENDERER_RUNTIME = {
    "web": (("chrome_cdp_angle_d3d11",), CHROME_VERSION),
    "java": (("java2d_wgl_surface", "sdl_opengl_context", "jogl_opengl_context"), JAVA_VERSION),
    "native": (("d3d11_dxgi_device",), None),
}


def _reason(value):
    if not value:
        return None
    if value in PUBLIC_REASONS or re.fullmatch(r"presentmon_exit_[0-9]{1,10}", value):
        return value
    return "measurement_unavailable"


def effective_fps(metrics, duration=None):
    method = metrics.get("fpsMethod") or "ocr"
    reading = metrics.get({"ocr": "hudFps", "presentmon": "frames", "custom": "applicationFrames"}[method]) or {}
    scope = "target_application_report" if method == "custom" else _text(reading.get("scope"), 96)
    fps = reading.get("fps")
    observed = observed_frame_rate(metrics, duration) if fps is None and method == "custom" else None
    reason = None
    if fps is None:
        run_reason = metrics.get("reason")
        if run_reason in ("target_ready_timeout", "target_exited_early"):
            reason = run_reason
        else:
            reason = _reason(reading.get("reason")) or ("hud_ocr_not_recorded" if method == "ocr" else "not_recorded")
    frame_times = reading.get("frameTimes")
    if method == "ocr":
        frame_times = None
    elif isinstance(frame_times, dict):
        frame_times = {key: frame_times.get(key) for key in ("sampleCount", "p50Ms", "p95Ms", "p99Ms")}
    elif method == "presentmon" and reading.get("p95Ms") is not None:
        frame_times = {"sampleCount": None, "p50Ms": None, "p95Ms": reading["p95Ms"], "p99Ms": None}
    else:
        frame_times = None
    return {
        "effectiveFps": observed["fps"] if observed else fps,
        "frameTimes": frame_times,
        "effectiveFpsMethod": method,
        "effectiveFpsReason": reason,
        "effectiveFpsSource": _text(reading.get("source"), 96),
        "effectiveFpsScope": "observed_frame_lower_bound" if observed else scope,
        "effectiveFpsVersion": _version(reading.get("version")),
        "effectiveFpsCount": observed["count"] if observed else reading.get("count"),
        "effectiveFpsWindowMs": observed["windowMs"] if observed else reading.get("windowMs"),
    }


def _hud_fps(hud):
    if not hud:
        return None
    projected = {field: hud[field] for field in ("fps", "count", "attempts", "windowMs", "source", "scope")}
    projected["reason"] = _reason(hud["reason"])
    return projected


def _mib(value):
    return value / 1048576 if value is not None else None


def _dimensions(width, height):
    return {"width": width, "height": height} if width and height else None


def _text(value, limit=160):
    if isinstance(value, str) and 0 < len(value) <= limit and value.isprintable():
        return value
    return None


def _version(value):
    if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9._+()-]{1,80}", value):
        return value
    return None


def _positive_integer(value):
    # Keep projected integers exactly representable by browser JavaScript.
    if type(value) in (int, float) and 0 < value < 2**53 and int(value) == value:
        return int(value)
    return None


def _target_gpu_readings(gpu):
    evidence = gpu.get("observedEvidence")
    if (not isinstance(evidence, dict) or evidence.get("source") != GPU_ENGINE_SOURCE
            or evidence.get("scope") != GPU_ENGINE_SCOPE or not isinstance(evidence.get("adapters"), list)):
        return []
    return evidence["adapters"]


def _render_gpu(result):
    metrics = result["metrics"]
    gpu = metrics["gpu"]
    renderer = gpu.get("renderer")
    kind = result["target"]["kind"]
    sources, version = RENDERER_RUNTIME[kind]
    if (not isinstance(renderer, dict) or renderer.get("source") not in sources
            or renderer.get("status") != "verified" or "reason" not in renderer or renderer["reason"] is not None
            or result["runtime"]["kind"] != kind
            or (version is not None and not version.fullmatch(result["runtime"]["version"] or ""))):
        return None
    luid = renderer.get("adapterLuid")
    vendor, device, pid, at = (renderer.get(key) for key in ("vendorId", "deviceId", "gpuProcessId", "atMs"))
    elapsed = metrics["timing"]["elapsedMs"]
    if (not isinstance(luid, str) or not ADAPTER_LUID.fullmatch(luid)
            or any(type(value) is not int or not 0 < value <= 0xffff for value in (vendor, device))
            or type(pid) is not int or not 0 < pid <= 0xffffffff
            or type(at) is not int or elapsed is None or not 0 <= at < min(elapsed, result["settings"]["durationMs"])):
        return None

    match_luids = set()
    for reading in _target_gpu_readings(gpu):
        if not isinstance(reading, dict):
            continue
        reading_luid = reading.get("luid")
        reading_pids = reading.get("processIds")
        peak = reading.get("peakUtilizationPercent")
        if (isinstance(reading_luid, str) and ADAPTER_LUID.fullmatch(reading_luid)
                and _positive_integer(reading.get("sampleCount")) and type(peak) in (int, float) and 0 < peak < float("inf")
                and isinstance(reading_pids, list) and any(type(value) is int and value == pid for value in reading_pids)):
            match_luids.add(reading_luid.lower())

    matches = []
    for adapter in gpu["adapters"]:
        adapter_luid = (adapter["luid"] or "").lower()
        if kind == "native" and adapter_luid != luid.lower():
            continue
        pci = ADAPTER_PCI.match(adapter["pnpId"] or "")
        if adapter_luid in match_luids and pci and (int(pci[1], 16), int(pci[2], 16)) == (vendor, device):
            matches.append((adapter_luid, _text(adapter["name"].strip())))
    if len(matches) == 1 and matches[0][0] == luid.lower():
        return matches[0][1]
    return None


def _renderer_projection(result):
    gpu = result["metrics"]["gpu"]
    if "renderer" not in gpu or result["target"]["kind"] not in RENDERER_RUNTIME:
        return {"renderGpu": None, "renderGpuStatus": None}
    name = _render_gpu(result)
    return {"renderGpu": name, "renderGpuStatus": "verified" if name else "unavailable"}


def _gpu_3d_peak(gpu, render_gpu):
    readings = _target_gpu_readings(gpu)
    if render_gpu:
        luid = gpu["renderer"]["adapterLuid"].lower()
    elif gpu["observed"] and len(readings) == 1:
        matching = {(adapter["luid"] or "").lower() for adapter in gpu["adapters"] if adapter["name"] == gpu["observed"]}
        if len(matching) != 1:
            return None
        luid, = matching
    else:
        return None
    if not ADAPTER_LUID.fullmatch(luid):
        return None
    matches = [reading for reading in readings if isinstance(reading, dict)
               and isinstance(reading.get("luid"), str) and reading["luid"].lower() == luid]
    if len(matches) != 1:
        return None
    peak = matches[0].get("peakUtilizationPercent")
    count = _positive_integer(matches[0].get("sampleCount"))
    if count and type(peak) in (int, float) and 0 < peak < float("inf"):
        return {"percent": peak, "activeSampleCount": count}
    return None


def _comparison_gpu(result, renderer_status):
    metrics = result["metrics"]
    gpu = metrics["gpu"]
    settings = result["settings"]
    requested = settings.get("requestedAdapter") or {}
    requested_status = gpu.get("requestedAdapterStatus")
    observed_status = gpu.get("status")
    if (requested_status == "mismatch" or observed_status == "mismatch"
            or metrics["reason"] in ("requested_gpu_adapter_mismatch", "observed_gpu_type_does_not_match_request")):
        return None, "gpu_mismatch"

    if renderer_status == "verified":
        luid = gpu["renderer"]["adapterLuid"]
    elif renderer_status is None and observed_status in ("verified", "observed") and _gpu_3d_peak(gpu, None):
        luid = _target_gpu_readings(gpu)[0]["luid"]
    else:
        return None, "gpu_unverified"
    if not isinstance(luid, str) or not ADAPTER_LUID.fullmatch(luid):
        return None, "gpu_unverified"

    luid = luid.lower()
    adapters = [adapter for adapter in gpu["adapters"] if (adapter["luid"] or "").lower() == luid]
    if len(adapters) != 1:
        return None, "gpu_unverified"
    if requested:
        requested_luid = requested.get("luid")
        if not isinstance(requested_luid, str) or not ADAPTER_LUID.fullmatch(requested_luid):
            return None, "gpu_unverified"
        if requested_luid.lower() != luid:
            return None, "gpu_mismatch"
        if requested_status not in (None, "verified"):
            return None, "gpu_unverified"
    preference = settings["requestedGpu"]
    if preference in ("integrated", "discrete"):
        integrated = adapters[0]["integrated"]
        if type(integrated) is not bool:
            return None, "gpu_unverified"
        if integrated != (preference == "integrated"):
            return None, "gpu_mismatch"
    return luid, None


def _focus_lost(metrics):
    return (metrics["display"].get("reason") == "target_window_not_foreground"
            or metrics.get("reason") == "target_window_not_foreground")


def comparison_blocker(result, renderer_status=None):
    if _focus_lost(result["metrics"]):
        return "target_window_not_foreground"
    if renderer_status is None:
        renderer_status = _renderer_projection(result)["renderGpuStatus"]
    return _comparison_gpu(result, renderer_status)[1]


def _active_gpu_names(gpu):
    if (gpu["reason"] != "multiple_3d_gpu_adapters_observed" or
            gpu["status"] != "unverified" or gpu["observed"] is not None):
        return []
    active_luids = set()
    for adapter in _target_gpu_readings(gpu):
        luid = adapter.get("luid") if isinstance(adapter, dict) else None
        if (not isinstance(luid, str) or not ADAPTER_LUID.fullmatch(luid)
                or not _positive_integer(adapter.get("sampleCount"))):
            return []
        active_luids.add(luid.lower())
    if len(active_luids) < 2:
        return []
    names = {}
    for adapter in gpu["adapters"]:
        luid = (adapter["luid"] or "").lower()
        if luid in active_luids and (name := _text(adapter["name"].strip())):
            names[luid] = name
    return sorted(set(names.values()), key=str.casefold) if names.keys() == active_luids else []


def computer_snapshot(result):
    metrics = result["metrics"]
    environment = metrics["environment"]
    computer_name = _text((environment.get("computerName") or "").strip())
    if computer_name is None:
        return None, None, 0, None

    modules = [
        {field: _positive_integer(module[field]) for field in ("capacityBytes", "configuredSpeedMHz")}
        for module in environment.get("memoryModules", [])
    ]
    has_module_data = any(any(module.values()) for module in modules)
    complete_modules = bool(modules) and all(all(module.values()) for module in modules)
    if "memoryModules" not in environment:
        module_reason = "not_recorded"
    else:
        module_reason = _reason(environment.get("memoryModulesReason"))
        if not module_reason and not complete_modules:
            module_reason = "memory_module_data_incomplete" if modules else "memory_modules_not_reported"

    adapters = []
    for adapter in metrics["gpu"]["adapters"]:
        name = _text(adapter["name"].strip())
        if name:
            adapters.append({"name": name, "integrated": adapter["integrated"]})

    def monitor_at(snapshot):
        display = metrics["display"][snapshot] or {}
        return _dimensions(
            _positive_integer(display.get("monitorWidth")), _positive_integer(display.get("monitorHeight")),
        )

    specs = {
        "cpuModel": _text((environment["cpuName"] or "").strip()),
        "logicalProcessors": _positive_integer(environment["logicalProcessors"]),
        "systemRamMiB": _mib(_positive_integer(environment["totalPhysicalBytes"])),
        "gpuAdapters": adapters,
        "windowsBuild": _version(environment["windowsBuild"]),
        "monitor": monitor_at("initial") or monitor_at("final"),
    }
    display_version = _version(environment.get("windowsDisplayVersion"))
    has_specs = any(specs.values()) or bool(display_version) or has_module_data
    complete = all(specs.values()) and complete_modules and module_reason is None
    coverage = "complete" if complete else "partial" if has_specs else "unavailable"
    # Prefer a coherent snapshot with DIMM readings, then the latest snapshot with any readings.
    priority = 2 if has_module_data else int(has_specs)
    snapshot = {
        **specs, "coverage": coverage, "memoryModules": modules, "memoryModulesReason": module_reason,
        "windowsDisplayVersion": display_version,
    }
    return computer_name, computer_name.upper(), priority, snapshot


def project_computer(row, include_hardware):
    hardware = None
    if include_hardware:
        hardware = json.loads(row["hardware_snapshot"])
        hardware.update(runId=row["hardware_run_id"], recordedUtc=row["hardware_recorded_utc"])
    return {
        "computerName": row["computer_name"],
        "runCount": row["run_count"],
        "latestRunId": row["id"],
        "latestRecordedUtc": row["recorded_utc"],
        "hardware": hardware,
    }


def _comparison(result, screen, client, viewport, renderer_status):
    metrics = result["metrics"]
    if (
        result.get("benchmarkRetry")
        or metrics["display"]["changed"] is not False
        or not all((screen, client, viewport))
        or (result["runtime"]["version"] is None
            and not (result["target"]["kind"] == "native" and renderer_status == "verified"))
        or metrics["status"] not in ("complete", "partial")
        or metrics["reason"] in ("target_exited_early",)
        or comparison_blocker(result, renderer_status)
    ):
        return None

    key = {
        "target": [result["target"][key] for key in ("id", "version", "kind")],
        "scenario": [result["scenario"][key] for key in ("id", "version")],
        "runnerVersion": result["runnerVersion"],
        "runtime": [result["runtime"][key] for key in ("kind", "version")],
        "data": [result["data"]["version"], sorted(result["data"]["sha256"].items())],
        "settings": [result["settings"][key] for key in ("warmupMs", "durationMs", "captureMs", "requestedGpu")],
        "metricSources": [[metrics[key][field] for field in ("source", "scope")] for key in ("cpu", "ram", "frames")],
        "frameVersion": metrics["frames"]["version"],
        "samplePeriodMs": metrics["timing"]["samplePeriodMs"],
        "gpu": [metrics["gpu"][key] for key in ("requested", "observed", "status", "method")],
        "hardware": [metrics["environment"][key] for key in (
            "cpuName", "logicalProcessors", "totalPhysicalBytes", "windowsBuild",
        )],
        "screen": screen,
        "client": client,
        "viewport": viewport,
    }
    if result.get("benchmarkPeriod"):
        period = result["benchmarkPeriod"]
        key["benchmarkPeriod"] = tuple(period[field] for field in ("sprintId", "releaseId", "bundleId", "sourceSha256"))
    if "fpsMethod" in metrics:
        key["fpsMethod"] = metrics["fpsMethod"]
    if "windowUpdates" in metrics:
        key["windowUpdateSource"] = metrics["windowUpdates"]["source"]
    application = metrics.get("applicationFrames") or {}
    if application.get("source") in APPLICATION_FRAME_SOURCES:
        key["applicationFrameSource"] = application["source"]
    if metrics.get("fpsMethod") == "custom":
        key["applicationFrameSource"] = [application["source"], application.get("version")]
    hud = metrics.get("hudFps")
    if hud and hud["fps"] is not None:
        key["hudFpsSource"] = [hud["source"], hud["scope"]]
    if "memoryModules" in metrics["environment"]:
        key["memoryModules"] = sorted(
            (module.get("capacityBytes") or 0, module.get("configuredSpeedMHz") or 0)
            for module in metrics["environment"]["memoryModules"]
        )
    return sha256(json_bytes(key)).hexdigest()


def _device_comparison(result, screen, client, viewport, renderer_status):
    suite = result.get("benchmarkSuite")
    metrics = result["metrics"]
    display = metrics["display"]
    environment = metrics["environment"]
    computer = _text((environment.get("computerName") or "").strip())
    scenario = (result["scenario"]["id"], result["scenario"]["version"])
    period = result.get("benchmarkPeriod")
    scope = ("benchmark-comparison-evidence", suite["id"], suite["count"], scenario, computer.upper() if computer else None) if suite else None

    def token(field, value):
        return sha256(json_bytes((scope, field, value))).hexdigest()[:32]

    def unavailable(reason):
        evidence = {"reason": reason}
        if suite and computer:
            evidence["suite"] = token("suite", None)
        return {"deviceComparisonKey": None, "applicationComparisonKey": None, "deviceComparisonEvidence": evidence}

    if result.get("benchmarkRetry"):
        return unavailable("selected_retry")
    if result.get("applicationId"):
        return unavailable("application_only")
    if not suite:
        return unavailable("missing_suite")
    if not computer:
        return unavailable("missing_computer")
    # A pinned package verifies the per-target binding before publication. A
    # common scenario can have distinct binding files for different renderers.
    shared_hashes = sorted((name, value) for name, value in result["data"]["sha256"].items()
                           if name not in {"targetEntry", "targetArtifacts"} and (name != "scenarioFile" or period is None))
    if metrics["status"] not in ("complete", "partial"):
        return unavailable("run_incomplete")
    if not (shared_hashes or period):
        return unavailable("missing_scenario_inputs")
    if _focus_lost(metrics):
        return unavailable("target_window_not_foreground")
    if not screen or not (viewport or client) or display["changed"] is not False:
        return unavailable("display_unavailable")

    adapter, gpu_problem = _comparison_gpu(result, renderer_status)
    if gpu_problem:
        return unavailable(gpu_problem)

    settings = result["settings"]
    comparison = settings.get("comparison") or {}
    requested_adapter = (settings.get("requestedAdapter") or {}).get("luid")
    adapters = (requested_adapter.lower() if requested_adapter else None, adapter)
    timing = (
        [settings[field] for field in ("warmupMs", "durationMs", "captureMs", "requestedGpu")],
        comparison.get("seed"), comparison.get("repetitions"), metrics["timing"]["samplePeriodMs"],
    )
    display_settings = display["initial"].get("device"), screen, ("content", viewport) if viewport else ("window", client)
    system_settings = [environment.get(field) for field in ("displayRefreshHz", "powerSource", "windowsBuild")]
    release = tuple(period[field] for field in ("sprintId", "releaseId", "bundleId", "sourceSha256")) if period else None
    data_version = result["data"]["version"]
    key = (
        result["runnerVersion"], computer.upper(), scenario, data_version, shared_hashes,
        *timing, *adapters, *display_settings, system_settings,
    )
    if period:
        key += (release,)
    device = sha256(json_bytes((suite["id"], suite["count"], *key))).hexdigest()
    application = sha256(json_bytes(key)).hexdigest()
    # Share only within-suite, opaque evidence. These tokens explain differences
    # between runs and never participate in deciding whether they can be paired.
    fields = {
        "binding": dict(shared_hashes).get("scenarioFile"),
        "inputs": (data_version, [(name, value) for name, value in shared_hashes if name != "scenarioFile"]),
        "settings": (result["runnerVersion"], timing),
        "display": display_settings,
        "gpu": adapters,
        "system": system_settings,
        "release": release,
    }
    return {
        "deviceComparisonKey": device,
        "applicationComparisonKey": application,
        "deviceComparisonEvidence": {"suite": token("suite", None), "fields": {
            field: token(field, value) for field, value in fields.items()
        }},
    }


def repetition_context(result, reading):
    settings = result.get("settings", {})
    comparison = settings.get("comparison")
    if not comparison or result.get("benchmarkRetry"):
        return None
    metrics = result["metrics"]
    gpu = metrics["gpu"]
    display = metrics["display"]
    initial = display["initial"] or {}
    viewport = display["mapViewportAtReady"]
    environment = metrics["environment"]
    configuration = (
        result["benchmarkSuite"]["id"], comparison["seed"], result["runnerVersion"], result["target"],
        result["scenario"], result["data"], result["runtime"],
        [settings.get(key) for key in ("warmupMs", "durationMs", "captureMs", "requestedGpu", "requestedAdapter")],
        [reading[key] for key in ("effectiveFpsMethod", "effectiveFpsSource", "effectiveFpsScope", "effectiveFpsVersion")],
        [environment.get(key) for key in ("computerName", "cpuName", "logicalProcessors", "totalPhysicalBytes", "windowsBuild",
                                          "displayRefreshHz", "powerSource", "chromeEnergySaverPreference")],
        [gpu.get(key) for key in ("requested", "observed", "status", "method", "requestedAdapterStatus")],
        [(gpu.get("renderer") or {}).get(key) for key in ("source", "status", "adapterLuid")],
        [initial.get(key) for key in ("monitorWidth", "monitorHeight", "clientWidth", "clientHeight")],
        [viewport.get(key) for key in ("width", "height")],
    )
    if result.get("applicationId") is not None:
        configuration += (result["applicationId"],)
    if result.get("benchmarkPeriod"):
        configuration += (result["benchmarkPeriod"], metrics["timing"]["samplePeriodMs"])
    packed = json.dumps(configuration, ensure_ascii=False, allow_nan=False, separators=(",", ":"), sort_keys=True)
    eligible = (metrics["status"] == "complete" and display["changed"] is False and reading["effectiveFps"] is not None
                and not comparison_blocker(result))
    return {**comparison, "group": sha256(packed.encode("utf-8")).hexdigest(), "eligible": eligible}


def repetition_statistics(samples):
    if not samples:
        return {"count": 0, "median": None, "mean": None, "min": None, "max": None, "stddev": None, "cv": None}
    average = mean(samples)
    deviation = stdev(samples) if len(samples) > 1 else None
    return {"count": len(samples), "median": median(samples), "mean": average, "min": min(samples), "max": max(samples), "stddev": deviation,
            "cv": 100 * (deviation / average) if deviation is not None and average else None}


def repetition_groups(results, *, peers=None, group=None):
    groups = {}
    for result in results:
        reading = effective_fps(result["metrics"], result["settings"].get("durationMs"))
        context = repetition_context(result, reading)
        if context and context["eligible"]:
            if peers is not None and context["group"] == group:
                peers.append({"id": result["runId"], "repetition": context})
            samples = groups.setdefault(context["group"], {})
            samples.setdefault(context["repetition"], []).append(reading["effectiveFps"])
    return {key: repetition_statistics([values[0] for values in samples.values() if len(values) == 1])
            for key, samples in groups.items()}


def summarize(result):
    metrics = result["metrics"]
    initial = metrics["display"]["initial"] or {}
    view = metrics["display"]["mapViewportAtReady"]
    screen = _dimensions(initial.get("monitorWidth"), initial.get("monitorHeight"))
    client = _dimensions(initial.get("clientWidth"), initial.get("clientHeight"))
    viewport = _dimensions(view["width"], view["height"])
    hardware = metrics["environment"]
    updates = metrics.get("windowUpdates", {})
    application = metrics.get("applicationFrames") or {}
    application_source = application.get("source")
    hud = metrics.get("hudFps")
    reading = effective_fps(metrics, result["settings"]["durationMs"])
    resources = analyze_resource_load(result)
    renderer = _renderer_projection(result)
    comparison_evidence = _device_comparison(
        result, screen, client, viewport, renderer["renderGpuStatus"],
    )
    return {
        **reading,
        "benchmarkPeriod": result.get("benchmarkPeriod"),
        "benchmarkRetry": bool(result.get("benchmarkRetry")),
        "resourceAssessment": resources["assessment"] if resources else None,
        "targetLiveness": target_liveness(metrics.get("targetLiveness")),
        "repetition": repetition_context(result, reading),
        **renderer,
        "target": result["target"]["id"],
        "targetVersion": result["target"]["version"],
        "targetKind": result["target"]["kind"],
        "scenario": result["scenario"]["id"],
        "scenarioVersion": result["scenario"]["version"],
        "runtimeVersion": _version(result["runtime"]["version"]),
        "status": metrics["status"],
        "durationMs": metrics["timing"]["elapsedMs"],
        "cpuPercent": metrics["cpu"]["averagePercent"],
        "ramMiB": _mib(metrics["ram"]["averageBytes"]),
        "ramPercent": metrics["ram"]["averagePercent"],
        "fps": metrics["frames"]["fps"],
        "p95Ms": metrics["frames"]["p95Ms"],
        "frameCount": metrics["frames"]["count"],
        "hudFps": _hud_fps(hud),
        "applicationFps": application.get("fps"),
        "applicationFrameCount": application.get("count"),
        "applicationFrameWindowMs": application.get("windowMs"),
        "applicationFrameSource": application_source if metrics.get("fpsMethod") == "custom" or application_source in APPLICATION_FRAME_SOURCES else None,
        "applicationFrameReason": _reason(application.get("reason")) if application else "not_recorded",
        "windowUpdateHz": updates.get("rateHz"),
        "windowUpdateP95Ms": updates.get("p95Ms"),
        "windowUpdateCount": updates.get("count"),
        "windowUpdateWindowMs": updates.get("windowMs"),
        "windowUpdateSource": _text(updates.get("source"), 96),
        "windowUpdateReason": _reason(updates.get("reason")) if updates else "not_recorded",
        "screen": screen,
        "client": client,
        "viewport": viewport,
        "displayChanged": metrics["display"]["changed"],
        "gpu": _text(metrics["gpu"]["observed"]),
        "gpuStatus": metrics["gpu"]["status"],
        "requestedGpu": metrics["gpu"]["requested"],
        "computerName": _text(hardware.get("computerName")),
        "cpuModel": _text(hardware["cpuName"]),
        "systemRamMiB": _mib(hardware["totalPhysicalBytes"]),
        "memoryModules": hardware.get("memoryModules", []),
        "memoryModulesReason": _reason(hardware.get("memoryModulesReason")) if "memoryModules" in hardware else "not_recorded",
        "windowsBuild": _version(hardware["windowsBuild"]),
        "displayRefreshHz": hardware.get("displayRefreshHz"),
        "powerSource": hardware.get("powerSource"),
        "chromeEnergySaverPreference": hardware.get("chromeEnergySaverPreference"),
        "sampleCount": len(metrics["samples"]),
        "captureAtMs": metrics["capture"]["atMs"],
        "capturePixelsReadAtMs": metrics["capture"].get("pixelsReadAtMs"),
        "comparisonBlocker": comparison_blocker(result, renderer["renderGpuStatus"]),
        "comparisonKey": None if reading["effectiveFpsScope"] == "observed_frame_lower_bound" else _comparison(
            result, screen, client, viewport, renderer["renderGpuStatus"],
        ),
        **comparison_evidence,
    }


def project(row, manage, hardware, detail=False):
    summary = json.loads(row["summary"])
    result = json.loads(row["result"]) if detail else None
    settings = result["settings"] if detail else json.loads(row["run_settings"] or "{}")
    summary["benchmarkTiming"] = {key: settings.get(key) for key in ("warmupMs", "durationMs", "captureMs")}
    if settings.get("timingProfile") in ("quick", "standard", "custom", "comparison"):
        summary["benchmarkTiming"]["profile"] = settings["timingProfile"]
    metrics = result["metrics"] if detail else None
    if detail:
        summary["hudFps"] = _hud_fps(metrics.get("hudFps"))
    elif "hudFps" not in summary:
        historical_hud = row["historical_hud_fps"]
        summary["hudFps"] = _hud_fps(json.loads(historical_hud)) if historical_hud else None
    if detail:
        summary.update(_renderer_projection(result))
        summary["readyMs"] = metrics["timing"].get("readyMs")
    elif "renderGpuStatus" not in summary:
        historical_renderer = row["historical_renderer_result"]
        if historical_renderer:
            summary.update(_renderer_projection(json.loads(historical_renderer)))
        else:
            summary.update(renderGpu=None, renderGpuStatus=None)
    previous = result if detail else json.loads(row["device_comparison_result"] or "null")
    blocked = comparison_blocker(previous, summary["renderGpuStatus"]) if previous else summary.get("comparisonBlocker")
    summary["comparisonBlocker"] = blocked
    if (detail or (previous and blocked)
            or any(key not in summary for key in ("deviceComparisonKey", "applicationComparisonKey", "deviceComparisonEvidence"))):
        if previous:
            summary.update(_device_comparison(
                previous, summary["screen"], summary["client"], summary["viewport"], summary["renderGpuStatus"],
            ))
        else:
            summary.setdefault("deviceComparisonKey", None)
            summary.setdefault("applicationComparisonKey", None)
            summary.setdefault("deviceComparisonEvidence", {"reason": "missing_suite"})
        summary.setdefault("benchmarkPeriod", previous.get("benchmarkPeriod") if previous else None)
        summary.setdefault("benchmarkRetry", bool(previous and previous.get("benchmarkRetry")))
    # Older indexes do not preserve the selected collector. Read it from the original manifest.
    fps_metrics = metrics if detail else json.loads(row["run_fps"])
    reading = effective_fps(fps_metrics, settings.get("durationMs"))
    summary.update(reading)
    if blocked or summary.get("benchmarkRetry") or reading["effectiveFpsScope"] == "observed_frame_lower_bound":
        summary["comparisonKey"] = None
    summary["targetLiveness"] = target_liveness(metrics.get("targetLiveness") if detail else summary.get("targetLiveness"))
    if detail:
        summary["repetition"] = repetition_context(result, reading)
        for key in ("displayRefreshHz", "powerSource", "chromeEnergySaverPreference"):
            summary[key] = metrics["environment"].get(key)
        if summary["repetition"] is not None:
            summary["repetitionStatistics"] = row["repetition_statistics"]
            if manage:
                summary["repetitionPeers"] = row["repetition_peers"]
    elif row["comparison_result"]:
        summary["repetition"] = repetition_context(json.loads(row["comparison_result"]), reading)
    else:
        summary.setdefault("repetition", None)
        if blocked and summary["repetition"]:
            summary["repetition"]["eligible"] = False
    # Previously indexed runs can predate these measurement sources.
    for key in (
        "windowUpdateHz", "windowUpdateP95Ms", "windowUpdateCount", "windowUpdateSource", "windowUpdateWindowMs",
        "applicationFps", "applicationFrameCount", "applicationFrameWindowMs", "applicationFrameSource",
    ):
        summary.setdefault(key, None)
    summary.setdefault("applicationFrameReason", "not_recorded")
    summary.setdefault("windowUpdateReason", "not_recorded")
    summary.setdefault("memoryModules", [])
    summary.setdefault("memoryModulesReason", "not_recorded")
    visible = bool(row["visible"])
    has_image = bool(row["image_published"] and visible and row["capture_available"])
    summary.update(
        id=row["id"],
        recordedUtc=row["recorded_utc"],
        applicationId=row["application_id"],
        visible=visible,
        imagePublished=has_image,
        imageUrl=f"api/runs/{row['id']}/capture.png" if has_image else None,
    )
    if not has_image:
        summary["captureAtMs"] = None
        summary["capturePixelsReadAtMs"] = None
    elif detail:
        summary["capturePixelsReadAtMs"] = metrics["capture"].get("pixelsReadAtMs")
    if not hardware and not manage:
        for key in ("gpu", "renderGpu", "renderGpuStatus", "cpuModel", "systemRamMiB", "windowsBuild", "memoryModules", "memoryModulesReason"):
            summary[key] = None
        summary.pop("resourceAssessment", None)
        evidence = summary["deviceComparisonEvidence"]
        if "fields" in evidence:
            evidence["fields"].pop("gpu", None)
            evidence["fields"].pop("system", None)
    if manage:
        summary["captureAvailable"] = bool(row["capture_available"])
    if detail:
        summary.setdefault("frameCount", metrics["frames"]["count"])
        summary["cpuSampleCount"] = sum(sample["cpuPercent"] is not None for sample in metrics["samples"])
        summary["samplePeriodMs"] = metrics["timing"]["samplePeriodMs"]
        resource_fields = ()
        if hardware or manage:
            timeline = metrics.get("frameTimeline")
            if timeline and timeline.get("version") == 1:
                summary["frameTimeline"] = {field: timeline[field] for field in (
                    "version", "source", "startMs", "endMs", "complete", "frameMs")}
            else:
                summary["frameTimeline"] = None
            checks = (metrics.get("targetLiveness") or {}).get("checks")
            summary["probeChecks"] = None if checks is None else [
                {field: check[field] for field in ("startMs", "endMs", "outcome")} for check in checks]
            summary["activeGpuNames"] = _active_gpu_names(metrics["gpu"])
            summary["gpu3dPeak"] = _gpu_3d_peak(metrics["gpu"], summary["renderGpu"])
            summary["cpuLogicalProcessors"] = _positive_integer(metrics["cpu"].get("logicalProcessors"))
            resources = analyze_resource_load(result)
            summary["resourceLoad"] = resources
            summary["resourceAssessment"] = resources["assessment"] if resources else None
            if resources:
                resource_fields = ("cpuLogicalPercent", "targetThreadPercent", "gpu3dPercent")
            if summary["frameTimeline"] or checks:
                resource_fields += ("intervalMs",)
        summary["availability"] = {
            "cpu": _reason(metrics["cpu"]["reason"]),
            "ram": _reason(metrics["ram"]["reason"]),
            "fps": summary["effectiveFpsReason"],
            "gpu": _reason(metrics["gpu"]["reason"]),
            "capture": _reason(metrics["capture"]["reason"]),
        }
        summary["series"] = [
            {"atMs": sample["atMs"], "cpuPercent": sample["cpuPercent"], "ramMiB": _mib(sample["ramBytes"]),
             **{field: sample.get(field) for field in resource_fields}}
            for sample in metrics["samples"]
        ]
    return summary
