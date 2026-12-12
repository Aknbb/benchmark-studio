# Benchmark Studio v1 contracts

The desktop graphics card selector shows the names returned by the local hardware inventory. The CLI accepts
`--gpu adapter:<LUID>` for a specific card during this Windows session. Results record both the requested
adapter and the renderer observations.

Each new result carries a `benchmarkSuite` with a common UUID `id`, a one-based `index` and the planned
measurement `count` (1–4096). New measurements set `completion` to `suite-archive`. Once every planned
slot has an accepted measurement, the runner writes `<suiteId>.benchmark-suite.zip`. Focus loss or missing
GPU proof keeps the measurement in local diagnostics and leaves its slot available for retry.
The stored ZIP contains `suite.json` with `schemaVersion: 1`, `suiteId`, and `count`, plus an original
`<runId>.benchmark.zip` for every slot. Only this complete archive is submitted, in one request up to 256 MiB.
Acceptance starts one upload interval (four hours by default). Duplicate delivery leaves the deadline unchanged.
Cancelled and incomplete runs keep their local measurements. For an older complete group, use
`benchmark-studio.exe assemble-suite --file <member.benchmark.zip>`. Legacy results without a suite ID are standalone.

The runner saves a local `benchmark-plan.json` in each new benchmark session. Use `bench --resume <session-directory>`
to continue after cancellation or failure. Resume validates the recorded configuration against the current environment,
reuses accepted measurements in their original slots, and publishes the suite after all slots are available. The local
plan is separate from the upload ZIP.

For an application benchmark, `suite.json` and each `result.json` also carry the same `applicationId`.
Every member's `target.id` equals that ID. Application measurements are uploaded in a suite, including
a suite with one measurement. Older archives and shared benchmarks omit `applicationId`.

## Targets and scenarios

The client loads UTF-8 manifests from `schemas/catalog/targets/` and `schemas/catalog/scenarios/`. CLI import and directory scanning use the same validator. Each type requires unique IDs. The adapters run local HTML in packaged Chrome, a Java main class using the packaged runtime, or a native Windows executable. Put target assets under `examples/` and use a package-relative entry with forward slashes. Use `windowTitle` to identify the measured window by its title prefix. Native targets require this field. Match a scenario workload to a target capability. Choose settings through CLI flags, a profile, or scenario defaults, in that order. A scenario can specify its capture time. When omitted, capture occurs halfway through measurement.

Every installed scenario requires a decodable reference screenshot in PNG format. Put the PNG at `examples/reference/scenarios/<id>/<version>.png` or select a package-relative PNG under `examples/` via `expectedImage`. The client and package validator require the selected path. Supply an actual capture from the declared scenario version. The reference is limited to 8 MiB, 8,192 pixels on either side, and 16,777,216 pixels in total. A changed published reference needs a new scenario version. A previously published definition can gain its first reference if the definition and execution bindings still match.

Use `expectedImagesByTarget` to map compatible target IDs to their own PNGs. Set `referenceTargetId` to one of those IDs to select the image and display its application's catalog name in Studio and the panel. If no target is configured, the desktop can show the current target's image, and both views accept the legacy image or the first available target reference. Use a new scenario version when changing the image assignments or the selected reference.

```json
{
  "expectedImagesByTarget": {
    "sample-viewer": "examples/reference/scenarios/sample/2.0-sample-viewer.png",
    "second-viewer": "examples/reference/scenarios/sample/2.0-second-viewer.png"
  },
  "referenceTargetId": "sample-viewer"
}
```

Set a scenario manifest's `applicationId` to make it application-specific. Supply exactly one
`targetFiles` binding keyed by that ID and use a workload supported by the installed target.
Use a new scenario identity or version when its ownership changes. Scenarios without the field
belong to the shared benchmark, including a shared scenario selected for just one target.

Use `list --scenario-set application --target APP_ID` to see an application's scenarios. The same
selector with `bench` runs them all. Use `bench --target APP_ID --scenario SCENARIO_ID` to run one
explicit scenario. Each suite contains one scope. The shared Normal and Stress sets list shared
scenarios. `list` without selectors returns the complete installed catalog.

