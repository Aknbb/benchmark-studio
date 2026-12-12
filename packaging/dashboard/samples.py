"""Build two synthetic Parcel Lab suites from public fixtures and reference images."""

from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5
from zipfile import ZipFile, ZipInfo

from PIL import Image

from server.result import read_upload
from server.result_fixture import legacy_package, pack

LAB = Path(__file__).resolve().parents[2] / "examples" / "parcel-lab"
SCENE = "parcel-lab-light"
WINDOW_MS = 10_000


def sample_id(name):
    return str(uuid5(NAMESPACE_URL, f"https://github.com/Aknbb/benchmark-studio/demo/{name}"))


def measurement(pc, index, suite, frame_count):
    target = "conveyor-monitor" if index == 1 else "parcel-sorter"
    manifest = json.loads((LAB / "manifests" / "targets" / f"{target}.json").read_bytes())
    scenario = json.loads((LAB / "manifests" / "scenarios" / f"{SCENE}.json").read_bytes())
    screenshot = (LAB / "reference" / f"{SCENE}-{target}.png").read_bytes()
    with Image.open(BytesIO(screenshot)) as image:
        width, height = image.size
    with ZipFile(BytesIO(legacy_package(index, gpu_observed=True))) as fixture:
        run = json.loads(fixture.read("result.json"))
    run_id = sample_id(f"{pc}/{target}")
    run.update(runId=run_id, runnerVersion="0.8.9", targetName=manifest["name"],
               recordedUtc=f"2026-06-01T10:0{index}:10Z",
               benchmarkSuite=dict(id=suite, index=index, count=2, completion="suite-archive"))
    run["target"] = {k: manifest[k] for k in ("id", "version", "kind")}
    run["scenario"].update(id=SCENE, version=scenario["version"])
    runtime = "21.0.13" if index == 1 else "159.0.8154.59"
    run["runtime"].update(kind=manifest["kind"], version=runtime)
    run["settings"].update(timingProfile="custom", durationMs=WINDOW_MS, captureMs=5000, warmupMs=3000)
    run["data"]["version"] = scenario["dataVersion"]
    run["data"]["sha256"].update(targetEntry=sha256(target.encode()).hexdigest(),
                                 scenarioFile=sha256((LAB / "scenes" / "shared-light.json").read_bytes()).hexdigest())

    metrics = run["metrics"]
    metrics["environment"].update(computerName=f"DEMO-PC-{pc}", cpuName=f"Demo CPU {pc}",
                                  targetRuntimeVersion=runtime, displayRefreshHz=60, powerSource="ac")
    metrics["gpu"]["observed"] = metrics["gpu"]["adapters"][0]["name"] = f"Demo GPU {pc}"
    for state in ("initial", "final"):
        metrics["display"][state].update(clientWidth=width, clientHeight=height)
    metrics["capture"].update(atMs=5000, width=width, height=height)
    metrics["timing"].update(startUtc=f"2026-06-01T10:0{index}:00Z", plannedDurationMs=WINDOW_MS,
                             elapsedMs=WINDOW_MS, warmupMs=3000)
    cpu = (14 if pc == "A" else 20) + 3 * index
    ram = (180 + 135 * index) * 1024**2
    share = 100 * ram / metrics["ram"]["totalPhysicalBytes"]
    metrics["ram"].update(averageBytes=ram, peakBytes=ram, averagePercent=share, peakPercent=share)
    metrics["cpu"].update(averagePercent=cpu, peakPercent=cpu + 2, seconds=cpu * 0.4)
    metrics["samples"] = [
        dict(atMs=i * 1000, intervalMs=1000, cpuPercent=load, cpuSeconds=load * 0.04,
             processIds=[100], ramBytes=ram, ramPercent=share, ramReason=None)
        for i in range(1, 11) for load in [cpu + (i % 5) - 2]
    ]
    stamps = [i * WINDOW_MS // frame_count for i in range(frame_count)]
    gaps = sorted(b - a for a, b in zip(stamps, stamps[1:]))
    p95 = gaps[int(len(gaps) * 0.95)]
    metrics["fpsMethod"] = "presentmon"
    metrics["frames"].update(reason=None, fps=frame_count / 10, p95Ms=p95, pid=100, count=frame_count,
                             windowMs=WINDOW_MS, swapChain="0x1234", version="2.6.0",
                             frameTimes=dict(sampleCount=len(gaps), p50Ms=gaps[len(gaps) // 2],
                                             p95Ms=p95, p99Ms=gaps[int(len(gaps) * 0.99)]))
    metrics["frameTimeline"] = dict(version=1, source=metrics["frames"]["source"], startMs=0,
                                    endMs=WINDOW_MS, complete=True, frameMs=stamps)
    return run_id, pack({"result.json": json.dumps(run).encode(), "capture.png": screenshot})


def write_samples(folder):
    folder.mkdir()
    for pc, counts in (("A", (585, 543)), ("B", (422, 368))):
        suite = sample_id(pc)
        path = folder / f"demo-{pc}.benchmark-suite.zip"
        with ZipFile(path, "w") as archive:
            manifest = dict(schemaVersion=1, suiteId=suite, count=len(counts))
            archive.writestr(ZipInfo("suite.json"), json.dumps(manifest))
            for index, frames in enumerate(counts, 1):
                run_id, package = measurement(pc, index, suite, frames)
                archive.writestr(ZipInfo(f"{run_id}.benchmark.zip"), package)
        with path.open("rb") as stream, read_upload(stream) as validated:
            if len(validated.members) != len(counts):
                raise ValueError("Incomplete demo suite")
