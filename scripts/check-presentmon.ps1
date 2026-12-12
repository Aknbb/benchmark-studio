param(
    [Parameter(Mandatory = $true)]
    [string]$Root
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'presentmon.ps1')
$trace = $null
$reason = 'presentmon_missing'
try {
    $executable = Get-PresentMonExecutable $Root
    if ($executable) {
        Initialize-PresentMonTrace
        $trace = Start-PresentMonProcess $executable 'Preflight' @(
            '--process_id', [string]$PID, '--no_csv', '--timed', '1', '--terminate_after_timed'
        )
        $reason = if ($trace.Process.WaitForExit(5000)) { Get-PresentMonExitReason $trace }
            else { 'presentmon_probe_timeout' }
    }
} catch { $reason = 'presentmon_probe_failed' }
finally {
    try { Stop-PresentMonProcess $trace }
    catch { $reason = 'presentmon_probe_failed' }
}

if ($reason) {
    [Console]::Out.WriteLine($reason)
    exit 1
}
exit 0