| Workload | Target behavior and input identity |
| --- | --- |
| `timed` | The application runs its configured workload during the measurement interval. Set window readiness to start after its window appears, or use the target readiness protocol. The result includes `workload.kind=timed`, the version supplied in `dataVersion`, and the SHA-256 of the native executable, HTML entry or Java main class under `data.sha256.targetEntry`. Version other dependencies and data in the deployment manifest. |
| `icons` | Sample workload. The target updates 10,000 positions once per second. Store the shared `positions.tsv` and `workload.cfg` inputs under `examples/shared/`. Their hashes identify the inputs in the result. |
| `panzoom` | Sample workload. The target moves its camera along a shared path while keeping object positions fixed. It uses the same shared input paths as `icons`. |

Each target/scenario pair has an isolated loopback session. A web target receives `scenario` (the workload kind) and `mode` in its query. A Java target using protocol readiness receives the session base URL, workload and mode as arguments. A protocol-ready target requests `GET /start?width=W&height=H` with the physical drawing dimensions. In benchmark mode the response gives the duration in milliseconds after warmup. Start the workload clock when the response arrives. Interactive mode runs until the user closes the target.

The icon sample posts `index,changed,elapsedUs,startOffsetMs` to `/round`. The first round is scheduled at time zero, with `ceil(durationMs/1000)` planned rounds. The engine accepts each index once, records late and incomplete rounds and counts missing reports.

## Windows client ZIP

New Windows distributions identify the archive with `packageType` in the root `package.json`. The values are `full` for independently installable clients and `update` for overlays. The panel accepts complete clients only. Legacy manifests may omit this property. The desktop launcher requires its GPU enumeration script. A nonempty distribution must include target manifests. The same checks apply to HTTP uploads and watched files.

## Local result archive

The optional `settings.timingProfile` field accepts `quick`, `standard`, `custom` and `comparison`. Comparison runs also carry the existing repetition settings. Numeric warm-up, duration and capture times remain authoritative. Missing profiles display as recorded times. A linked retry of individual comparison slots has no three-run profile. Completed ZIP archives are immutable in the desktop UI. Retrying an unfinished slot from one creates a new suite and records its source in `benchmarkRetry`.


Starting with client 0.7.6, **All GPUs** plans one pass per physical adapter in the Windows inventory. Each resulting archive has an optional `settings.requestedAdapter` with the DXGI `name`, session-local `luid` and hardware `pnpId` of the intended adapter. `settings.requestedGpu` and `metrics.gpu.requested` retain the class preference for that pass. The observed renderer and its evidence remain in `metrics.gpu`. The optional `metrics.gpu.requestedAdapterStatus` reports whether the request was verified, mismatched, or unverified. Inspect `metrics.gpu.preferenceReason` when the request could not be verified. Explicit class preferences and Windows default are single-pass choices.

For a declared `jogl_opengl` or `sdl_opengl` renderer, the target can atomically write `java-renderer-ready.json` next to the configured renderer report before signaling readiness. Use schema version 2, the same run token and renderer PID, and the `early` scene-ready context with its pipeline, GL vendor, renderer and version. The runner checks the context against positive 3D activity from the same PID and physical adapter. The `java-renderer.json` measurement report and its context pair remain the proof for a completed run.

A native target can declare `"nativeRenderer": "d3d11"` to report the DXGI adapter of its drawing device. The runner supplies `BENCHMARK_STUDIO_NATIVE_RENDERER_PATH`, `BENCHMARK_STUDIO_NATIVE_RENDERER_TOKEN` and the optional exact adapter `BENCHMARK_STUDIO_NATIVE_ADAPTER_LUID`. Atomically write a ready report at the supplied path plus `.ready` after the first hardware presentation. Write the measurement report to the supplied path after an in-window hardware presentation. Each report carries `schemaVersion: 1`, `token`, `pid`, `adapterLuid`, `vendorId` and `deviceId`. The measurement report also carries the integer `atMs` since the measurement start. Both reports must agree and the engine checks positive 3D activity on that physical adapter for that PID.

Each fresh run produces `<UUID>.benchmark.zip`. For a benchmark suite the runner stores individual archives in the session’s `measurements/` subfolder and puts the complete `*.benchmark-suite.zip` in the session folder under `results/YYYY-MM-DD/` (UTC). Earlier `.mapbench.zip` archives remain readable. Members are `result.json`, `integrity.json` (SHA-256 and byte size for each payload) and `capture.png` when capture succeeds. Writers synchronize and validate a temporary archive before publishing a complete file. Importers verify the v1 schema, allowed paths and sizes, checksums and image contents. Repeating the same run and contents returns the original receipt. A different payload with the same ID is a conflict.

