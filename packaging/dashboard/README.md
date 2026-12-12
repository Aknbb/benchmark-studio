# Windows dashboard package

For a ready-to-run copy, [download the Dashboard ZIP](https://github.com/Aknbb/benchmark-studio/releases/download/v0.8.9/benchmark-studio-0.8.9-dashboard-windows-x64.zip) and follow [the quick start](../../README.md#start-a-local-dashboard). For a standard Python installation, see the [server guide](../../server/README.md).

## Add an application to a full bundle

Start with a clean desktop installation and complete the initial download. Keep the original GitHub desktop ZIP for the file list. The [bundle command](../../README.md#publish-a-desktop-bundle) uses the Python interpreter included with the dashboard.

1. Add your application under `examples/`. Register it in `schemas/catalog/targets/` using a unique ID. The [Parcel Sorter target](../../examples/parcel-lab/manifests/targets/parcel-sorter.json) shows the web format.
2. Add a scenario to `schemas/catalog/scenarios/`. For an app-specific test, set `applicationId`, `referenceTargetId`, `targetFiles` and `expectedImagesByTarget` using the new target ID. See the [inspection scenario](../../examples/parcel-lab/manifests/scenarios/parcel-lab-inspection.json). Capture the scene as a real PNG. Include every asset used by the page.
3. Preview and run the app locally. Check that it appears in its own benchmark area and produces a complete result. Increment the appropriate version when changing an existing workload.
4. From the dashboard folder, list each new file with `--add`. Use forward slashes and paths relative to the prepared desktop folder. This example assumes you created an app called `wave-monitor`.

```powershell
.\app\runtime\python.exe -I -B .\app\package_client.py `
  "$HOME\Downloads\benchmark-studio-0.8.9-windows-x64.zip" `
  C:\BenchStudio C:\BenchDashboard\client-expanded.zip `
  --add examples/wave-monitor/index.html `
  --add examples/wave-monitor/waves.mjs `
  --add examples/wave-monitor/scene.json `
  --add examples/wave-monitor/reference.png `
  --add schemas/catalog/targets/wave-monitor.json `
  --add schemas/catalog/scenarios/wave-sweep.json
```

Choose a new output filename outside the desktop folder. The builder checks the pinned runtime and web dependencies, restores the original scenario presets and validates the ZIP with the dashboard server. If the runtime check fails, set up a fresh copy from the matching release. Review the files, including any edited source, for secrets and redistribution rights.

As an administrator, choose **Windows client bundle → Publish client ZIP**. Download the new bundle in a separate browser session. Check that both the existing tests and the added target are available. For deployments already using **Client releases**, [publish a new component selection](../../server/README.md#publish-selected-windows-client-packages).

## Build the offline ZIP

Use a clean checkout containing this directory on Windows 10 or 11 x64.

From the repository root, run these commands in PowerShell with Python 3.11 or later. The build environment generates two sample suites from the public Parcel Lab reference images. The shipped interpreter and wheels are pinned separately for Windows x64.

```powershell
python -m venv .venv
$py = '.\.venv\Scripts\python.exe'
& $py -m pip install -r server/requirements.txt
$dir = 'dist\dashboard'
New-Item -ItemType Directory -Force $dir | Out-Null
$file = 'python-3.14.11-embed-amd64.zip'
$url = "https://www.python.org/ftp/python/3.14.11/$file"
Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile "$dir\$file"
& $py -m pip download --only-binary=:all: --require-hashes `
  --platform win_amd64 --implementation cp --python-version 3.14 `
  --abi cp314 -r packaging/dashboard/requirements-win64.lock `
  --dest "$dir\wheels"
& $py packaging/dashboard/build.py "$dir\$file" "$dir\wheels" $dir
```

The builder verifies the [Python distribution](https://www.python.org/downloads/release/python-31411/) and all wheel hashes before use. It creates a new ZIP and a `.zip.sha256` file. Use a fresh output directory when rebuilding. Compression and bytecode can vary across builds, so verify each archive against its own checksum.

## Check the package

1. Extract the ZIP into a new writable folder. Run **Try Dashboard Demo.cmd** and confirm that **Summary** shows two computers and four measurements across both apps. Check a screenshot under **Measurements**.
2. Stop the demo with `Ctrl+C`. Run **Start Dashboard.cmd** and create a test password. The new database should contain no runs.
3. In this disposable installation, sign in as `admin`. Upload `app\samples\demo-A.benchmark-suite.zip` and check that two measurements appear. Export a report.
4. Restart the dashboard and check that the two measurements remain. Running the demo again should still show four simulated measurements.

Keep the test installation separate from production. The builder takes source files, public reference images and locked dependencies as inputs. It never includes account data, previous uploads or a local database.
