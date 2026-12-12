"""Deterministic test data for the pre-fpsMethod Windows result contract."""

from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import sqlite3
from contextlib import closing
from uuid import uuid4
from zipfile import ZIP_STORED, ZipFile, ZipInfo

from PIL import Image

from .public import GPU_ENGINE_SCOPE, GPU_ENGINE_SOURCE


def legacy_period(database, name, start, end):
    """Seed a receiving-date period as persisted before releases were mandatory."""
    period_id = str(uuid4())
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("INSERT INTO sprints(id,name,start_date,end_date) VALUES(?,?,?,?)",
                   (period_id, name, start, end))
    return {"id": period_id, "name": name, "startDate": start, "endDate": end}


def pack(members):
    body = BytesIO()
    index = {"schemaVersion": 1, "members": {}}
    with ZipFile(body, "w", ZIP_STORED) as archive:
        for name, data in members.items():
            archive.writestr(ZipInfo(name), data)
            index["members"][name] = {"bytes": len(data), "sha256": sha256(data).hexdigest()}
        archive.writestr(ZipInfo("integrity.json"), json.dumps(index))
    return body.getvalue()


FIXTURE_ADAPTER = "0x00000000_0x00000123"


def add_gpu_observation(result):
    result["metrics"]["gpu"].update(
        status="observed", observed="Fixture adapter", reason=None,
        adapters=[{"name": "Fixture adapter", "pnpId": None, "luid": FIXTURE_ADAPTER, "integrated": False}],
        observedEvidence={"source": GPU_ENGINE_SOURCE, "scope": GPU_ENGINE_SCOPE,
                          "adapters": [{"luid": FIXTURE_ADAPTER, "sampleCount": 4, "peakUtilizationPercent": 50,
                                        "processIds": [100]}]},
    )


def legacy_package(number=1, *, gpu_observed=False):
    run_id = f"00000000-0000-4000-8000-{number:012d}"
    dimensions = {"clientWidth": 960, "clientHeight": 600, "monitorWidth": 1920, "monitorHeight": 1080,
                  "device": "TEST_DISPLAY", "pid": 100}
    scope = "windows_job_process_tree"
    result = {
        "schemaVersion": 1, "runId": run_id, "runnerVersion": "0.7.0", "recordedUtc": f"2026-06-01T00:00:{number:02d}Z",
        "target": {"id": "demo-web", "kind": "web", "version": "1.0.0"},
        "runtime": {"kind": "web", "version": "123.0.0.1"}, "scenario": {"id": "demo-scene", "version": "1.0.0"},
        "settings": {"warmupMs": 0, "durationMs": 4000, "captureMs": 2000, "requestedGpu": "default"},
        "data": {"version": "test", "sha256": {"targetEntry": "a" * 64}}, "workload": {"kind": "timed"},
        "metrics": {
            "status": "complete", "reason": None,
            "cpu": {"source": "QueryInformationJobObject.JobObjectBasicAccountingInformation", "scope": scope,
                    "reason": None, "logicalProcessors": 4, "averagePercent": 12.5, "peakPercent": 12.5, "seconds": 2},
            "ram": {"source": "K32GetProcessMemoryInfo.PROCESS_MEMORY_COUNTERS_EX2.PrivateWorkingSetSize", "scope": scope,
                    "reason": None, "totalPhysicalBytes": 8 * 1024**3, "averageBytes": 256 * 1024**2,
                    "peakBytes": 256 * 1024**2, "averagePercent": 3.125, "peakPercent": 3.125},
            "display": {"source": "Win32.GetMonitorInfo+GetClientRect", "initial": dimensions, "final": dimensions,
                        "mapViewportAtReady": {"source": "target_first_draw", "unit": "physical_px", "reason": None,
                                               "width": 960, "height": 600}, "changed": False, "reason": None},
            "capture": {"source": "Win32.PrintWindow", "reason": None, "file": "capture.png",
                        "atMs": 2000, "width": 960, "height": 600},
            "environment": {"computerName": "TEST-PC", "cpuName": "Fixture CPU", "logicalProcessors": 4,
                            "totalPhysicalBytes": 8 * 1024**3, "windowsBuild": "19045.1", "targetRuntimeVersion": "123.0.0.1"},
            "timing": {"warmupMs": 0, "plannedDurationMs": 4000, "samplePeriodMs": 1000, "elapsedMs": 4000,
                       "readyMs": 500, "startUtc": "2026-06-01T00:00:00Z"},
            "frames": {"source": "PresentMon.v2.ETW", "scope": "target_window_pid_single_swap_chain",
                       "reason": "presentmon_etw_permission_denied", "fps": None, "p95Ms": None,
                       "pid": None, "count": None, "swapChain": None, "version": None},
            "gpu": {"requested": "default", "method": "unapplied", "status": "unverified", "observed": None,
                    "reason": "target_3d_gpu_engine_not_observed", "preferenceReason": None, "adapters": [], "observedEvidence": None},
            "samples": [{"atMs": at, "intervalMs": 1000, "cpuPercent": 12.5, "cpuSeconds": .5, "processIds": [100],
                         "ramBytes": 256 * 1024**2, "ramPercent": 3.125, "ramReason": None} for at in (1000, 2000, 3000, 4000)],
        },
    }
    if gpu_observed:
        add_gpu_observation(result)
    pixels = BytesIO()
    Image.new("RGB", (960, 600), (35, 65, number)).save(pixels, "PNG")
    return pack({"result.json": json.dumps(result, indent=2).encode(), "capture.png": pixels.getvalue()})


def configured_or_legacy_package():
    path = os.environ.get("MAPBENCH_TEST_RESULT")
    return Path(path).read_bytes() if path else legacy_package()