| Field | Measurement |
| --- | --- |
| `metrics.cpu` | User and kernel CPU-seconds for the Windows Job Object process tree. Mean percentage is 100 × CPU-seconds / (elapsed seconds × logical processors). Peak uses sampled windows. |
| `metrics.resourceLoad` | Optional version 1 assessment. `logicalProcessors` lists Windows processor-group and processor-index pairs in sample order. Per-processor `cpuLogicalPercent` covers all processes on the host. `targetThreadPercent` is the largest observed CPU-time delta of an identified thread in the target job, normalized to one logical processor. `gpu3dPercent` is the busiest attributed 3D engine on the verified rendering adapter in `gpuAdapterLuid`. Null represents a missing reading. |
| `metrics.resourceLoad.summary` | Each channel records a time-weighted mean, peak, count and valid milliseconds within the planned window. Paired durations require valid job CPU, target thread and GPU in the same interval. `gpuLimitedMs`, `cpuLimitedMs` and `bothBusyMs` record mutually exclusive observed patterns. A likely single-resource limit requires ≥90% on one side and <80% on the other for ≥70% of the planned window, with ≥80% paired coverage, ≥3 seconds and ≥3 paired samples. The server independently recomputes the summary and assessment on import. |
| `metrics.ram` | Mean and peak private working set in bytes and as a percentage of physical memory. A sample with incomplete process coverage is unavailable. |
| `metrics.samples` | Monotonic sample end and interval, CPU time and capacity percentage, private working set and tracked PIDs. Nominal interval is one second. |
| `metrics.display` | Physical monitor, Win32 client and initial target drawing dimensions. The historical field name for the drawing area is `mapViewportAtReady`, including for a timed target. |
| `metrics.capture` | Associated target window, PNG dimensions, capture request time (`atMs`), source and missing-data reason. For newly captured images, `pixelsReadAtMs` records when Windows returned the pixels, before PNG encoding. This can be after the measurement window. The image can contain a previously drawn frame. |
| `metrics.hudFps` | Historical FPS read from the target window’s visible counter. |
| `metrics.frames` | PresentMon displayed-frame count, FPS, measurement window and optional display intervals. |
| `metrics.applicationFrames` | Custom target's completed frame count, timing window, FPS, declared source and optional completion intervals. |
| `metrics.observedFrameRate` | Optional independent lower bound when a full Custom measurement window elapsed and the target missed its final report. `count` is the number of confirmed timeline completions, `windowMs` is the configured duration, `fps = count × 1000 / windowMs`, and `kind` is `lower_bound`. A positive count and a matching, ordered trace are required. Duplicate timestamps can represent separate completions. This field can also be derived from older archives containing the same evidence. |
| `metrics.frameTimeline` | Optional version 1 trace of the selected frame source on the collector's measurement clock. Within the contiguous observed interval `[startMs,endMs]`, `frameMs` contains each completed (Custom) or displayed (PresentMon) event, in order, at integer millisecond precision. Equal offsets are distinct events. `complete` requires a successful final count and full coverage from the observer start to the end. Custom measurement can begin slightly after collector time zero. The final target count can include completions beyond the common window. |
| `metrics.targetLiveness` | Optional independent responsiveness checks on the target window or Chrome page main thread. Records the source, status, totals and reason when inconclusive. Optional `checks` gives each observed interval, in milliseconds from the collector start, with outcome `response` or `timeout`. Chrome can recheck one outstanding request during a stall. A later response records observed recovery. |
| `metrics.gpu` | Requested preference, application method, observed physical GPU and verification state are separate fields. GPU Engine activity is correlated with target PIDs and DXGI adapter LUIDs. |
| `metrics.gpu.renderer` | Optional rendering-adapter evidence. `chrome_cdp_angle_d3d11` identifies the hardware ANGLE Direct3D 11 renderer in Chrome. `java2d_wgl_surface` identifies the OpenGL renderer of the measured Swing Java2D paint surface. `sdl_opengl_context` identifies the renderer of the measured native SDL window and retains the GL vendor, renderer and version in the private archive. A `verified` observation records PCI vendor and device IDs, the matching DXGI adapter LUID, the target GPU process ID and elapsed measurement time in milliseconds. An `unavailable` observation carries a reason. |
| `metrics.gpu.renderer.contextSamples` | Provenance for verified JOGL runs and optional for verified SDL runs. `readyAtMs` is the negative offset of the scene-ready GL reading relative to the target measurement start. The `jogl_opengl_context` source records GL vendor, renderer and version from the same current scene drawable and context at readiness and in a measured display callback (`measurement_render`). SDL also supports a measured successful swap (`completed_swap`). Verification requires positive 3D activity by the measured JVM on the matching physical adapter. |
| `metrics.timing` | UTC start, readiness, planned warmup and duration, elapsed time and sample period. |

