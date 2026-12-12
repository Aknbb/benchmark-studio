<p align="center">
  <img src="docs/images/benchmark-studio-icon.png" width="68" height="68" alt="">
</p>

<h1 align="center">Benchmark Studio</h1>

<p align="center">
  Run the same graphics workload across Windows apps and GPUs.<br>
  Find frame drops, compare CPU and memory use, and share results on your own dashboard.
</p>

<p align="center">
  <strong><a href="https://github.com/Aknbb/benchmark-studio/releases/download/v0.8.9/benchmark-studio-0.8.9-windows-x64.zip">Download Windows client</a></strong> ·
  <strong><a href="https://github.com/Aknbb/benchmark-studio/releases/download/v0.8.9/benchmark-studio-0.8.9-dashboard-windows-x64.zip">Download Windows dashboard</a></strong> ·
  <a href="https://github.com/Aknbb/benchmark-studio/releases/tag/v0.8.9">Release notes &amp; checksums</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/readme/quick-start.png">
    <img src="docs/images/readme/desktop.gif" width="920" alt="Benchmark Studio previews Parcel Lab, sets three repeats on one GPU and opens a completed six-run comparison.">
  </picture>
  <br>
  <sub>Windows 10 / 11 x64 · English and Turkish · <a href="docs/images/readme/quick-start.png">Setup</a> · <a href="docs/images/readme/results.png">Results</a></sub>
</p>

> A smooth average can hide a visible pause. Benchmark Studio records the time between frames so you can select the same few seconds in several runs and see where they differ. The examples below use simulated measurements.

### Features

- **Repeatable tests.** Choose applications, scenarios and GPUs. Set warm-up, measurement and screenshot times or use a preset.
- **Frame analysis.** Compare FPS, frame intervals and long gaps across three repeats. Use PresentMon for displayed frames or a [custom frame source](docs/custom-fps.md) from your application.
- **Local reports.** Review saved runs offline, resume an interrupted queue or [retry selected runs](docs/images/readme/retry.png).
- **Self-hosted dashboard.** Compare PCs, inspect individual measurements and control who can see results and screenshots.

## Quick start

Extract each ZIP you need into its own writable folder. The client and dashboard run independently.

