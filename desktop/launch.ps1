# Compatibility entry point for the portable 0.8.9 runner.
param(
    [Parameter(Mandatory)][string]$Runner,
    [Parameter(Mandatory)][string]$Root,
    $Window, $Layout, $ShowDesktop
)
$ErrorActionPreference = 'Stop'
$app = Join-Path $Root 'BenchmarkStudio.App.exe'
if (-not [IO.File]::Exists($app)) { throw 'BenchmarkStudio.App.exe is missing.' }
$process = Start-Process -FilePath $app -WorkingDirectory $Root -WindowStyle Normal -PassThru
$process.WaitForExit()
if ($process.ExitCode -ne 0) { throw 'Benchmark Studio could not start.' }
