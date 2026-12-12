# Windows desktop client

The desktop client uses Svelte, TypeScript and a Rust bridge built with Tauri. It calls the [runner](../runner/) for catalog imports, measurements and saved sessions.

## Build and launch

Follow the [build prerequisites](../README.md#build-from-source). Run these commands in Windows PowerShell from the repository root after building the runner.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\desktop\build.ps1
Copy-Item .\desktop\dist-windows\BenchmarkStudio.App.exe, .\desktop\dist-windows\WebView2Loader.dll .
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\examples\parcel-lab\install.ps1
.\BenchmarkStudio.App.exe
```

The build restores locked dependencies, checks the Svelte components, runs the model tests, builds the web assets and compiles and tests the Windows bridge. Keep both output files beside `benchmark-studio.exe`. The application also uses the scripts, catalog and runtime files in the checkout.

If the linker cannot generate an import library, check that `Get-Command as.exe,dlltool.exe` finds the x64 MinGW-w64 tools in the same terminal.

## Test the frontend

```powershell
pnpm --dir desktop install --frozen-lockfile --ignore-scripts
pnpm --dir desktop check
pnpm --dir desktop test
pnpm --dir desktop build
```

For a desktop interaction test, configure [Playwright and Chrome](../dashboard/tests/README.md), then run the following from the repository root.

```powershell
Push-Location desktop
try { node tests/desktop.mjs } finally { Pop-Location }
```

The browser test uses simulated measurements. Use [Parcel Lab](../README.md#parcel-lab) to collect data from your own system.
