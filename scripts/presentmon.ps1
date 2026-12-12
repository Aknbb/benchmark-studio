$script:presentMonVersion = '2.6.0'

function Get-PresentMonExecutable([string]$Root) {
    $path = Join-Path $Root 'tools\PresentMon\PresentMon.exe'
    if ([IO.File]::Exists($path)) { return $path }
}

function Initialize-PresentMonTrace {
    if (-not ('MapBench.PresentMonTrace' -as [type])) {
        Add-Type -Path (Join-Path $PSScriptRoot 'native\PresentMonTrace.cs') `
            -ReferencedAssemblies 'System.dll', 'System.Core.dll', 'Microsoft.VisualBasic.dll'
    }
}

function Quote-PresentMonArgument([string]$value) {
    if ($value -notmatch '[\s"]') { return $value }
    return '"' + ($value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}

function Start-PresentMonProcess([string]$Executable, [string]$Purpose, [string[]]$Options) {
    # A single named, bounded trace belongs to this helper process invocation.
    $name = "BenchmarkStudio-$Purpose-$PID-$([Diagnostics.Stopwatch]::GetTimestamp())"
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $Executable
    $argsList = @('--session_name', $name, '--no_console_stats', '--no_track_input', '--no_track_gpu') + $Options
    $info.Arguments = ($argsList | ForEach-Object { Quote-PresentMonArgument $_ }) -join ' '
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardError = $true
    $info.RedirectStandardOutput = $true
    $process = [Diagnostics.Process]::Start($info)
    return [pscustomobject]@{
        Name = $name; Process = $process; ErrorText = $process.StandardError.ReadToEndAsync()
        OutputText = $process.StandardOutput.ReadToEndAsync(); SessionRegistered = $false
    }
}

function Get-PresentMonExitReason($trace) {
    # Some releases emit UTF-16LE on redirected stderr without a byte-order mark.
    $diagnostic = ($trace.ErrorText.Result + $trace.OutputText.Result) -replace "`0", ''
    if ($diagnostic -match 'failed to start trace session:\s*(access denied|error code 5\b)') {
        return 'presentmon_etw_permission_denied'
    }
    if ($trace.Process.ExitCode -ne 0) { return 'presentmon_capture_failed' }
    if ($diagnostic -match 'ETW (buffers|events) were lost|overflowed present events detected') {
        return 'presentmon_events_lost'
    }
}

function Stop-PresentMonProcess($trace) {
    if (-not $trace) { return }
    try {
        if (-not $trace.Process.HasExited) {
            [MapBench.PresentMonTrace]::StopSession($trace.Name)
            if (-not $trace.Process.WaitForExit(250)) {
                $trace.Process.Kill()
                [void]$trace.Process.WaitForExit(1000)
                # Account for cancellation racing session startup.
                [MapBench.PresentMonTrace]::StopSession($trace.Name)
            }
        } elseif ($trace.SessionRegistered -and [MapBench.PresentMonTrace]::SessionState($trace.Name) -ne 0) {
            [MapBench.PresentMonTrace]::StopSession($trace.Name)
        }
    } finally { $trace.Process.Dispose() }
}
