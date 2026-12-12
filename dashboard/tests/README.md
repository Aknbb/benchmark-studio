# Dashboard browser tests

These tests use Playwright, a local Chrome executable and sample results. They exercise the interface without a running dashboard service or a benchmark session.

From the repository root in PowerShell, point the test runner to a local Playwright installation and Chrome for Testing. The example keeps the test dependency in the ignored `tools/` folder.

```powershell
New-Item -ItemType Directory -Force .\tools\browser-tests | Out-Null
pnpm --dir .\tools\browser-tests add playwright
$env:MAPBENCH_TEST_PLAYWRIGHT = (Resolve-Path .\tools\browser-tests\node_modules\playwright).Path
$env:MAPBENCH_TEST_CHROME = (Resolve-Path .\runtime\chrome\chrome.exe).Path

foreach ($test in Get-ChildItem .\dashboard\tests\*-e2e.mjs) {
    node $test.FullName
    if ($LASTEXITCODE) { throw "Failed $($test.Name)" }
}
```

| Test | Coverage |
| --- | --- |
| [Summary](summary-e2e.mjs) | Run grouping, average values, device comparisons and filters |
| [Computers](computers-e2e.mjs) | Computer details, access levels and keyboard navigation |
| [Targets](targets-e2e.mjs) | Application versions, scenario filters and measurement links |
| [Timeline](timeline-e2e.mjs) | Frame gaps, aligned repeats and range selection |
| [CPU charts](cpu-chart-e2e.mjs) | Hosted and local resource charts, units and missing samples |

[Desktop interaction test](../../desktop/README.md#test-the-frontend) · [Start a dashboard](../../README.md#start-a-local-dashboard)
