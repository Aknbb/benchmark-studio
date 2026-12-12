# Running a comparison

Start with the [two-run walkthrough](../README.md#run-your-first-benchmark). The **Tests** screen lists compatible applications and scenarios. Clicking a scenario name opens the preview. Its checkbox adds it to the queue.

## Benchmark timing

The queue counts each compatible application and scenario pair once per selected GPU and repeat. Two applications on one shared scenario, two GPUs and three repeats produce **12 runs**. An application-specific scenario counts only for its matching application.

| Profile | How to use it |
| --- | --- |
| Quick | Confirm that the app launches, the expected GPU renders the scene and the trace contains frames. |
| Standard | Measure once using the scenario's normal warm-up and recording times. |
| 3 repeats | Repeat the standard measurement three times and look for inconsistent results. |
| Custom timing | Choose the warm-up, recording duration and screenshot offset. The offset starts at the beginning of recording. |

A [Parcel Lab light run](../examples/parcel-lab/manifests/scenarios/parcel-lab-light.json) in Standard mode warms up for 5 seconds, records for 12 seconds and captures a screenshot 6 seconds into recording. Launch and archive time add to the overall duration.

![The custom timing controls show the warm-up, recording and screenshot fields.](images/readme/custom-timing.png)

Keep the display, driver, power mode, resolution, app build and input data fixed. Keep the target visible and in focus. Check the observed rendering adapter in the result before comparing GPUs.

## Inspecting frame times

Open **Frame analysis** for a run with frame timestamps. Drag across a slow interval and compare the matching time range across repeats. Select **Longest gap** to move to the largest interval.

![The same interval selected across three recordings of the web demo.](images/readme/frame-analysis.png)

| Reading | What it tells you |
| --- | --- |
| FPS | How many frames the selected source recorded per second. PresentMon counts displayed frames. A [custom source](custom-fps.md) reports a point chosen by the application. Keep the same source across runs. |
| Frame time | The time between two consecutive frames. A 100 ms gap spans about six frame intervals at 60 FPS. |
| P95 | The time at or below which 95% of the observed frame intervals fall. P95 needs at least 20 intervals, P99 needs 100. |
| Smoothness | The share of complete one-second intervals that reach **Target FPS**. Try the default of 30 FPS and adjust it to the needs of the application. |

A missing reading means the collector could not supply a value. A measured zero means it observed no frames in the window. Older results with only totals may have no timeline.

## Saving and retrying

Open **Tests → Local report** for offline review. **Results folder** opens the saved files. Keep the completed `.benchmark-suite.zip` intact when [uploading to a dashboard](../README.md#share-a-suite).

Choose **Stop and keep results** to save progress. Open **History → Unfinished**, select the session and choose **Resume benchmark**. Completed runs stay saved. The interrupted run starts over with the original settings.

To repeat specific runs, use **Choose runs**, mark the runs and choose **Run selected**. A retry after archiving creates a linked session and preserves the original ZIP.

[Back to the project](../README.md)