Zero denotes a measured value. Null denotes unavailable data. Partial results preserve measured fields and missing-data reasons. The inventory presents individual computer/scenario measurements. Publishing a run includes its computer name. Screenshot publication is a separate setting. Private diagnostics and process IDs stay out of the public projection.


## Scenario descriptions and target-specific inputs

A scenario manifest may include a default English `name` and `description`, a `details` object of labelled string values and equivalent text in `translations.tr`. Point `expectedImage` to a reference PNG inside the package. These describe expected output. An actual window capture belongs to a measured run.

Java targets with framebuffer capture may declare `framebufferCapture` with `javaProperty`, `filePrefix`, and `source`. The runner passes the run directory in that JVM property. The target writes `<filePrefix>.ready`, processes `<filePrefix>.request`, and supplies `<filePrefix>.png` or `<filePrefix>.error` in that directory. Installations may list launcher logs that change between runs in `profiles/runtime-logs.json` as an array of package-relative `.log` files under `examples/`.

An optional `profiles/scenario-order.json` lists objects with an `id` field in display order. A target binding can opt into dataset checksums by declaring a package-relative `catalogDefinition` or `pilotDefinition` under `examples/` and the SHA-256 of its checksum manifest as `datasetSha256`. Use `datasetRoot` if the location cannot be inferred from the checksum manifest entries.

`previewAssets` is an optional ordered list of up to 32 desktop artwork entries. Each entry gives a `path` to a packaged PNG under `examples/` and an English `label`. Use `description` for extra information in the details dialog. Supply `translations.tr` on an entry to localize its label or description. The summary shows the first ten available previews. The details dialog shows the whole list.

```json
{
  "previewAssets": [
    {
      "path": "examples/parcel-lab/reference/parcel-lab-light-parcel-sorter.png",
      "label": "Parcel Sorter",
      "translations": {"tr": {"label": "Paket Ayrıştırma"}}
    }
  ]
}
```

Use package-relative forward-slash paths up to 240 characters. Each PNG must exist before importing the manifest and fit within 2 MiB and 2048 × 2048 pixels. A bundle may reference up to 64 MiB of unique preview files. To keep an existing `details` row in the dashboard without repeating it in the desktop details dialog, set the preview's `detailKey` to that row's exact key. Set `translations.tr.detailKey` when the display key is translated. The desktop never infers artwork from a row label or a target's private settings.

Adding or replacing only `previewAssets` leaves the scenario version and historical fingerprints intact. The expected screenshot and execution files have their existing version rules.

The optional `targetFiles` object maps target IDs to package-relative JSON files under `examples/`. When defined it limits the scenario to targets listed in that object. Multiple targets may bind to the same file. The client snapshots and hashes the selected file. Web adapters receive the encoded path as the `scenarioFile` query parameter, plus `scenarioId` and `lang`. Java adapters receive the config path and scenario ID after their original three arguments. Load the configuration from the run session’s loopback URL. Adapters define their own file contents. Increase the scenario version when changing its definition or bindings, and increase the data version when changing the input data.

For an offline deployment, copy the manifest to `schemas/catalog/scenarios/`, place the per-target files under their respective applications and supply the expected PNG at its referenced location. On the separately hosted dashboard, install the public manifest and reference PNG or edit the published reference from the admin interface. The dashboard serves the description, settings and expected image. Execution files and their private parameters stay in the client deployment.

## Standard-user suite

