# Custom FPS reporting

Custom FPS measures completed work at a named point in the target's rendering pipeline. A web renderer can report completed draws, and an OpenGL target can report successful swaps on its measured drawable. Studio derives FPS from the submitted count and configured window. PresentMon measures displayed frames on supported Windows paths.

For desktop benchmarks, set `{"useCustomFps":true}` in the client package's `fps.json` and restart Studio. For a command-line benchmark, pass the method with the run arguments.

```powershell
.\benchmark-studio.exe bench --target 'your-target-id' --scenario 'your-scenario-id' --fps-method custom --gpu default
```

## Target setup

Set `frameReportSource` in the target manifest. Use an identifier of up to 64 ASCII letters, digits, periods, underscores and hyphens, starting with a letter or digit. Preserve the identifier across versions that count the same event. A target that counts completed scene draws can use `scene_draw_complete`. A target that counts successful OpenGL swaps can use `opengl_swap_complete`.

Protocol-ready targets use their normal `GET /start?width=<pixels>&height=<pixels>` request after the first complete draw. Window-ready targets receive the run's loopback URL through a `{sessionUrl}` argument and can request `GET /v1/frame-start` before measurement starts. Both requests wait for warmup to finish and return the window length in milliseconds as plain text. Allow 150 seconds for a protocol-ready start or 330 seconds for a window-ready start that may also wait for the window. The window-ready endpoint returns 404 when custom reporting is inactive.

A custom start response adds the `X-Benchmark-Run-Id`, `X-Benchmark-Frame-Token` and `X-Benchmark-Frame-Source` headers. Check the source against the compiled or configured source before enabling the counter. If the headers are absent from the normal start response, keep running the workload with the counter disabled.

Start a monotonic clock on receipt of the response. Increment an integer counter once per completed event in that window and send one same-session `POST /v1/frame-report` with `Content-Type: application/json` after the full window elapses. Use the run ID and token from the response and the same duration as returned by the runner.

```json
{
  "schemaVersion": 1,
  "runId": "00000000-0000-4000-8000-000000000001",
  "token": "00000000-0000-4000-8000-000000000002",
  "source": "opengl_swap_complete",
  "count": 120,
  "windowMs": 2000
}
```

A frame count occupies an unsigned 32-bit integer and may be zero. A successful submission returns HTTP 200. The same body may be retried after a transient transport error. A conflicting, premature, or expired submission returns 409, malformed input returns 400, and mismatched identity returns 403. Keep the window and target process alive through report delivery. Studio accepts reports for up to eight seconds after its measurement window ends. This allowance is only for delivery. The counter window stays fixed. A valid zero count records 0 FPS. If the screenshot alone is unavailable, a verified custom report can still complete. See `metrics.capture.reason` for the capture error. Missing counters, interrupted measurements, lost focus and GPU mismatches still affect the run status. If a live target misses the deadline, its final count stays null and carries the reason `custom_frame_report_missing`. When the collector completed the configured window, the report can still show a lower bound from confirmed timeline events. The nonce authenticates the run handshake against accidental cross-run delivery. A target controls its own count.

When the start response includes `X-Benchmark-Frame-Times: 1`, a target that records completion timestamps can include the optional `frameTimes` object. Record intervals on the same clock used for the count between consecutive completions with both timestamps inside the window. Send the interval count as `sampleCount` and the nearest-rank percentiles in milliseconds as `p50Ms`, `p95Ms` and `p99Ms`. Sort the measured intervals and choose `ceil(sampleCount × percentile / 100)`, with the first rank numbered one. Use null for P50 below one interval, P95 below 20 and P99 below 100. For the 120-frame example, `sampleCount` is 119. A completed window with zero or one frame has zero intervals and all three percentiles are null. Targets that only count frames can continue sending the original body.

## Optional frame timeline

When the start response includes `X-Benchmark-Timeline-Origin-Ms`, it gives the collector's start time in Unix epoch milliseconds. Read the local UTC and monotonic clocks together at the start of the target window. Set `startMs` to the elapsed milliseconds since the collector origin and use the monotonic clock for all subsequent offsets. If the clocks cannot be aligned, continue with the ordinary frame report.

On the same session, send consecutive JSON batches to `POST /v1/frame-progress`. Include the same `runId`, `token` and `source` as the terminal report. Each batch carries the fixed `startMs`, the number of frame events sent in previous batches (`offset`), and an ordered array of integer completion times relative to the target's start (`frameMs`). Set `throughMs` to the last time through which all completions have been accounted for. Empty batches can confirm intervals during which no frame completed. Send `closed: true` only when the whole window was observed and `throughMs` equals the configured duration.

The supplied targets flush about every 250 ms outside the render callback, with at most 128 events per batch and 65,536 retained per run. A retry can repeat the same batch. If observation or delivery stops, the collector retains the contiguous part it received. The ordinary terminal report still supplies the whole-window FPS. The timeline in the saved result uses the collector's time axis and clips events outside its measurement window. With a missing final report, two confirmed completions in a configured 20-second run establish at least 0.10 FPS. The denominator includes the entire 20 seconds even if timestamp delivery stopped earlier. An empty or unavailable partial trace leaves FPS unknown. A valid terminal frame count remains authoritative, including zero.

## Independent response checks

During the measurement window Studio also checks whether the measured target can service work. For a web target it posts a message on the main thread of the exact Chrome page via the private debugging pipe. For a native or Java target it sends a timed window message to the identified target window. Two consecutive two-second deadlines on the same target establish an unresponsive interval. Two or more timely responses with no missed deadlines establish responsiveness during the checks. Short or interrupted observations can be inconclusive.

The response status and counts are recorded in `metrics.targetLiveness`. New measurements also include each check's start time, end time and outcome. A window can respond while drawing is paused. A window capture can retain the last drawn frame during a stall. The report places it at the end of the pixel read when that timestamp is available.

## Renderer hooks

Increment the browser counter after rendering the scene. A standalone `requestAnimationFrame` observer measures browser callback cadence and can continue while a scene stops drawing.

On Java targets count completed frames on the rendering thread and send the final report from a worker so the render thread stays free.

For JOGL, use an on-screen double-buffered drawable. If your renderer owns its swap, disable automatic swaps with `setAutoSwapBufferMode(false)` and call `completed()` immediately after its successful `GLDrawable.swapBuffers()`. With JOGL automatic swapping, a `GLEventListener.display()` callback can supply a draw-completion count with its own source ID.

For LWJGL, call `completed()` on the context thread immediately after `glfwSwapBuffers` returns without error, or after `SDL_GL_SwapWindow` reports success. Keep the window handle, VSync and pacing settings identical across comparable runs. A swap handoff has its own source and can complete before the frame appears on screen. [JOGL user guide](https://jogamp.org/jogl/doc/userguide/), [LWJGL GLFW API](https://javadoc.lwjgl.org/org/lwjgl/glfw/GLFW.html)

## Verification

The Windows runner's Rust tests exercise frame reporting, retries, and timing. Run them from the repository root.

```powershell
cargo +stable-x86_64-pc-windows-gnu test --locked --manifest-path runner/Cargo.toml --target x86_64-pc-windows-gnu session::tests
```