| To try | Open | What happens |
| --- | --- | --- |
| A benchmark on your PC | **Start Benchmark Studio.cmd** | The client prepares both demo apps and opens the test planner. |
| The two [Parcel Lab demos](#parcel-lab) | **Preview Parcel Lab.cmd** | Choose a renderer and scene. Preview mode collects no measurements. |
| A [dashboard with sample results](#dashboard) | **Try Dashboard Demo.cmd** | A local browser opens four simulated measurements from two PCs. No sign-in is required. |
| A dashboard for your own results | **Start Dashboard.cmd** | Create an admin password on first launch. Results persist in a local SQLite database. |

The client requires [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) and about 1 GB of free space. The first launch downloads about 270 MB for Chrome for Testing, Temurin 21 and Three.js. The [setup script](scripts/prepare-runtime.ps1) verifies the downloads with SHA-256. After setup, open `BenchmarkStudio.App.exe` to work offline. The dashboard ZIP includes Python and runs offline from the first launch.

### Run your first benchmark

1. In **Tests → Shared scenarios**, select **Conveyor Monitor** and **Parcel Sorter**.
2. Check only **Conveyor sorting · light**. Click its name to preview the scene. The checkbox controls whether the scenario runs.
3. Open **Run settings**, choose **Quick** and one graphics card, then click **Apply**.
4. Check that the queue shows **2 runs**. Click **Start benchmark** and keep each demo in the foreground on the same monitor.
5. Open **Frame analysis** to inspect individual frames or **Tests → Local report** to review the session.

Each app warms up for 3 seconds and records for 4 seconds. Allow 14 seconds in total, plus launch and save time. Measuring displayed frames requires Windows trace permissions. See [Troubleshooting](#troubleshooting) if PresentMon cannot start.

## Parcel Lab

Two demo applications render the same conveyor scene with different graphics libraries. In **Preview Parcel Lab.cmd**, choose **3** or **4** to see the handling icons below. Options **1** and **2** open the light sorting scene.

| Conveyor Monitor · Java2D | Parcel Sorter · Three.js / WebGL |
| :---: | :---: |
| <picture><source media="(prefers-reduced-motion: reduce)" srcset="examples/parcel-lab/reference/parcel-lab-billboards-conveyor-monitor.png"><img src="docs/images/readme/conveyor-monitor.gif" width="460" alt="Java2D renders marked parcels on six moving conveyor belts."></picture> | <picture><source media="(prefers-reduced-motion: reduce)" srcset="examples/parcel-lab/reference/parcel-lab-billboards-parcel-sorter.png"><img src="docs/images/readme/parcel-sorter.gif" width="460" alt="The Three.js renderer shows the same shipment and handling icons."></picture> |
| [Java source](examples/parcel-lab/java/) · [Still image](examples/parcel-lab/reference/parcel-lab-billboards-conveyor-monitor.png) | [Web source](examples/parcel-lab/web/) · [Still image](examples/parcel-lab/reference/parcel-lab-billboards-parcel-sorter.png) |

The animations use a fixed playback speed. Both apps read the same [scene file](examples/parcel-lab/scenes/shared-billboards.json). In Studio, use **Image source** to [switch between the reference images](docs/images/readme/parcel-icons.png) without changing the test queue.

<details>
<summary>Explore all six scenarios and run the demos from source</summary>

### Choose a scenario

Under **Shared scenarios**, **Normal** selects both the light and regular sorting runs. **Stress** selects the heavy run. Under **App-specific**, choose an app to see its own workload.

| Scenario | Load |
| --- | --- |
| [Conveyor sorting · light](examples/parcel-lab/manifests/scenarios/parcel-lab-light.json) | 650 parcels on 8 lanes |
| [Conveyor sorting](examples/parcel-lab/manifests/scenarios/parcel-lab-sorting.json) | 1,900 parcels on 12 lanes |
| [Parcel handling · billboards](examples/parcel-lab/manifests/scenarios/parcel-lab-billboards.json) · select individually or with **All** | 180 parcels on 6 lanes, 30 moving icons |
| [Conveyor sorting · heavy](examples/parcel-lab/manifests/scenarios/parcel-lab-stress.json) | 3,300 parcels on 16 lanes |
| [Moving inspection lights](examples/parcel-lab/manifests/scenarios/parcel-lab-inspection.json) · Parcel Sorter | 1,500 parcels on 10 lanes |
| [Parcel routing overlay](examples/parcel-lab/manifests/scenarios/parcel-lab-routing.json) · Conveyor Monitor | 2,300 parcels on 12 lanes |

### Standalone previews

With the [desktop ZIP](#quick-start), run **Preview Parcel Lab.cmd**. To launch just one scene from the [source folder](#get-the-source), choose an example below and run its commands in Windows PowerShell. These previews do not record measurements.

#### Conveyor Monitor

Install a [JDK 11 or later](https://adoptium.net/temurin/releases/) with `java` and `javac` on `PATH`. The Java2D demo opens with the routing overlay. Close the window to stop it.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned `
  -File .\examples\parcel-lab\java\build.ps1
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned `
  -File .\examples\parcel-lab\java\run.ps1
```

#### Parcel Sorter

Use [Python 3](https://www.python.org/downloads/windows/) and a WebGL 2 browser. The first command needs [Node.js 24](https://nodejs.org/en/download) and [pnpm 11](https://pnpm.io/installation) to install and verify [Three.js](examples/parcel-lab/web/vendor/LICENSE.txt).

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned `
  -File .\examples\parcel-lab\web\install.ps1
python .\examples\parcel-lab\web\serve.py
```

The Python command opens a local page. Select **Parcel handling · billboards** under **Scenario** and use **Pause** to inspect the moving icons. Press `Ctrl+C` in the terminal to stop the server.

For the same scene in Conveyor Monitor, build the Java demo above and run

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned `
  -File .\examples\parcel-lab\java\run.ps1 -Scene .\examples\parcel-lab\scenes\shared-billboards.json
```

</details>

## Compare runs

Switch from **Quick** to **3 repeats** in **Run settings**. With two apps, one scenario and one GPU, Studio schedules six runs. Match the scenario version, frame source, driver, render size and power settings across comparisons. Check which GPU actually rendered the scene.

### Frame analysis

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/readme/frame-analysis.png">
    <img src="docs/images/readme/frame-analysis.gif" width="920" alt="Selecting seconds 5 to 8 across three Parcel Sorter runs and locating a gap of 184 milliseconds in the third run.">
  </picture>
</p>

In the [selected three seconds](docs/images/readme/frame-analysis.png), repeat 2 delivered **144 frames** with no gap above 100 ms. Repeat 3 delivered **130 frames** and had one **184 ms** gap. It still met the 30 FPS target in every full second. Choose **Longest gap** to pinpoint the pause.

[Timing profiles](docs/public-client.md#benchmark-timing) · [Custom timing](docs/images/readme/custom-timing.png) · [Reading frame times](docs/public-client.md#inspecting-frame-times) · [Saving and retrying](docs/public-client.md#saving-and-retrying)

<details>
<summary>Pause a queue or require the full scenario list</summary>

### Pause, resume or stop

Choose **Pause** to finish the current run and wait before starting the next one. When Studio shows **Ctrl+Alt+P**, use that shortcut to keep the measured app in front. **Undo pause** clears a pending request. **Resume** continues the queue. Time spent paused is excluded from the remaining time estimate.

During an active benchmark, Studio asks Windows to keep the display and computer awake. It releases the request while paused and when the benchmark ends. If Windows locks during a measurement, Studio drops the interrupted attempt and retries it after unlock. If you also requested a manual pause, choose **Resume** after unlocking.

To end a benchmark early, open **Stop** and choose one of these options.

- **Stop and keep results** preserves completed measurements in History so you can finish the missing runs later.
- **Cancel and discard results** deletes the measurements made since you started or resumed this benchmark. Earlier results are preserved.

When upgrading, finish any pending runs with the original client and extract the new version into a fresh folder.

### Require all scenarios

To require every compatible scenario in a deployment, save [scenario-policy.json](docs/examples/scenario-policy.json) next to `benchmark-studio.exe` and restart the client.

```json
{"requireAllScenarios": true}
```

The application and timing controls stay available. The shared view runs every compatible shared scenario for each selected application. The app-specific view runs every compatible scenario for that application. Selecting a row only changes the preview.

The runner checks the plan before starting. A plain `bench` uses the full shared catalog. A subset, an incomplete older plan or a selective retry is rejected. You can stop, keep the results and resume a full plan from History. Completed runs are preserved.

Omit the file or set the value to `false` to allow selection. Invalid files block a new benchmark. Include the file in the base component when building managed packages. This is a local policy. To prevent local changes, restrict write access to the file and the installed binaries. It does not validate uploads from other clients.

</details>

## Dashboard

### Start a local dashboard

Extract the [dashboard ZIP](https://github.com/Aknbb/benchmark-studio/releases/download/v0.8.9/benchmark-studio-0.8.9-dashboard-windows-x64.zip) and run **Try Dashboard Demo.cmd**. Open <http://127.0.0.1:8766/demo/> if the browser does not open automatically. The demo uses a temporary database. Press `Ctrl+C` in the console to stop it.

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/readme/dashboard.png">
    <img src="docs/images/readme/dashboard.gif" width="920" alt="The dashboard compares FPS, CPU and RAM, then shows the two demo PCs, the scenario catalog and four measurements.">
  </picture>
</p>

In [Summary](docs/images/readme/dashboard.png), Conveyor Monitor averages **50.35 FPS**. Select the value to see the two readings behind it, **58.5 FPS** and **42.2 FPS**. Filter by **Computer** to inspect each PC or open [Scenarios](docs/images/readme/scenarios.png) to see the workload.

### Share a suite

1. Run **Start Dashboard.cmd**. Choose an admin password and sign in at <http://127.0.0.1:8765/> as `admin`.
2. In the desktop client, open **⋯ → Results folder**. Find the completed `.benchmark-suite.zip` under the run date and keep it intact.
3. Choose **Upload results** in the browser and select the ZIP. To compare a second PC, copy its ZIP to the dashboard PC and upload it there.

**Browser uploads publish measurements immediately, including the computer name.** Screenshots have a separate visibility setting. Review [accounts, access and network deployment](server/README.md) before sharing the dashboard.

For direct uploads, choose **Connect dashboard** in the desktop client. Enter the full address, use **Test connection**, then **Verify and save**. Open a completed session in **History** and select **Send to dashboard**. **Refresh publication** checks which runs the administrator has made public.

### Publish a desktop bundle

To distribute a fully prepared client on your own network, use the [Windows packaging guide](packaging/dashboard/README.md) and the command below. Finish first-run setup and close Studio first. Use the original download as the file list.

```powershell
.\app\runtime\python.exe -I -B .\app\package_client.py `
  "$HOME\Downloads\benchmark-studio-0.8.9-windows-x64.zip" `
  C:\BenchStudio C:\BenchDashboard\client-full.zip
```

The tool uses the desktop ZIP as a file list, picks up edits to those files and verifies the runtime files. It leaves out local results, user preferences and `panel.url`. Review your changes and third-party redistribution terms before sharing. See [adding an application](packaging/dashboard/README.md#add-an-application-to-a-full-bundle) for additional files and reference images. Once you publish a managed release, use **Client releases** for future updates.

## Build from source

### Get the source

```powershell
git clone --branch v0.8.9 https://github.com/Aknbb/benchmark-studio.git
cd benchmark-studio
```

<details>
<summary>Build the Windows client and install the demos</summary>

Open **Windows PowerShell 5.1** in the repository root.

### Install the build tools

- **Runner** — Install [rustup](https://rustup.rs/) and an x64 MinGW-w64 GNU toolchain. Make sure [GNU Binutils](https://packages.msys2.org/package/mingw-w64-ucrt-x86_64-binutils) provides `as.exe` and `dlltool.exe` on `PATH`.
- **Desktop** — Install [Node.js 24](https://nodejs.org/en/download), [pnpm 11](https://pnpm.io/installation) and the [WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/).
- **Java demo** — Install a [JDK 11 or later](https://adoptium.net/temurin/releases/) with `javac` on `PATH`.

Check that PowerShell can find the tools before building.

```powershell
Get-Command rustup, cargo, as.exe, dlltool.exe, node, pnpm, javac
```

### Build the runner and desktop

```powershell
rustup toolchain install stable-x86_64-pc-windows-gnu
cargo +stable-x86_64-pc-windows-gnu build --locked --release `
  --manifest-path runner/Cargo.toml --target x86_64-pc-windows-gnu
$bin = '.\runner\target\x86_64-pc-windows-gnu\release'
Copy-Item "$bin\benchmark-studio.exe" .

powershell.exe -NoProfile -ExecutionPolicy RemoteSigned `
  -File .\desktop\build.ps1
Copy-Item .\desktop\dist-windows\BenchmarkStudio.App.exe .
Copy-Item .\desktop\dist-windows\WebView2Loader.dll .
```

### Install Parcel Lab and launch

The first script downloads and verifies the demo runtimes, Three.js and PresentMon. The second compiles Conveyor Monitor and imports both apps and their scenarios. Use a fresh checkout if an existing catalog contains earlier target or scenario versions.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned `
  -File .\scripts\prepare-runtime.ps1
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned `
  -File .\examples\parcel-lab\install.ps1
.\benchmark-studio.exe list --root .
.\BenchmarkStudio.App.exe
```

Check the catalog for `parcel-sorter` and `conveyor-monitor`, then [run your first benchmark](#run-your-first-benchmark).

<details>
<summary>Runtime files and manual setup</summary>

- Extract the complete **chrome / win64** archive from [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) so that `runtime/chrome/chrome.exe` and its supporting files sit together.
- Place [Temurin 21 JRE](https://adoptium.net/temurin/releases/) under `runtime` so that `runtime/bin/javaw.exe` exists. Studio also checks `JAVA_HOME` and `PATH`.
- Save `PresentMon-2.6.0-x64.exe` from [PresentMon 2.6.0](https://github.com/GameTechDev/PresentMon/releases/tag/v2.6.0) as `tools/PresentMon/PresentMon.exe`.
- Run `examples/parcel-lab/install.ps1` as shown above. If the two Three.js modules are missing, the installer restores them with pnpm.

</details>

### Command line

Use the same Rust runner for scripted tests. From the initialized client folder, this example lists the Normal set and then measures the light scenario on the default GPU with PresentMon.

```powershell
.\benchmark-studio.exe list --scenario-set normal
.\benchmark-studio.exe bench --target all --scenario parcel-lab-light `
  --gpu default --fps-method presentmon --timing-profile quick
```

Replace `--timing-profile quick` with `--timing-profile comparison` for three repeats. Run `.\benchmark-studio.exe --help` for the full list of options.

</details>

<details>
<summary>Run the dashboard with Python 3.11 or later</summary>

### Run the dashboard from source

Install [Python 3.11 or later](https://www.python.org/downloads/windows/). In the [source folder](#get-the-source), run these commands once. Choose an administrator password of 12–128 characters when prompted.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r server/requirements.txt
.\.venv\Scripts\python.exe -m server create-user admin
```

Start the dashboard with the following command. Use it again whenever you restart the service.

```powershell
.\.venv\Scripts\python.exe -m server serve
```

Open <http://127.0.0.1:8765/> on the same PC and sign in as `admin`. Keep the terminal open while using the dashboard. Press `Ctrl+C` to stop it. By default your data stays in `data/dashboard.sqlite3`.

</details>

### Extend and test

A **target** describes how to launch an application. A **scenario** describes its workload, timing and reference images. Start with the [web target](examples/parcel-lab/manifests/targets/parcel-sorter.json), [Java target](examples/parcel-lab/manifests/targets/conveyor-monitor.json) and [shared scenario](examples/parcel-lab/manifests/scenarios/parcel-lab-sorting.json).

Follow the [manifest and result contracts](schemas/contract.md) to add your own workload. If your app reports completed frames, use the [custom FPS protocol](docs/custom-fps.md). To use that source in the desktop client, set `{"useCustomFps":true}` in `fps.json` beside the runner and restart Studio. Only compatible targets will be available. Compare runs that use the same frame source.

<details>
<summary>Development checks and project guides</summary>

```powershell
cargo +stable-x86_64-pc-windows-gnu test --locked `
  --manifest-path runner/Cargo.toml --target x86_64-pc-windows-gnu
pnpm --dir desktop install --frozen-lockfile --ignore-scripts
pnpm --dir desktop check
pnpm --dir desktop test
.\.venv\Scripts\python.exe -m unittest discover -s server -t .
```

[Desktop build guide](desktop/README.md) · [Client timing](docs/public-client.md#benchmark-timing) · [Dashboard browser checks](dashboard/tests/README.md)

</details>

### Reporting a problem

[Open an issue](https://github.com/Aknbb/benchmark-studio/issues/new) with the Studio version, Windows build, graphics driver, app and scenario versions, FPS source and steps to reproduce the issue. Remove computer names, credentials, private URLs and screenshots containing personal data before sharing a report.

## Troubleshooting

**No desktop executable in the ZIP?** Get the [desktop client](#quick-start) and extract the entire folder. Keep both executables, `WebView2Loader.dll` and the `scripts` folder together. The [dashboard](#start-a-local-dashboard) runs separately in your browser.

**First launch stopped?** Check the console message, available disk space and network connection. Run **Start Benchmark Studio.cmd** again. For a checksum mismatch or a partial runtime, extract a fresh copy into a new folder. Keep existing results.

**Windows blocked a script?** The desktop launchers use Windows PowerShell. If your policy restricts downloaded scripts, consult your administrator or use a trusted [Git checkout](#get-the-source). To check a ZIP before extraction, compare the output of `Get-FileHash` in PowerShell with the matching digest on the [release page](https://github.com/Aknbb/benchmark-studio/releases/tag/v0.8.9).

**Demos missing or Start benchmark unavailable?** Select a compatible app, scenario and GPU. Parcel Lab requires PresentMon. Leave `fps.json` absent or set `{"useCustomFps":false}` and restart Studio. For a source build, check the [installer output](#install-parcel-lab-and-launch).

**Missing FPS?** A missing reading differs from a measured zero. Check the recorded reason. To test capture permissions, run this from the folder containing the Windows client.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned `
  -File .\scripts\check-presentmon.ps1 -Root "$PWD"
```

Success is silent. For `presentmon_missing`, check the [runtime files](#install-parcel-lab-and-launch). For `presentmon_etw_permission_denied`, ask an administrator to grant your account trace access through **Performance Log Users**. Sign out of Windows and sign back in, then repeat the check from a normal PowerShell window. See [PresentMon permissions](https://github.com/GameTechDev/PresentMon#readme).

**A Java run shows partial FPS data?** Use the latest desktop release. Some drivers report a zero swap-chain address for Java2D OpenGL copies. Studio accepts timed display events from a single verified Java2D window and records the scope as `target_window_pid_java2d_wgl`. Mixed streams or missing display evidence still produce an unavailable measurement. Keep the benchmark window in front and rerun the affected test.

**Dashboard unavailable?** Start the [service](#start-a-local-dashboard) and open the address in a browser. Studio checks the saved address first, then `panel.url` beside the runner.

#### License

Benchmark Studio is licensed under the **[MIT License](LICENSE)**.

#### Contact

Feel free to get in touch with questions or ideas for Benchmark Studio. You can reach me at [akinbuyukbulut@gmail.com](mailto:akinbuyukbulut@gmail.com) or connect with me on [LinkedIn](https://www.linkedin.com/in/akinbuyukbulut/) and [GitHub](https://github.com/Aknbb).