The default benchmark runs each compatible application and scenario pair. The [Parcel Lab scenarios](../examples/parcel-lab/manifests/scenarios/) specify 5,000 ms of warm-up, 12,000 ms of measurement and a screenshot 6,000 ms into measurement. A CLI duration override without a capture override uses the midpoint of the new duration. The desktop supplies all three override values together. See [timing profiles](../README.md#compare-runs).

An application that implements the [custom FPS protocol](../docs/custom-fps.md) can submit completed frames. `metrics.applicationFrames` records the source, count, measurement window, FPS and reason. An unavailable count is null. A valid report can record zero. `metrics.frames` records displayed frames when measured with PresentMon.

The optional `metrics.environment.memoryModules` records each installed module's capacityBytes and configuredSpeedMHz from Win32_PhysicalMemory.ConfiguredClockSpeed. Unknown speeds are null. memoryModulesReason describes incomplete or missing inventory.

## Target applications without a benchmark integration

A timed workload can start measurement after a target-owned visible window appears. Choose readiness `window` for an ordinary web page or Java main class. A native Windows executable uses window readiness automatically. Window-ready applications do not need a frame counter or a callback into the runner. A timed workload observes whatever the configured application does during that interval. Choose the title prefix of its main window to avoid measuring a launcher or splash screen.

```json
{
  "schemaVersion": 1, "id": "viewer", "version": "1.0.0",
  "name": "Desktop viewer", "kind": "native",
  "entry": "examples/viewer/viewer.exe", "windowTitle": "Desktop viewer",
  "capabilities": ["timed"]
}
```

Place the application's files under the package's examples directory and its manifest under schemas/catalog/targets. Add a timed scenario with the viewer's ID in targetFiles when it needs a specific case file. For a Java or native window-ready application, optional `arguments` is a list of literal command-line arguments. The explicit argument `{scenarioFile}` supplies a private copy of the bound JSON file for applications that accept a configuration path. Native processes start in their executable's directory.


## Fixed benchmark periods and recovery

A period download includes a root `studio-benchmark-period.json` with `sprintId`, `releaseId`, `bundleId` and `sourceSha256`. The runner copies that identity to the saved session plan and every result's `benchmarkPeriod`. A suite uses one period identity throughout. The server resolves the identity against the release snapshot saved with the period and checks the recorded application, scenario and measurement input digests. First delivery is accepted from the period start through the end date plus the configured grace days, inclusive in UTC. A repeated upload with identical archived bytes returns the original suite and period even after that deadline.

Artifact-aware managed releases include a `studio-benchmark-artifacts.json` inventory. The runner verifies the files listed for the selected application and reports `data.sha256.targetArtifacts`. The value is the SHA-256 of the UTF-8 checksum lines sorted by relative path, with each line containing the lowercase digest, two spaces, the path and a line feed. The sprint snapshot stores the expected value for each application and scenario pair.

Resume keeps the same suite and valid measures from the saved plan. A selected rerun records `benchmarkRetry.suiteId` and its original `slot` in each new result. These linked measurements remain visible in history and are excluded from paired and three-repeat comparisons. Starting over creates a fresh suite.

## FPS source and comparisons

Runner 0.8.0 writes `metrics.fpsMethod` as `presentmon` or `custom`. The collector starts after readiness and warm-up. A complete observation stores the frame count and measurement window. Zero denotes an observed zero. A missing reading carries a reason and null FPS.

PresentMon stores displayed FPS, collector version and target stream evidence in `metrics.frames`. Custom stores the application's declared frame source, count, window and rate in `metrics.applicationFrames`. Its time origin is receipt of the start response on the target's monotonic clock. See the [Custom FPS protocol](../docs/custom-fps.md) for target integration.

An available per-frame stream stores `frameTimes` with `sampleCount`, `p50Ms`, `p95Ms` and `p99Ms`. These are adjacent event intervals with both endpoints inside the half-open `windowMs` measurement window. `sampleCount` is one fewer than the event count when the stream has events, or zero for a measured zero. The nearest-rank percentile selects the sample at rank `ceil(sampleCount × percentile / 100)` from the sorted intervals. P50 needs at least one interval, P95 needs 20 and P99 needs 100. A percentile is null below its threshold. The parent stream identifies the source and window. Older PresentMon results may contain only their original top-level `p95Ms`, which is an alias for the nested value in new results. Older custom results may contain only a count and FPS.

The comparison profile stores `settings.comparison` with seed, one-based repetition index and repetition count. Each combination runs three times with independent launches and warm-up. Compare observations from the same FPS method and source with matching workload, version, GPU, display and timing. Summaries show individual measurements and valid repeat counts.

Historical results retain their original metrics and provenance. The HUD OCR method was used in older clients. Its region configuration and evidence are supported when reading historical manifests and archives.
