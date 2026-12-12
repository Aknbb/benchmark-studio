param(
    [Parameter(Mandatory = $true)]
    [string]$Spec
)

$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath $Spec -Encoding UTF8 -Raw | ConvertFrom-Json
$runDir = [string]$config.dir
$cancelPath = Join-Path $runDir 'cancel'
$readyPath = Join-Path $runDir 'ready'
$goPath = Join-Path $runDir 'go'
$title = if ($config.windowTitle) { [string]$config.windowTitle } else { 'Benchmark Studio' }
$alternateTitle = [string]$config.windowTitleAlternate
$fallbackClass = [string]$config.windowClassFallback
$readyTimeout = if ($config.readyTimeoutMs) { [int]$config.readyTimeoutMs } else { 30000 }
$samplePeriod = 1000
$scope = 'windows_job_process_tree'
$encoding = New-Object System.Text.UTF8Encoding($false)
$job = $null
$gpuQuery = $null
$logicalCpu = $null
$chromeRenderer = $null
$viewportWidth = [int]$config.viewport.width
$viewportHeight = [int]$config.viewport.height
$declaredViewport = $null -ne $config.viewport
$pageUrl = $null
$javaGpuPreference = $null
$requestedGpuAdapter = $null
$runner = $null
$privateWorkingSetAvailable = $false
$presentTrace = $null
$presentGpuProcess = $null
$fpsAuditGpuProcess = $null
$fpsAuditSync = if ($config.mode -eq 'bench' -and $config.fpsMethod -eq 'custom' -and $config.targetKind -eq 'web') {
    $env:BENCHMARK_STUDIO_FPS_AUDIT_SYNC
}
$exitStatus = 0

$result = [ordered]@{
    status = 'failed'
    reason = $null
    fpsMethod = [string]$config.fpsMethod
    cpu = [ordered]@{
        source = 'QueryInformationJobObject.JobObjectBasicAccountingInformation'
        scope = $scope; reason = 'measurement_not_started'; seconds = $null
        averagePercent = $null; peakPercent = $null; logicalProcessors = $null
    }
    ram = [ordered]@{
        source = 'K32GetProcessMemoryInfo.PROCESS_MEMORY_COUNTERS_EX2.PrivateWorkingSetSize'
        scope = $scope; reason = 'measurement_not_started'; averageBytes = $null
        peakBytes = $null; averagePercent = $null; peakPercent = $null; totalPhysicalBytes = $null
    }
    display = [ordered]@{
        source = 'Win32.GetMonitorInfo+GetClientRect'; reason = 'measurement_not_started'
        initial = $null; final = $null; changed = $null
    }
    capture = [ordered]@{
        source = 'Win32.PrintWindow'; reason = 'capture_time_not_reached'; file = $null
        width = $null; height = $null; atMs = $null
    }
    gpu = [ordered]@{
        requested = [string]$config.requestGpu; method = 'windows_default'
        observed = $null; status = 'unverified'; reason = 'measurement_not_started'
        preferenceReason = if ($config.requestedAdapter) { 'requested_gpu_adapter_unverified' } else { $null }
        adapters = @(); observedEvidence = $null
    }
    frames = [ordered]@{
        source = 'PresentMon.v2.ETW'; scope = 'target_window_pid_single_swap_chain'
        reason = if ($config.fpsMethod -eq 'presentmon') { 'presentmon_measurement_incomplete' }
            else { 'fps_method_not_selected' }
        fps = $null; p95Ms = $null; count = $null
        pid = $null; swapChain = $null; version = $null
        windowMs = $null
    }
    targetLiveness = [ordered]@{
        source = if ($config.targetKind -eq 'web') { 'chrome_cdp_renderer_main_thread' } else { 'win32_window_message_pump' }
        status = 'unknown'; samples = 0; unresponsiveSamples = 0; reason = 'target_liveness_unavailable'
    }
    resourceLoad = [ordered]@{version = 1; logicalProcessors = @(); gpuAdapterLuid = $null}
    samples = @()
    environment = [ordered]@{
        computerName = [Environment]::MachineName; windowsBuild = $null; cpuName = $null
        logicalProcessors = $null; totalPhysicalBytes = $null; targetRuntimeVersion = $null
        memoryModules = @(); memoryModulesReason = 'memory_module_inventory_unavailable'
    }
    timing = [ordered]@{
        readyMs = $null; warmupMs = [int]$config.warmupMs; plannedDurationMs = [int]$config.durationMs
        warmupElapsedMs = $null; elapsedMs = $null; samplePeriodMs = $samplePeriod; startUtc = $null
    }
}
if ($config.requestedAdapter) { $result.gpu.requestedAdapterStatus = 'unverified' }
function Set-Status([string]$status, $reason) {
    $result.status = $status
    $result.reason = $reason
}

function Get-Problem {
    if ([IO.File]::Exists($cancelPath)) { return 'cancel_requested' }
    if ($runner -and $runner.HasExited) { return 'runner_exited' }
    if (-not $job.IsRunning) { return 'target_exited_early' }
    return $null
}

function Format-Dimensions($window) {
    if ($window.Reason) { return $null }
    return [ordered]@{
        monitorWidth = $window.MonitorWidth; monitorHeight = $window.MonitorHeight
        clientWidth = $window.ClientWidth; clientHeight = $window.ClientHeight
        device = $window.Device; pid = $window.Pid
    }
}

function Format-TargetLiveness($observer, [bool]$incomplete) {
    if (-not $observer -or -not $observer.LivenessAvailable) { return }
    $metric = $result.targetLiveness
    $responses = $observer.LivenessResponses
    $timeouts = $observer.LivenessTimeouts
    $checks = $observer.LivenessChecks
    if ($null -ne $checks) {
        $metric.checks = @(foreach ($span in $checks) {
            [ordered]@{startMs=$span[0]; endMs=$span[1]; outcome=if ($span[2]) { 'response' } else { 'timeout' }}
        })
        $timeouts = @($metric.checks | Where-Object outcome -eq 'timeout').Count
        $responses = $metric.checks.Count - $timeouts
    }
    $metric.samples = $responses + $timeouts
    $metric.unresponsiveSamples = $timeouts
    if ($incomplete -or $observer.LivenessInterrupted) {
        $metric.reason = 'target_liveness_observation_interrupted'
    } elseif ($timeouts -ge 2 -and $observer.LivenessSustained) {
        $metric.status = 'unresponsive'
        $metric.reason = $null
    } elseif ($responses -ge 2 -and $timeouts -eq 0) {
        $metric.status = 'responsive'
        $metric.reason = $null
    } else {
        $metric.reason = 'target_liveness_insufficient_evidence'
    }
}

function Test-FpsAuditPresenter($initialWindow) {
    if (!$fpsAuditGpuProcess -or $fpsAuditGpuProcess.HasExited) { return $false }
    $gpuProcessId = $chromeRenderer.CaptureProcessId()
    $pids = $job.ProcessIds()
    if ($gpuProcessId -ne $fpsAuditGpuProcess.Id -or $gpuProcessId -notin $pids) { return $false }
    $window = [MapBench.TargetWindow]::Find($pids, $title, $alternateTitle, $fallbackClass)
    return !$window.Reason -and $window.OwnedWindowCount -eq 1 -and
        $window.Pid -eq $initialWindow.Pid -and $window.Handle -eq $initialWindow.Handle
}

function Wait-FpsAuditCollector($window) {
    if (!$chromeRenderer -or $window.Reason -or $window.OwnedWindowCount -ne 1) {
        return 'fps_audit_presenter_unverified'
    }
    if ([IO.Path]::GetFileName($runDir) -cnotmatch '^benchmark-studio-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$') {
        return 'fps_audit_run_id_unavailable'
    }
    $runId = $Matches[1]
    $gpuProcessId = $chromeRenderer.CaptureProcessId()
    if (!$gpuProcessId -or $gpuProcessId -notin $job.ProcessIds()) { return 'fps_audit_presenter_unverified' }
    try {
        $script:fpsAuditGpuProcess = [Diagnostics.Process]::GetProcessById([int]$gpuProcessId)
        [void]$fpsAuditGpuProcess.Handle
        if ($fpsAuditGpuProcess.HasExited -or $gpuProcessId -notin $job.ProcessIds()) {
            return 'fps_audit_presenter_unverified'
        }
    } catch { return 'fps_audit_presenter_unverified' }

    try {
        if (![IO.Directory]::Exists($fpsAuditSync)) { return 'fps_audit_sync_unavailable' }
        $presenterPath = Join-Path $fpsAuditSync 'presenter.json'
        $collectorPath = Join-Path $fpsAuditSync 'collector.ready'
        if ([IO.File]::Exists($presenterPath) -or [IO.File]::Exists($collectorPath) -or
                [IO.File]::Exists($presenterPath + '.tmp')) { return 'fps_audit_sync_unavailable' }
        $metadata = [ordered]@{pid = $gpuProcessId; windowPid = $window.Pid; durationMs = $config.durationMs; runId = $runId}
        [IO.File]::WriteAllText($presenterPath + '.tmp', ($metadata | ConvertTo-Json -Compress), $encoding)
        [IO.File]::Move($presenterPath + '.tmp', $presenterPath)
    } catch { return 'fps_audit_sync_unavailable' }

    $wait = [Diagnostics.Stopwatch]::StartNew()
    do {
        $problem = Get-Problem
        if ($problem) { return $problem }
        if ($wait.ElapsedMilliseconds -ge 90000) { return 'fps_audit_collector_timeout' }
        if ([IO.File]::Exists($collectorPath)) { break }
        Start-Sleep -Milliseconds 20
    } while ($true)
    if (!(Test-FpsAuditPresenter $window)) { return 'fps_audit_presenter_identity_changed' }
}

function Start-DisplayedFrameCapture([uint32]$targetPid, [string]$csv) {
    if (-not $presentMonExecutable) { return 'presentmon_missing' }
    try {
        $seconds = [int][Math]::Ceiling([int]$config.durationMs / 1000.0) + 2
        $script:presentTrace = Start-PresentMonProcess $presentMonExecutable 'Run' @(
            '--process_id', [string]$targetPid, '--qpc_time', '--write_display_time', '--v2_metrics', '--output_file', $csv,
            '--timed', [string]$seconds, '--terminate_after_timed'
        )
        $result.frames.version = $presentMonVersion
        $startup = [Diagnostics.Stopwatch]::StartNew()
        do {
            if ($presentTrace.Process.WaitForExit(20)) {
                $reason = Get-PresentMonExitReason $presentTrace
                if ($reason) { return $reason }
                return 'presentmon_capture_ended_early'
            }
            $traceState = [MapBench.PresentMonTrace]::SessionState($presentTrace.Name)
            if ($traceState -ne 0) { $presentTrace.SessionRegistered = $true }
            if ($traceState -eq -1) { return 'presentmon_events_lost' }
            if ($traceState -eq 1) { return }
        } while ($startup.ElapsedMilliseconds -lt 1500 -and -not (Get-Problem))
        return 'presentmon_capture_start_timeout'
    } catch { return 'presentmon_capture_failed' }
}

function Get-PresentWindowProblem($window, $initialWindow, [bool]$foregroundLost) {
    if ($foregroundLost) { return 'target_window_not_foreground' }
    if ($window.Reason -or $window.Handle -ne $initialWindow.Handle -or
            $window.Pid -ne $initialWindow.Pid -or $window.OwnedWindowCount -ne 1 -or
            $window.Device -ne $initialWindow.Device -or
            $window.ClientWidth -ne $initialWindow.ClientWidth -or
            $window.ClientHeight -ne $initialWindow.ClientHeight) {
        return 'presentmon_target_window_changed'
    }
}

function Complete-DisplayedFrameCapture([uint32]$targetPid, [string]$csv, [long]$startQpc, [long]$endQpc, $captureWindow) {
    try {
        $flush = [Diagnostics.Stopwatch]::StartNew()
        while (-not $presentTrace.Process.WaitForExit(25)) {
            if ($flush.ElapsedMilliseconds -ge 5000) { return 'presentmon_capture_timeout' }
            if ([IO.File]::Exists($cancelPath) -or ($runner -and $runner.HasExited)) {
                return 'presentmon_measurement_incomplete'
            }
        }
        $reason = Get-PresentMonExitReason $presentTrace
        if ($reason) { return $reason }
        $renderer = $result.gpu.renderer
        $verifiedJava2D = $renderer.source -ceq 'java2d_wgl_surface' -and $renderer.status -ceq 'verified' -and
            $renderer.gpuProcessId -eq $targetPid -and $captureWindow.Pid -eq $targetPid -and $captureWindow.OwnedWindowCount -eq 1
        $summary = [MapBench.PresentMonTrace]::ReadWindow($csv, $targetPid, $startQpc, $endQpc, [Diagnostics.Stopwatch]::Frequency, $verifiedJava2D)
        if ($summary.Reason) { return $summary.Reason }
        if ([IO.File]::Exists($cancelPath) -or ($runner -and $runner.HasExited)) {
            return 'presentmon_measurement_incomplete'
        }
        $result.frames.windowMs = [int]$config.durationMs
        $result.frames.count = $summary.Count
        $result.frames.fps = 1000.0 * $summary.Count / $result.frames.windowMs
        $result.frames.p95Ms = $summary.P95Ms
        $result.frames.frameTimes = [ordered]@{
            sampleCount = $summary.FrameTimeSampleCount
            p50Ms = $summary.P50Ms
            p95Ms = $summary.P95Ms
            p99Ms = $summary.P99Ms
        }
        $result.frames.pid = $targetPid
        $result.frames.swapChain = $summary.SwapChain
        if ($summary.SwapChain -ceq '0x0') { $result.frames.scope = 'target_window_pid_java2d_wgl' }
        $frameMs = @($summary.FrameMs)
        $complete = $frameMs.Count -eq $summary.Count
        $result.frameTimeline = [ordered]@{version=1; source=$result.frames.source; startMs=0
            endMs=if ($complete) { $result.frames.windowMs } else { $frameMs[-1] }
            complete=$complete; frameMs=$frameMs}
    } catch { return 'presentmon_capture_failed' }
}

function Read-MemoryModules {
    try {
        $modules = @(Get-CimInstance -ClassName Win32_PhysicalMemory -Property Capacity, ConfiguredClockSpeed -OperationTimeoutSec 5 -ErrorAction Stop | ForEach-Object {
            [ordered]@{
                capacityBytes = if ($_.Capacity -gt 0) { [long]$_.Capacity } else { $null }
                configuredSpeedMHz = if ($_.ConfiguredClockSpeed -gt 0) { [long]$_.ConfiguredClockSpeed } else { $null }
            }
        })
        $result.environment.memoryModules = $modules
        $result.environment.memoryModulesReason = if ($modules.Count -eq 0) { 'memory_modules_not_reported' }
            elseif ($modules | Where-Object { $null -eq $_.capacityBytes -or $null -eq $_.configuredSpeedMHz }) {
                'memory_module_data_incomplete'
            } else { $null }
    } catch {
        $result.environment.memoryModulesReason = 'memory_module_inventory_unavailable'
    }
}

function Get-RequestedGpuAdapter {
    $requested = $config.requestedAdapter
    if (-not $requested -or $requested.luid -notmatch '^0x[0-9a-f]{8}_0x[0-9a-f]{8}$') { return }
    $matches = @($result.gpu.adapters | Where-Object {
        $_.luid -eq $requested.luid -and $_.name -eq $requested.name -and $_.pnpId -eq $requested.pnpId
    })
    if ($matches.Count -eq 1) { return $matches[0] }
}

function Set-GpuPreference([string]$executable, [string[]]$targetArgs) {
    if ($config.requestGpu -notin 'default', 'integrated', 'discrete') { throw 'invalid_gpu_preference' }
    if ($config.requestedAdapter -and -not $requestedGpuAdapter) {
        $result.gpu.method = 'unapplied'
        $result.gpu.preferenceReason = 'requested_gpu_adapter_unavailable'
        return $targetArgs
    }
    if ($config.nativeRenderer -ceq 'd3d11' -and $requestedGpuAdapter) {
        $result.gpu.method = 'native_dxgi_adapter'
        return $targetArgs
    }
    if ($bundledChrome -and $requestedGpuAdapter) {
        # Chromium forwards signed HighPart and unsigned LowPart to ANGLE D3D11.
        $high = [Convert]::ToInt32($requestedGpuAdapter.luid.Substring(2, 8), 16)
        $low = [Convert]::ToUInt32($requestedGpuAdapter.luid.Substring(13, 8), 16)
        $culture = [Globalization.CultureInfo]::InvariantCulture
        $luidSwitch = '--use-adapter-luid=' + $high.ToString($culture) + ',' + $low.ToString($culture)
        $result.gpu.method = 'chrome_use_adapter_luid'
        return @($targetArgs) + '--use-angle=d3d11' + $luidSwitch
    }
    if ($config.requestedAdapter -and $config.requestGpu -eq 'default') {
        $result.gpu.method = 'unapplied'
        return $targetArgs
    }
    if ($config.requestGpu -eq 'default') { return $targetArgs }
    if ([IO.Path]::GetFileName($executable) -ieq 'chrome.exe') {
        if ($config.requestGpu -eq 'discrete') {
            $result.gpu.method = 'chrome_force_high_performance_gpu'
            return @($targetArgs) + '--force-high-performance-gpu'
        }
        $result.gpu.method = 'chrome_force_low_power_gpu_workaround'
        return @($targetArgs) + '--force_low_power_gpu'
    }
    $preferenceKey = 'HKCU:\Software\Microsoft\DirectX\UserGpuPreferences'
    $entry = Get-ItemProperty -LiteralPath $preferenceKey -Name $executable -ErrorAction SilentlyContinue
    $wanted = if ($config.requestGpu -eq 'integrated') { '1' } else { '2' }
    if ($entry -and [string]$entry.$executable -match "(^|;)GpuPreference=$wanted(;|$)") {
        $result.gpu.method = 'windows_graphics_settings'
    } else {
        $result.gpu.method = 'unapplied'
        $result.gpu.preferenceReason = 'target_has_no_matching_windows_graphics_preference'
    }
    return $targetArgs
}

function Test-ScopedJavaGpuPreference {
    $supportedTarget = $config.targetKind -eq 'java' -and
        (($config.mode -eq 'bench' -and $config.javaRenderer) -or
        ($config.mode -in 'bench', 'open' -and $config.scopedJavaGpuPreference))
    if (-not $supportedTarget -or $config.requestGpu -notin 'integrated', 'discrete' -or
            ($config.requestedAdapter -and -not $requestedGpuAdapter)) { return $false }

    $portableJava = Join-Path ([string]$config.cwd) 'runtime\bin\javaw.exe'
    return [IO.Path]::GetFullPath([string]$config.exe) -ieq [IO.Path]::GetFullPath($portableJava)
}

function Format-GpuObservation($observations, [bool]$counterWorked) {
    if (-not $counterWorked) { return }
    $observations = @($observations | Where-Object { $_.utilizationPercent -gt 0 })
    if ($observations.Count -eq 0) {
        $result.gpu.reason = 'target_3d_gpu_engine_not_observed'
        return
    }
    $evidence = @(
        $observations | Group-Object -Property luid | ForEach-Object {
            [ordered]@{
                luid = $_.Name
                sampleCount = @($_.Group.atMs | Sort-Object -Unique).Count
                processIds = @($_.Group.pid | Sort-Object -Unique)
                peakUtilizationPercent = ($_.Group.utilizationPercent | Measure-Object -Maximum).Maximum
            }
        }
    )
    $result.gpu.observedEvidence = [ordered]@{
        source = 'PDH.GPU Engine.engtype_3D+DXGI.AdapterLuid'
        scope = $scope
        adapters = $evidence
    }
    if ($evidence.Count -ne 1) {
        $result.gpu.reason = 'multiple_3d_gpu_adapters_observed'
        return
    }
    $adapter = $result.gpu.adapters | Where-Object { $_.luid -eq $evidence[0].luid } | Select-Object -First 1
    if (-not $adapter) {
        $result.gpu.reason = 'observed_3d_gpu_adapter_not_in_physical_inventory'
        return
    }
    $result.gpu.observed = $adapter.name
    if ($config.requestedAdapter -or $config.requestGpu -eq 'default') {
        $result.gpu.status = 'observed'
        $result.gpu.reason = $null
    } elseif ($null -eq $adapter.integrated) {
        $result.gpu.reason = 'observed_gpu_type_unavailable'
    } elseif (($config.requestGpu -eq 'integrated') -ne $adapter.integrated) {
        $result.gpu.status = 'mismatch'
        $result.gpu.reason = 'observed_gpu_type_does_not_match_request'
    } else {
        $result.gpu.status = 'verified'
        $result.gpu.reason = $null
    }
}

function Find-ChromeRendererAdapter($renderer, $observations) {
    # Use only adapters with 3D activity from the same browser GPU process.
    $luids = @($observations | Where-Object { $_.pid -eq $renderer.GpuProcessId } |
        Select-Object -ExpandProperty luid -Unique)
    $pciIdentity = 'PCI\VEN_{0:X4}&DEV_{1:X4}&' -f $renderer.VendorId, $renderer.DeviceId
    $adapters = @($result.gpu.adapters | Where-Object {
        $_.luid -in $luids -and $_.name.Trim() -ieq $renderer.Name.Trim() -and
            $_.pnpId.StartsWith($pciIdentity, [StringComparison]::OrdinalIgnoreCase) -and
            ($renderer.SubsystemId -eq 0 -or $_.pnpId -match ('&SUBSYS_{0:X8}&' -f $renderer.SubsystemId))
    })
    if ($adapters.Count -eq 1) { return $adapters[0] }
}

function Format-ChromeRenderer($observations, [bool]$incomplete) {
    if (-not $chromeRenderer) { return }
    $metric = $result.gpu.renderer
    if ($incomplete) { return }
    $renderer = $chromeRenderer.Verified
    if (-not $renderer) {
        $metric.reason = $chromeRenderer.Reason
        return
    }
    $adapter = Find-ChromeRendererAdapter $renderer $observations
    if (-not $adapter) {
        $metric.reason = 'chrome_renderer_pdh_unmatched'
        return
    }
    $metric.status = 'verified'
    $metric.adapterLuid = $adapter.luid
    $metric.vendorId = $renderer.VendorId
    $metric.deviceId = $renderer.DeviceId
    $metric.gpuProcessId = $renderer.GpuProcessId
    $metric.atMs = $renderer.AtMs
    $metric.reason = $null
}

function Read-RendererReport([string]$FileName, [string]$token) {
    $path = Join-Path $runDir $FileName
    try {
        $file = Get-Item -LiteralPath $path -ErrorAction Stop
        if ($file.Length -gt 8192 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
        $report = Get-Content -LiteralPath $path -Encoding UTF8 -Raw | ConvertFrom-Json -ErrorAction Stop
    } catch { return }
    if (($report.schemaVersion -isnot [int] -and $report.schemaVersion -isnot [long]) -or
            $report.token -isnot [string] -or $report.token -cne $token -or
            ($report.pid -isnot [int] -and $report.pid -isnot [long]) -or
            $report.pid -ne $job.RootProcessId) { return }
    return $report
}

function Get-OpenGlIdentity($snapshot, [string]$pipeline) {
    if ($snapshot.pipeline -isnot [string] -or $snapshot.pipeline -cne $pipeline -or
            $snapshot.renderer -isnot [string] -or $snapshot.renderer.Length -gt 200 -or
            [string]::IsNullOrWhiteSpace($snapshot.renderer)) { return }
    $name = $snapshot.renderer.Trim()
    $vendorId = $null
    if ($pipeline -ceq 'wgl') {
        # OpenJDK combines the vendor, model and GL version in its device description.
        $name = $name -replace '^\s*(?:NVIDIA Corporation|Intel Corporation|Intel|ATI Technologies Inc\.|Advanced Micro Devices, Inc\.)\s+', ''
        $name = $name -replace '\s+\([0-9][^()]*\)$', '' -replace '/PCIe/SSE2$', ''
    } else {
        foreach ($value in @($snapshot.vendor, $snapshot.version)) {
            if ($value -isnot [string] -or $value.Length -gt 200 -or [string]::IsNullOrWhiteSpace($value)) { return }
        }
        $vendorId = switch -Regex ($snapshot.vendor.Trim()) {
            '^NVIDIA Corporation$' { 0x10DE }
            '^Intel( Corporation)?$' { 0x8086 }
            '^(AMD|ATI Technologies Inc\.|Advanced Micro Devices, Inc\.)$' { 0x1002 }
        }
        if ($null -eq $vendorId) { return }
        if ($vendorId -eq 0x10DE) { $name = $name -replace '/PCIe/SSE2$', '' }
    }
    return [pscustomobject]@{Name=$name; VendorId=$vendorId}
}

function Find-OpenGlRendererAdapter($identity, $observations, [long]$rendererPid) {
    $luids = @($observations | Where-Object { $_.pid -eq $rendererPid -and $_.utilizationPercent -gt 0 } |
        Select-Object -ExpandProperty luid -Unique)
    $adapters = @($result.gpu.adapters | Where-Object { $_.luid -in $luids -and $_.name.Trim() -ieq $identity.Name })
    if ($adapters.Count -ne 1 -or $adapters[0].pnpId -notmatch '^PCI\\VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})&') { return }
    $vendorId = [Convert]::ToInt32($Matches[1], 16)
    if ($null -ne $identity.VendorId -and $vendorId -ne $identity.VendorId) { return }
    return [pscustomobject]@{
        name=$adapters[0].name; luid=$adapters[0].luid; integrated=$adapters[0].integrated
        vendorId=$vendorId; deviceId=[Convert]::ToInt32($Matches[2], 16)
    }
}

function Format-JavaRenderer($observations, [bool]$incomplete) {
    if (-not $config.javaRenderer -or $incomplete) { return }
    $joglOpenGl = $config.javaRendererKind -ceq 'jogl_opengl'
    $nativeOpenGl = $joglOpenGl -or $config.javaRendererKind -ceq 'sdl_opengl'
    $metric = $result.gpu.renderer
    $metric.reason = 'java_renderer_probe_unavailable'
    $report = Read-RendererReport 'java-renderer.json' $config.javaRendererToken
    if (-not $report) { return }

    # Bind both snapshots to this run and to the JVM that owns the measured window.
    $duration = [int]$config.durationMs
    $pidNumber = $report.pid
    $version = $report.schemaVersion
    $contextPair = $nativeOpenGl -and $version -eq 2
    if ((-not $contextPair -and ($joglOpenGl -or $version -ne 1)) -or
            $pidNumber -ne $result.display.initial.pid -or
            $pidNumber -ne $result.display.final.pid) { return }

    $metric.reason = 'java_renderer_measurement_incomplete'
    $early = $report.early
    $late = $report.late
    if (-not $early -or -not $late -or
            ($early.atMs -isnot [int] -and $early.atMs -isnot [long]) -or
            ($late.atMs -isnot [int] -and $late.atMs -isnot [long]) -or
            $late.atMs -lt 0 -or $late.atMs -ge $duration) { return }
    if ($contextPair) {
        $measurementPhase = if ($joglOpenGl) { @('measurement_render') } else { @('measurement_render','completed_swap') }
        if ($early.phase -isnot [string] -or $early.phase -cne 'scene_ready' -or $early.atMs -ge 0 -or
                $late.phase -isnot [string] -or $late.phase -cnotin $measurementPhase) { return }
        if ($report.sameContext -isnot [bool] -or -not $report.sameContext) {
            $metric.reason = 'java_renderer_unstable'
            return
        }
    } elseif ($early.atMs -lt 0 -or $early.atMs -ge $duration / 2 -or $late.atMs -lt $duration / 2) { return }

    if ($early.pipeline -cne $late.pipeline -or $early.renderer -cne $late.renderer -or
            ($nativeOpenGl -and ($early.vendor -cne $late.vendor -or $early.version -cne $late.version))) {
        $metric.reason = 'java_renderer_unstable'
        return
    }
    $metric.reason = 'java_renderer_unsupported'
    $pipeline = if ($nativeOpenGl) { $config.javaRendererKind } else { 'wgl' }
    $identity = Get-OpenGlIdentity $late $pipeline
    if (-not $identity -or ($nativeOpenGl -and -not (Get-OpenGlIdentity $early $pipeline))) { return }
    $metric.reason = 'java_renderer_pdh_unmatched'
    $adapter = Find-OpenGlRendererAdapter $identity $observations $pidNumber
    if (-not $adapter) { return }
    $metric.status = 'verified'
    $metric.adapterLuid = $adapter.luid
    $metric.vendorId = $adapter.vendorId
    $metric.deviceId = $adapter.deviceId
    $metric.gpuProcessId = [long]$pidNumber
    $metric.atMs = [long]$late.atMs
    $metric.reason = $null
    if ($nativeOpenGl) {
        $metric.glVendor = $late.vendor
        $metric.glRenderer = $late.renderer
        $metric.glVersion = $late.version
        if ($contextPair) {
            $metric.contextSamples = [ordered]@{readyAtMs=[long]$early.atMs; measurementPhase=$late.phase}
        }
    }
}

function Get-NativeRendererReport([switch]$Ready) {
    $fileName = if ($Ready) { 'native-renderer.json.ready' } else { 'native-renderer.json' }
    $report = Read-RendererReport $fileName $config.nativeRendererToken
    if (-not $report -or $report.schemaVersion -ne 1 -or $report.adapterLuid -isnot [string] -or
            $report.adapterLuid -notmatch '^0x[0-9a-f]{8}_0x[0-9a-f]{8}$') { return }
    foreach ($id in @($report.vendorId, $report.deviceId)) {
        if (($id -isnot [int] -and $id -isnot [long]) -or $id -lt 1 -or $id -gt 65535) { return }
    }
    return $report
}

function Find-NativeRendererAdapter($report, $observations) {
    $active = $observations | Where-Object {
        $_.pid -eq $report.pid -and $_.luid -eq $report.adapterLuid -and $_.utilizationPercent -gt 0
    } | Select-Object -First 1
    if (-not $active) { return }
    $pciIdentity = 'PCI\VEN_{0:X4}&DEV_{1:X4}' -f $report.vendorId, $report.deviceId
    $adapters = @($result.gpu.adapters | Where-Object {
        $_.luid -eq $report.adapterLuid -and (($_.pnpId -split '&', 3 | Select-Object -First 2) -join '&') -eq $pciIdentity
    })
    if ($adapters.Count -eq 1) { return $adapters[0] }
}

function Format-NativeRenderer($observations, [bool]$incomplete) {
    if ($config.nativeRenderer -cne 'd3d11' -or $incomplete) { return }
    $metric = $result.gpu.renderer
    $ready = Get-NativeRendererReport -Ready
    $measured = Get-NativeRendererReport
    if (-not $ready -or -not $measured -or
            ($measured.atMs -isnot [int] -and $measured.atMs -isnot [long]) -or
            $measured.atMs -lt 0 -or $measured.atMs -ge $config.durationMs -or
            $measured.pid -ne $result.display.initial.pid -or $measured.pid -ne $result.display.final.pid) { return }
    if ($ready.adapterLuid -ne $measured.adapterLuid -or $ready.vendorId -ne $measured.vendorId -or
            $ready.deviceId -ne $measured.deviceId) {
        $metric.reason = 'native_renderer_unstable'
        return
    }
    $adapter = Find-NativeRendererAdapter $measured $observations
    if (-not $adapter) {
        $metric.reason = 'native_renderer_pdh_unmatched'
        return
    }
    $metric.status = 'verified'
    $metric.reason = $null
    $metric.adapterLuid = $adapter.luid
    $metric.vendorId = $measured.vendorId
    $metric.deviceId = $measured.deviceId
    $metric.gpuProcessId = $measured.pid
    $metric.atMs = $measured.atMs
}

function Get-ObservedGpuAdapter {
    $gpu = $result.gpu
    $luid = $null
    if ($gpu.renderer) {
        # A target-specific renderer can distinguish rendering from presentation or copy work.
        # If it cannot be verified, the process tree cannot substitute for that renderer.
        if ($gpu.renderer.status -eq 'verified') { $luid = $gpu.renderer.adapterLuid }
    } else {
        $engineAdapters = @($gpu.observedEvidence.adapters | Where-Object { $_.luid })
        if ($engineAdapters.Count -eq 1 -and $gpu.observed) { $luid = $engineAdapters[0].luid }
    }
    if ($luid) {
        $adapters = @($gpu.adapters | Where-Object { $_.luid -eq $luid })
        if ($adapters.Count -eq 1) { return $adapters[0] }
    }
}

function Get-GpuProblem($adapter) {
    if ($config.requestedAdapter -and -not $requestedGpuAdapter) { return 'requested_gpu_adapter_unavailable' }
    if (-not $adapter) { return 'target_render_adapter_unobserved' }
    if ($config.requestedAdapter) {
        if ($adapter.luid -ne $requestedGpuAdapter.luid) { return 'requested_gpu_adapter_mismatch' }
    } elseif ($config.requestGpu -ne 'default') {
        if ($null -eq $adapter.integrated) { return 'observed_gpu_type_unavailable' }
        if (($config.requestGpu -eq 'integrated') -ne $adapter.integrated) {
            return 'observed_gpu_type_does_not_match_request'
        }
    }
}

function Find-PreflightGpuAdapter {
    if (-not $gpuQuery) { return }
    $openGl = $null
    $nativeReport = $null
    if ($result.gpu.renderer -and -not $chromeRenderer) {
        if ($config.nativeRenderer -ceq 'd3d11') {
            $nativeReport = Get-NativeRendererReport -Ready
            if (-not $nativeReport) { return }
            $rendererPid = $nativeReport.pid
        } else {
            # Older integrations only send their renderer report during measurement.
            if ($config.javaRendererKind -cnotin 'jogl_opengl','sdl_opengl') { return }
            $report = Read-RendererReport 'java-renderer-ready.json' $config.javaRendererToken
            if (-not $report -or $report.schemaVersion -ne 2 -or $report.early.phase -isnot [string] -or
                    $report.early.phase -cne 'scene_ready') { return }
            $openGl = Get-OpenGlIdentity $report.early $config.javaRendererKind
            if (-not $openGl) { return }
            $rendererPid = $report.pid
        }
        $candidate = [MapBench.TargetWindow]::Find($job.ProcessIds(), $title, $alternateTitle, $fallbackClass)
        if ($candidate.Pid -ne $rendererPid) { return }
    }
    try {
        [uint32[]]$before = $job.ProcessIds()
        $gpuQuery.Prime()
        $renderer = if ($chromeRenderer) { $chromeRenderer.CheckHardware() }
        Start-Sleep -Milliseconds 300
        [uint32[]]$stable = @($job.ProcessIds() | Where-Object { $_ -in $before })
        $engines = @($gpuQuery.Sample($stable) | Where-Object { $_.UtilizationPercent -gt 0 })
        if ($chromeRenderer) {
            if ($renderer) { return Find-ChromeRendererAdapter $renderer $engines }
            return
        }
        if ($nativeReport) { return Find-NativeRendererAdapter $nativeReport $engines }
        if ($openGl) { return Find-OpenGlRendererAdapter $openGl $engines $report.pid }
        $luids = @($engines | Select-Object -ExpandProperty Luid -Unique)
        if ($luids.Count -eq 1) {
            $adapters = @($result.gpu.adapters | Where-Object { $_.luid -eq $luids[0] })
            if ($adapters.Count -eq 1) { return $adapters[0] }
        }
    } catch { }
}

function Wait-TargetForeground {
    $waited = [Diagnostics.Stopwatch]::StartNew()
    do {
        $problem = Get-Problem
        if ($problem) { return $problem }
        $candidate = [MapBench.TargetWindow]::Find($job.ProcessIds(), $title, $alternateTitle, $fallbackClass)
        if ($candidate.IsForeground()) { return }
        if (-not [IO.File]::Exists((Join-Path $runDir 'foreground-wait'))) {
            [IO.File]::WriteAllBytes((Join-Path $runDir 'foreground-wait'), [byte[]]@())
            $candidate.RequestForeground()
        }
        Start-Sleep -Milliseconds 50
    } while ($waited.ElapsedMilliseconds -lt 8000)
    return 'target_window_not_foreground'
}

function Stop-Preflight([string]$problem) {
    $status = if ($problem -in 'cancel_requested','runner_exited') { 'cancelled' } else { 'failed' }
    if ($problem -eq 'target_window_not_foreground') { $result.display.reason = $problem }
    Set-Status $status $problem
}

function Set-ExactGpuOutcome($problem) {
    if (-not $config.requestedAdapter) { return }
    $gpu = $result.gpu
    switch ($problem) {
        'requested_gpu_adapter_mismatch' {
            $gpu.requestedAdapterStatus = 'mismatch'
            $gpu.preferenceReason = $problem
        }
        'requested_gpu_adapter_unavailable' { $gpu.preferenceReason = $problem }
        'target_render_adapter_unobserved' {
            $gpu.preferenceReason = if ($gpu.renderer) { 'requested_gpu_renderer_unverified' }
                else { 'requested_gpu_adapter_unverified' }
        }
        default {
            $gpu.requestedAdapterStatus = 'verified'
            $gpu.preferenceReason = $null
        }
    }
}

function Get-Sample([long]$startQpc, [long]$lastQpc, [long]$lastCpu, [long]$nowQpc, [long]$nowCpu, [uint32[]]$pids) {
    $frequency = [double][Diagnostics.Stopwatch]::Frequency
    $interval = ($nowQpc - $lastQpc) / $frequency
    $cpuSeconds = ($nowCpu - $lastCpu) / 10000000.0
    $cpuPercent = $null
    if ($result.cpu.logicalProcessors -gt 0 -and $interval -gt 0) {
        $cpuPercent = $cpuSeconds * 100.0 / $interval / $result.cpu.logicalProcessors
    }
    $ramBytes = $null
    $ramReason = 'private_working_set_counter_windows_build_unsupported'
    if ($privateWorkingSetAvailable) {
        try {
            $ramBytes = $job.PrivateWorkingSet($pids)
            $ramReason = $null
        } catch {
            $ramReason = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message }
        }
    }
    $ramPercent = $null
    if ($null -ne $ramBytes -and $result.ram.totalPhysicalBytes -gt 0) {
        $ramPercent = $ramBytes * 100.0 / $result.ram.totalPhysicalBytes
    }
    return [ordered]@{
        atMs = ($nowQpc - $startQpc) * 1000.0 / $frequency; intervalMs = $interval * 1000.0
        cpuSeconds = $cpuSeconds; cpuPercent = $cpuPercent
        ramBytes = $ramBytes; ramPercent = $ramPercent; ramReason = $ramReason
        processIds = @($pids)
    }
}

function Receive-FramebufferCapture($baseline) {
    $path = $framebufferPath + '.png'
    $errorPath = $framebufferPath + '.error'
    $wait = [Diagnostics.Stopwatch]::StartNew()
    while (-not [IO.File]::Exists($path)) {
        if ([IO.File]::Exists($errorPath)) {
            if ([IO.FileInfo]::new($errorPath).Length -le 128) {
                $code = [IO.File]::ReadAllText($errorPath, [Text.Encoding]::ASCII).Trim()
                if ($code -cin 'target_framebuffer_capture_timeout', 'target_framebuffer_capture_failed') {
                    $result.capture.reason = $code
                }
            }
            return
        }
        if ((Get-Problem) -or $wait.ElapsedMilliseconds -ge 2000) {
            $result.capture.reason = 'target_framebuffer_capture_timeout'
            return
        }
        Start-Sleep -Milliseconds 20
    }

    try {
        $stream = [IO.File]::OpenRead($path)
        try {
            if ($stream.Length -lt 45 -or $stream.Length -gt 64MB) {
                $result.capture.reason = 'target_framebuffer_capture_invalid_png'
                return
            }
            $header = New-Object byte[] 24
            if ($stream.Read($header, 0, $header.Length) -ne $header.Length -or
                [BitConverter]::ToString($header, 0, 16) -cne '89-50-4E-47-0D-0A-1A-0A-00-00-00-0D-49-48-44-52') {
                $result.capture.reason = 'target_framebuffer_capture_invalid_png'
                return
            }
            [Array]::Reverse($header, 16, 4)
            [Array]::Reverse($header, 20, 4)
            $width = [BitConverter]::ToUInt32($header, 16)
            $height = [BitConverter]::ToUInt32($header, 20)
            if ($width -ne $baseline.clientWidth -or $height -ne $baseline.clientHeight) {
                $result.capture.reason = 'target_framebuffer_capture_size_mismatch'
                return
            }
            $end = New-Object byte[] 12
            $stream.Position = $stream.Length - $end.Length
            if ($stream.Read($end, 0, $end.Length) -ne $end.Length -or
                [BitConverter]::ToString($end) -cne '00-00-00-00-49-45-4E-44-AE-42-60-82') {
                $result.capture.reason = 'target_framebuffer_capture_invalid_png'
                return
            }
            $stream.Position = 0
            if (-not [MapBench.TargetWindow+Capture]::PngHasVariation($stream)) {
                $result.capture.reason = 'target_framebuffer_capture_blank'
                return
            }
        } finally { $stream.Dispose() }
        [IO.File]::Move($path, (Join-Path $runDir 'capture.png'))
        $result.capture.width = $width
        $result.capture.height = $height
        $result.capture.file = 'capture.png'
        $result.capture.reason = $null
    } catch {
        $result.capture.reason = 'target_framebuffer_capture_invalid_png'
    }
}

function Initialize-BrowserViewport($Clock) {
    if (-not $chromeRenderer -or -not $pageUrl) { return 'target_viewport_placement_failed' }
    $positionDeadline = $readyTimeout
    $found = $false
    $stable = 0
    while ($Clock.ElapsedMilliseconds -lt $positionDeadline) {
        $problem = Get-Problem
        if ($problem) { return $problem }
        $window = [MapBench.TargetWindow]::Find($job.ProcessIds(), $title, $alternateTitle, $fallbackClass)
        if (-not $window.Reason -and $window.OwnedWindowCount -eq 1) {
            if (-not $found) {
                $found = $true
                $positionDeadline = [Math]::Min($positionDeadline, $Clock.ElapsedMilliseconds + 15000)
            }
            $placement = $window.PlaceBrowserViewport($viewportWidth, $viewportHeight)
            if ($placement -eq 'target_viewport_exceeds_monitor') { return $placement }
            if (-not $placement -and $window.MatchesBrowserViewport($viewportWidth, $viewportHeight)) {
                $page = $chromeRenderer.CheckViewport($pageUrl)
                if ($page -and $page.BrowserWidth -eq $viewportWidth -and $page.BrowserHeight -eq $viewportHeight) {
                    $stable++
                    if ($stable -ge 2) {
                        [IO.File]::WriteAllBytes((Join-Path $runDir 'viewport-ready'), [byte[]]@())
                        return
                    }
                } else { $stable = 0 }
            } else { $stable = 0 }
        } else { $stable = 0 }
        Start-Sleep -Milliseconds 75
    }
    return 'target_viewport_placement_failed'
}

function Get-BrowserViewportProblem($Window) {
    if (-not $Window.MatchesBrowserViewport($viewportWidth, $viewportHeight)) { return 'target_viewport_mismatch' }
    $page = $chromeRenderer.CheckViewport($pageUrl)
    if (!$page -or !$page.CanvasAvailable) { return 'target_viewport_not_reported' }
    if (-not $page.MatchesCanvas($viewportWidth, $viewportHeight)) { return 'target_viewport_mismatch' }
}

# The runner creates frame-report-ready only after validating the final counter.
# An optional screenshot cannot invalidate that count. Keep capture.reason intact.
function Set-MeasurementOutcome([bool]$CustomReportReceived) {
    if ($problem -in 'cancel_requested', 'runner_exited') {
        Set-Status 'cancelled' $problem
    } elseif ([IO.File]::Exists($cancelPath)) {
        Set-Status 'cancelled' 'cancel_requested'
    } elseif ($runner -and $runner.HasExited) {
        Set-Status 'cancelled' 'runner_exited'
    } elseif ($problem) {
        Set-Status 'partial' $problem
    } elseif ($foregroundLost) {
        Set-Status 'partial' 'target_window_not_foreground'
    } elseif ($auditIdentityChanged) {
        Set-Status 'partial' 'fps_audit_presenter_identity_changed'
    } elseif ($viewportProblem) {
        Set-Status 'partial' $viewportProblem
    } elseif ($gpuProblem) {
        Set-Status 'partial' $gpuProblem
    } elseif ($result.cpu.reason -or $result.ram.reason -or $result.display.reason -or
            $presentReason -or ($result.capture.reason -and -not $CustomReportReceived)) {
        Set-Status 'partial' 'one_or_more_measurements_unavailable'
    } else {
        Set-Status 'complete' $null
    }
}

function Invoke-Measurement {
    if ([IO.File]::Exists($cancelPath) -or ($runner -and $runner.HasExited)) {
        $reason = if ([IO.File]::Exists($cancelPath)) { 'cancel_requested' } else { 'runner_exited' }
        Set-Status 'cancelled' $reason
        return
    }
    if ($config.mode -eq 'bench' -and $config.requestedAdapter -and -not $requestedGpuAdapter) {
        $result.gpu.preferenceReason = 'requested_gpu_adapter_unavailable'
        Stop-Preflight $result.gpu.preferenceReason
        return
    }
    $launchClock = [Diagnostics.Stopwatch]::StartNew()
    if ($chromeRenderer) {
        try {
            [string[]]$chromeArgs = $targetArgs + '--remote-debugging-pipe' + $chromeRenderer.PipeSwitch
            $script:job = [MapBench.TargetJob]::LaunchWithHandles([string]$config.exe, $chromeArgs,
                [string]$config.cwd, $chromeRenderer.ChildHandles)
        } catch {
            $chromeRenderer.Dispose()
            $script:chromeRenderer = $null
            $result.gpu.renderer.reason = 'chrome_renderer_probe_unavailable'
        }
        if ($job) { $chromeRenderer.ChildStarted() }
    }
    if (-not $job) { $script:job = [MapBench.TargetJob]::Launch([string]$config.exe, $targetArgs, [string]$config.cwd) }
    if ($declaredViewport) {
        $problem = Initialize-BrowserViewport $launchClock
        if ($problem) {
            if ($config.mode -eq 'open' -and $problem -notin 'cancel_requested','runner_exited') { throw $problem }
            $status = if ($problem -in 'cancel_requested','runner_exited') { 'cancelled' } else { 'failed' }
            $result.display.reason = $problem
            Set-Status $status $problem
            return
        }
    }
    if ($config.mode -eq 'open') {
        $sawWindow = $false
        $closedAt = $null
        $viewportPending = $declaredViewport
        while ($true) {
            $problem = Get-Problem
            if ($problem) {
                if (-not $sawWindow -and $problem -eq 'target_exited_early') {
                    throw 'target_exited_before_preview_window'
                }
                break
            }
            $window = [MapBench.TargetWindow]::Find($job.ProcessIds(), $title, $alternateTitle, $fallbackClass)
            if ($window.Handle -ne [IntPtr]::Zero) {
                $sawWindow = $true
                $closedAt = $null
                if ($viewportPending) {
                    $problem = Get-BrowserViewportProblem $window
                    if (-not $problem) { $viewportPending = $false }
                    elseif ($launchClock.ElapsedMilliseconds -ge $readyTimeout) { throw $problem }
                }
            } elseif ($sawWindow -and $window.OwnedWindowCount -eq 0) {
                if ($null -eq $closedAt) { $closedAt = $launchClock.ElapsedMilliseconds }
                if ($launchClock.ElapsedMilliseconds - $closedAt -gt 1500) { break }
            } elseif ($viewportPending -and $launchClock.ElapsedMilliseconds -ge $readyTimeout) {
                throw 'target_viewport_not_reported'
            } elseif (-not $sawWindow -and $launchClock.ElapsedMilliseconds -ge $readyTimeout) {
                throw 'target_preview_window_timeout'
            }
            Start-Sleep -Milliseconds 100
        }
        return
    }

    while (-not [IO.File]::Exists($readyPath)) {
        $problem = Get-Problem
        if ($problem) {
            $status = if ($problem -in 'cancel_requested', 'runner_exited') { 'cancelled' } else { 'failed' }
            Set-Status $status $problem
            return
        }
        if ($config.readiness -eq 'window' -and -not $declaredViewport) {
            $candidate = [MapBench.TargetWindow]::Find($job.ProcessIds(), $title, $alternateTitle, $fallbackClass)
            if ($candidate.Handle -ne [IntPtr]::Zero -and -not $candidate.Reason) {
                [IO.File]::WriteAllBytes($readyPath, [byte[]]@())
                break
            }
        }
        if ($launchClock.ElapsedMilliseconds -ge $readyTimeout) {
            $reason = if ($declaredViewport) { 'target_viewport_not_reported' } else { 'target_ready_timeout' }
            Set-Status 'failed' $reason
            return
        }
        Start-Sleep -Milliseconds 20
    }
    $readyWindow = [MapBench.TargetWindow]::Find($job.ProcessIds(), $title, $alternateTitle, $fallbackClass)
    if ($declaredViewport) {
        $problem = Get-BrowserViewportProblem $readyWindow
        if ($problem) {
            $result.display.reason = $problem
            Set-Status 'failed' $problem
            return
        }
        [IO.File]::WriteAllBytes((Join-Path $runDir 'viewport-verified'), [byte[]]@())
    }
    $result.timing.readyMs = $launchClock.Elapsed.TotalMilliseconds
    $warmupStartedMs = $result.timing.readyMs
    if ($fpsAuditSync) {
        $problem = Wait-FpsAuditCollector $readyWindow
        if ($problem) {
            $status = if ($problem -in 'cancel_requested', 'runner_exited') { 'cancelled' } else { 'failed' }
            Set-Status $status $problem
            return
        }
        $warmupStartedMs = $launchClock.Elapsed.TotalMilliseconds
    }
    $readyWindow.RequestForeground()
    $warmupEnd = $warmupStartedMs + $config.warmupMs
    do {
        $problem = Get-Problem
        if ($problem) {
            $status = if ($problem -in 'cancel_requested', 'runner_exited') { 'cancelled' } else { 'failed' }
            Set-Status $status $problem
            return
        }
        if ($launchClock.Elapsed.TotalMilliseconds -lt $warmupEnd) {
            Start-Sleep -Milliseconds 20
        }
    } while ($launchClock.Elapsed.TotalMilliseconds -lt $warmupEnd)

    $problem = Wait-TargetForeground
    if ($problem) { Stop-Preflight $problem; return }
    [IO.File]::WriteAllBytes((Join-Path $runDir 'gpu-check'), [byte[]]@())
    $preflightAdapter = Find-PreflightGpuAdapter
    if ($preflightAdapter) {
        $gpuProblem = Get-GpuProblem $preflightAdapter
        $result.gpu.preflightAdapterName = $preflightAdapter.name
        if (-not $gpuProblem) {
            $verifiedPath = Join-Path $runDir 'gpu-verified'
            [IO.File]::WriteAllText($verifiedPath + '.tmp', $preflightAdapter.name, $encoding)
            [IO.File]::Move($verifiedPath + '.tmp', $verifiedPath)
        } elseif ($result.gpu.renderer) {
            # A renderer identity correlated with its own live 3D engine can reject a wrong adapter.
            Set-ExactGpuOutcome $gpuProblem
            Stop-Preflight $gpuProblem
            return
        }
    }

    $problem = Wait-TargetForeground
    if ($problem) { Stop-Preflight $problem; return }
    $pids = $job.ProcessIds()
    $window = [MapBench.TargetWindow]::Find($pids, $title, $alternateTitle, $fallbackClass)
    if ($declaredViewport) {
        $viewportProblem = Get-BrowserViewportProblem $window
        if ($viewportProblem) {
            $result.display.reason = if ($viewportProblem -eq 'target_viewport_mismatch') { 'target_viewport_changed' }
                else { $viewportProblem }
            Set-Status 'failed' $result.display.reason
            return
        }
    }
    $baseline = Format-Dimensions $window
    $result.display.initial = $baseline
    $result.display.final = $baseline
    $result.display.reason = $window.Reason
    $result.display.changed = if ($baseline) { $false } else { $null }
    $result.environment.displayRefreshHz = if ($baseline) { [MapBench.TargetWindow]::RefreshHz($window.Device) }
    $result.environment.powerSource = [MapBench.TargetWindow]::PowerSource()
    $initialWindow = $window
    $presentPid = [uint32]0
    $presentCsv = Join-Path $runDir 'presentmon.csv'
    $presentReason = $null
    if ($config.fpsMethod -eq 'presentmon') {
        if (-not $baseline -or $window.OwnedWindowCount -ne 1) {
            $presentReason = 'presentmon_target_window_unavailable'
        } else {
            $presentPid = if ($bundledChrome) {
                if ($chromeRenderer) { $chromeRenderer.CaptureProcessId() } else { [uint32]0 }
            } else { $window.Pid }
            if ($presentPid -eq 0 -or $presentPid -notin $job.ProcessIds()) {
                $presentReason = 'presentmon_presenting_process_unverified'
            } elseif ($presentMonSetupReason) {
                $presentReason = $presentMonSetupReason
            } else {
                if ($bundledChrome) {
                    try {
                        $script:presentGpuProcess = [Diagnostics.Process]::GetProcessById([int]$presentPid)
                        [void]$presentGpuProcess.Handle
                        if ($presentGpuProcess.HasExited -or $presentPid -notin $job.ProcessIds()) {
                            $presentReason = 'presentmon_presenting_process_unverified'
                        }
                    } catch { $presentReason = 'presentmon_presenting_process_unverified' }
                }
                if (!$presentReason) { $presentReason = Start-DisplayedFrameCapture $presentPid $presentCsv }
                if ($presentReason) {
                    try { Stop-PresentMonProcess $presentTrace }
                    catch { [Console]::Error.WriteLine($_.Exception.Message) }
                    $script:presentTrace = $null
                }
            }
        }
    }
    $problem = Get-Problem
    if ($problem) {
        $status = if ($problem -in 'cancel_requested', 'runner_exited') { 'cancelled' } else { 'failed' }
        Set-Status $status $problem
        return
    }
    $capture = $null
    $viewportProblem = $null
    $framebufferRequested = $false
    $useFramebufferCapture = $framebufferPath -and [IO.File]::Exists($framebufferPath + '.ready')
    if ($useFramebufferCapture) { $result.capture.source = $config.framebufferCapture.source }
    $observations = [System.Collections.Generic.List[object]]::new()
    # Retain candidate values until renderer attribution can identify the measured adapter.
    $gpuIntervals = [System.Collections.Generic.List[object]]::new()
    $counterWorked = $false
    $samples = [System.Collections.Generic.List[object]]::new()
    $result.samples = $samples
    $problem = Wait-TargetForeground
    if ($problem) { Stop-Preflight $problem; return }
    $foregroundLost = $false
    if ($presentTrace -and !$presentReason) {
        # Trace startup can outlast the initial window check.
        $pids = $job.ProcessIds()
        $window = [MapBench.TargetWindow]::Find($pids, $title, $alternateTitle, $fallbackClass)
        $presentReason = Get-PresentWindowProblem $window $initialWindow $false
        if (!$presentReason -and ($presentPid -notin $pids -or ($presentGpuProcess -and $presentGpuProcess.HasExited))) {
            $presentReason = 'presentmon_presenting_process_unverified'
        }
    }
    $pids = $job.ProcessIds()
    $previousPids = $pids
    $gpuPrimed = $false
    if ($gpuQuery) {
        try { $gpuQuery.Prime(); $gpuPrimed = $true }
        catch {
            $result.gpu.reason = $_.Exception.InnerException.Message
            $gpuQuery.Dispose()
            $script:gpuQuery = $null
        }
    }
    $logicalPrimed = $false
    if ($logicalCpu) {
        try { $logicalCpu.Prime(); $logicalPrimed = $true }
        catch { }
    }
    $unavailableCoreSample = @($null) * $result.resourceLoad.logicalProcessors.Count
    $threadLoad = [MapBench.TargetThreadLoad]::new($job)
    try { $threadLoad.Prime($pids) } catch { }
    if (-not $initialWindow.IsForeground()) {
        Stop-Preflight 'target_window_not_foreground'
        return
    }
    $result.timing.startUtc = [DateTime]::UtcNow.ToString('o')
    $result.timing.warmupElapsedMs = $launchClock.Elapsed.TotalMilliseconds - $warmupStartedMs
    $baseCpu = $job.CpuTicks
    $startQpc = [Diagnostics.Stopwatch]::GetTimestamp()
    $originMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $frequency = [double][Diagnostics.Stopwatch]::Frequency
    $endQpc = $startQpc + [long][Math]::Ceiling($config.durationMs * $frequency / 1000.0)
    $lastQpc = $startQpc
    $lastCpu = $baseCpu
    [IO.File]::WriteAllText((Join-Path $runDir 'timeline-origin-ms'), $originMs.ToString([Globalization.CultureInfo]::InvariantCulture), [Text.Encoding]::ASCII)
    [IO.File]::WriteAllBytes($goPath, [byte[]]@())
    $livenessObserver = $null
    if ($chromeRenderer) {
        if ($declaredViewport) {
            $captureQpc = $startQpc + [long][Math]::Ceiling($config.captureMs * $frequency / 1000.0)
            $chromeRenderer.Start($startQpc, $endQpc, $pageUrl, $viewportWidth, $viewportHeight, $captureQpc)
        } else { $chromeRenderer.Start($startQpc, $endQpc, $pageUrl) }
        $livenessObserver = $chromeRenderer
    } elseif ($config.targetKind -ne 'web' -and $baseline -and $initialWindow.OwnedWindowCount -eq 1) {
        try { $livenessObserver = [MapBench.WindowLiveness]::new($initialWindow, $startQpc, $endQpc) }
        catch { }
    }
    $nextSample = [Math]::Min($samplePeriod, $config.durationMs)
    $problem = $null

    do {
        $nowQpc = [Diagnostics.Stopwatch]::GetTimestamp()
        $elapsed = ($nowQpc - $startQpc) * 1000.0 / $frequency
        if (-not $foregroundLost -and $nowQpc -lt $endQpc -and -not $initialWindow.IsForeground()) {
            $foregroundLost = $true
            $result.display.reason = 'target_window_not_foreground'
            [IO.File]::WriteAllBytes((Join-Path $runDir 'foreground-lost'), [byte[]]@())
        }
        if (-not $capture -and -not $framebufferRequested -and
            $elapsed -ge $config.captureMs -and $elapsed -lt $config.durationMs) {
            if ($useFramebufferCapture) {
                $framebufferRequested = $true
                $result.capture.atMs = $elapsed
                $result.capture.reason = 'target_framebuffer_capture_failed'
                try {
                    $request = $framebufferPath + '.request'
                    $deadline = [long]($originMs + $config.durationMs)
                    [IO.File]::WriteAllText($request + '.tmp',
                        $deadline.ToString([Globalization.CultureInfo]::InvariantCulture), [Text.Encoding]::ASCII)
                    [IO.File]::Move($request + '.tmp', $request)
                } catch { $result.capture.reason = 'target_framebuffer_capture_request_failed' }
            } else {
                $shotWindow = [MapBench.TargetWindow]::Find($job.ProcessIds(), $title, $alternateTitle, $fallbackClass)
                if ($declaredViewport -and -not $shotWindow.MatchesBrowserViewport($viewportWidth, $viewportHeight)) {
                    $viewportProblem = 'target_viewport_changed'
                }
                $result.capture.atMs = ([Diagnostics.Stopwatch]::GetTimestamp() - $startQpc) * 1000.0 / $frequency
                $capture = $shotWindow.BeginCapture()
            }
        }
        $problem = Get-Problem
        if ($problem -or $elapsed -ge $nextSample) {
            $nowCpu = $job.CpuTicks
            $nowQpc = [Diagnostics.Stopwatch]::GetTimestamp()
            $pids = $job.ProcessIds()
            if (-not $problem -and $baseline -and $baseline.pid -notin $pids) {
                $problem = 'target_exited_early'
            }
            $sample = Get-Sample $startQpc $lastQpc $lastCpu $nowQpc $nowCpu $pids
            $sample.cpuLogicalPercent = $unavailableCoreSample
            $sample.targetThreadPercent = $null
            $sample.gpu3dPercent = $null
            if ($logicalCpu) {
                try {
                    $loads = $logicalCpu.Sample()
                    if ($logicalPrimed) { $sample.cpuLogicalPercent = @($loads) }
                    $logicalPrimed = $true
                } catch { $logicalPrimed = $false }
            }
            try { $sample.targetThreadPercent = $threadLoad.Sample($pids) } catch { }
            $gpuInterval = $null
            if ($gpuQuery) {
                try {
                    [uint32[]]$stablePids = @($pids | Where-Object { $previousPids -contains $_ })
                    $engines = @($gpuQuery.Sample($stablePids))
                    # A changed process identity leaves an unobserved part of the target tree in this interval.
                    if ($gpuPrimed -and $threadLoad.StableProcessTree) {
                        $gpuInterval = [MapBench.GpuEngines]::BusiestByAdapter($engines)
                    }
                    foreach ($engine in $engines) {
                        if ($engine.UtilizationPercent -le 0) { continue }
                        $observations.Add([pscustomobject]@{
                            atMs = $sample.atMs; pid = $engine.Pid; luid = $engine.Luid
                            utilizationPercent = $engine.UtilizationPercent
                        })
                    }
                    $counterWorked = $true
                    $gpuPrimed = $true
                } catch {
                    $gpuPrimed = $false
                    $result.gpu.reason = $_.Exception.InnerException.Message
                }
                $previousPids = $pids
            }
            $gpuIntervals.Add($gpuInterval)
            $samples.Add($sample)
            $lastQpc = $nowQpc
            $lastCpu = $nowCpu
            $window = [MapBench.TargetWindow]::Find($pids, $title, $alternateTitle, $fallbackClass)
            if ($declaredViewport -and -not $window.MatchesBrowserViewport($viewportWidth, $viewportHeight)) {
                $viewportProblem = 'target_viewport_changed'
            }
            if ($presentTrace -and -not $presentReason) {
                $presentReason = Get-PresentWindowProblem $window $initialWindow $foregroundLost
                if (!$presentReason -and $presentPid -notin $pids) {
                    $presentReason = 'presentmon_presenting_process_unverified'
                }
            }
            $dimensions = Format-Dimensions $window
            $result.display.final = $dimensions
            if (-not $dimensions) {
                $result.display.reason = $window.Reason
            } elseif ($baseline) {
                foreach ($field in $dimensions.Keys) {
                    if ($baseline[$field] -ne $dimensions[$field]) { $result.display.changed = $true }
                }
            }
            $nextSample = [Math]::Min(
                ([Math]::Floor(($nowQpc - $startQpc) * 1000.0 / $frequency / $samplePeriod) + 1) * $samplePeriod,
                $config.durationMs
            )
        }
        if (-not $problem -and $elapsed -lt $config.durationMs) { Start-Sleep -Milliseconds 10 }
    } while (-not $problem -and $elapsed -lt $config.durationMs)

    if ($livenessObserver -is [MapBench.WindowLiveness]) { $livenessObserver.Stop() }
    if ($problem -and $chromeRenderer) { $chromeRenderer.StopLiveness() }

    [IO.File]::WriteAllBytes((Join-Path $runDir 'finalizing'), [byte[]]@())
    $auditIdentityChanged = $false
    if ($fpsAuditSync) {
        $result.timing.startQpc = $startQpc
        $result.timing.endQpc = if ($problem) { [Math]::Min($lastQpc, $endQpc) } else { $endQpc }
        $result.timing.qpcFrequency = [Diagnostics.Stopwatch]::Frequency
        $result.timing.reportAfterGoMs = $null
        # A verified snapshot also means the renderer worker has finished using the CDP pipe.
        $auditIdentityChanged = !$chromeRenderer.Verified -or
            $chromeRenderer.Verified.GpuProcessId -ne $fpsAuditGpuProcess.Id -or
            !(Test-FpsAuditPresenter $readyWindow)
    }
    if (-not $problem -and $presentTrace -and -not $presentReason) {
        $traceState = [MapBench.PresentMonTrace]::SessionState($presentTrace.Name)
        if ($traceState -eq -1) { $presentReason = 'presentmon_events_lost' }
        elseif ($traceState -ne 1 -or $presentTrace.Process.HasExited) { $presentReason = 'presentmon_capture_ended_early' }
        elseif ($bundledChrome -and ($presentGpuProcess.HasExited -or
                $chromeRenderer.CaptureProcessId() -ne $presentPid -or $presentPid -notin $job.ProcessIds())) {
            $presentReason = 'presentmon_presenting_process_unverified'
        }
    }
    $result.timing.elapsedMs = ($lastQpc - $startQpc) * 1000.0 / $frequency
    $result.cpu.seconds = ($lastCpu - $baseCpu) / 10000000.0
    if ($result.cpu.logicalProcessors -gt 0 -and $result.timing.elapsedMs -gt 0) {
        $result.cpu.reason = $null
        $result.cpu.averagePercent = $result.cpu.seconds * 100000.0 / $result.timing.elapsedMs / $result.cpu.logicalProcessors
        $result.cpu.peakPercent = ($samples | ForEach-Object { $_.cpuPercent } | Measure-Object -Maximum).Maximum
    } else { $result.cpu.reason = 'cpu_normalization_denominator_unavailable' }
    $ramRows = @($samples | Where-Object { $null -ne $_.ramBytes })
    if ($ramRows.Count -gt 0) {
        $ramStats = $ramRows | ForEach-Object { $_.ramBytes } | Measure-Object -Average -Maximum
        $result.ram.averageBytes = [long][Math]::Round($ramStats.Average)
        $result.ram.peakBytes = [long]$ramStats.Maximum
        if ($result.ram.totalPhysicalBytes -gt 0) {
            $result.ram.averagePercent = $ramStats.Average * 100.0 / $result.ram.totalPhysicalBytes
            $result.ram.peakPercent = $ramStats.Maximum * 100.0 / $result.ram.totalPhysicalBytes
        }
        $result.ram.reason = if ($ramRows.Count -ne $samples.Count) { 'some_ram_samples_unavailable' }
            elseif (-not $result.ram.totalPhysicalBytes) { 'total_physical_memory_unavailable' } else { $null }
    } else {
        $result.ram.reason = if ($privateWorkingSetAvailable) { 'private_working_set_unavailable' }
            else { 'private_working_set_counter_windows_build_unsupported' }
    }
    if ($framebufferRequested -and $result.capture.reason -ne 'target_framebuffer_capture_request_failed') {
        Receive-FramebufferCapture $baseline
    } elseif ($capture) {
        if ($capture.Wait(500)) {
            $result.capture.reason = $capture.Reason
            if ($capture.Png) {
                $result.capture.source = $capture.Source
                [IO.File]::WriteAllBytes((Join-Path $runDir 'capture.png'), $capture.Png)
                $result.capture.file = 'capture.png'
                $result.capture.pixelsReadAtMs = ($capture.PixelsReadQpc - $startQpc) * 1000.0 / $frequency
                $result.capture.width = $capture.Width
                $result.capture.height = $capture.Height
            }
        } else { $result.capture.reason = 'target_capture_timeout' }
    }
    if ($declaredViewport) {
        if ($result.capture.file) {
            $page = $chromeRenderer.CaptureViewport
            $availableAtCapture = $page -and $page.CanvasAvailable -and
                [Math]::Abs($page.AtQpc - $capture.PixelsReadQpc) -le $frequency / 2
            if ($availableAtCapture) {
                $result.display.mapViewportAtCapture = [ordered]@{
                    source='chrome_cdp_canvas'; unit='physical_px'; left=$page.Left; top=$page.Top
                    width=$page.Width; height=$page.Height; backingWidth=$page.BackingWidth; backingHeight=$page.BackingHeight
                    atMs=($page.AtQpc - $startQpc) * 1000.0 / $frequency
                }
            }
            if ($result.capture.width -ne $viewportWidth -or $result.capture.height -ne $viewportHeight -or
                    ($availableAtCapture -and -not $page.MatchesCanvas($viewportWidth, $viewportHeight))) {
                $viewportProblem = 'target_viewport_changed'
            } elseif (-not $availableAtCapture -and -not $viewportProblem) {
                $viewportProblem = 'target_viewport_not_reported'
            }
        }
        if ($chromeRenderer.ViewportChanged) { $viewportProblem = 'target_viewport_changed' }
        elseif (-not $viewportProblem -and $chromeRenderer.ViewportUnavailable) { $viewportProblem = 'target_viewport_not_reported' }
        if ($viewportProblem) {
            if ($viewportProblem -eq 'target_viewport_changed') { $result.display.changed = $true }
            $result.display.reason = $viewportProblem
        }
    }
    if ($foregroundLost -and -not $viewportProblem) { $result.display.reason = 'target_window_not_foreground' }

    if (-not $problem -and $config.fpsMethod -eq 'custom') {
        $frameReport = Join-Path $runDir 'frame-report-ready'
        $reportGraceMs = if ($config.frameReportGraceMs) { [int]$config.frameReportGraceMs } else { 3000 }
        $reportWait = [Diagnostics.Stopwatch]::StartNew()
        while (-not [IO.File]::Exists($frameReport)) {
            $problem = Get-Problem
            if (-not $problem -and $baseline -and $baseline.pid -notin $job.ProcessIds()) {
                $problem = 'target_exited_early'
            }
            if ($problem -eq 'target_exited_early' -and [IO.File]::Exists($frameReport)) { $problem = $null }
            if ($problem -or $reportWait.ElapsedMilliseconds -ge $reportGraceMs) { break }
            Start-Sleep -Milliseconds 20
        }
        if ($fpsAuditSync -and [IO.File]::Exists($frameReport)) {
            $reportAfterGoMs = ([IO.File]::GetLastWriteTimeUtc($frameReport) - [IO.File]::GetLastWriteTimeUtc($goPath)).TotalMilliseconds
            if ($reportAfterGoMs -ge 0) { $result.timing.reportAfterGoMs = $reportAfterGoMs }
        }
    }

    Format-GpuObservation $observations $counterWorked
    $incomplete = [bool]$problem -or [IO.File]::Exists($cancelPath) -or ($runner -and $runner.HasExited)
    Format-TargetLiveness $livenessObserver $incomplete
    Format-ChromeRenderer $observations $incomplete
    Format-JavaRenderer $observations $incomplete
    Format-NativeRenderer $observations $incomplete
    $gpuProblem = $null
    if (-not $incomplete) {
        $adapter = Get-ObservedGpuAdapter
        $gpuProblem = Get-GpuProblem $adapter
        Set-ExactGpuOutcome $gpuProblem
    }
    if ($result.gpu.renderer.status -eq 'verified') {
        $luid = $result.gpu.renderer.adapterLuid
        $result.resourceLoad.gpuAdapterLuid = $luid
        for ($index = 0; $index -lt $samples.Count; $index++) {
            $load = $gpuIntervals[$index]
            if ($load -and $load.ContainsKey($luid)) { $samples[$index].gpu3dPercent = $load[$luid] }
        }
    }

    if (-not $incomplete -and $config.fpsMethod -eq 'presentmon') {
        if (-not $presentReason) {
            $presentReason = Complete-DisplayedFrameCapture $presentPid $presentCsv $startQpc $endQpc $initialWindow
        }
        $result.frames.reason = $presentReason
    }

    Set-MeasurementOutcome ($config.fpsMethod -eq 'custom' -and [IO.File]::Exists($frameReport))
}

try {
    $nativeSources = @(
        (Join-Path $PSScriptRoot 'native\WindowsMetrics.cs'),
        (Join-Path $PSScriptRoot 'native\GpuMetrics.cs')
    )
    Add-Type -Path $nativeSources -ReferencedAssemblies 'System.dll', 'System.Core.dll', 'System.Drawing.dll'
    if ($config.runnerPid) {
        try {
            $runner = [Diagnostics.Process]::GetProcessById([int]$config.runnerPid)
            [void]$runner.Handle
        } catch { throw 'runner_process_unavailable' }
    }
    $bundledChrome = ($config.targetKind -eq 'web' -or -not $config.targetKind) -and
        [IO.Path]::GetFileName([string]$config.exe) -ieq 'chrome.exe'
    if ($bundledChrome) {
        . (Join-Path $PSScriptRoot 'chrome.ps1')
        $config.exe = Initialize-PortableChrome ([string]$config.cwd)
    }
    if ($config.mode -eq 'bench' -or $config.requestedAdapter) {
        try { $result.gpu.adapters = @(& (Join-Path $PSScriptRoot 'list-gpus.ps1') -InventoryOnly) }
        catch { $result.gpu.inventoryReason = 'physical_gpu_inventory_unavailable' }
        $requestedGpuAdapter = Get-RequestedGpuAdapter
    }
    [string[]]$targetArgs = @(Set-GpuPreference ([string]$config.exe) ([string[]]@($config.args)))
    if ($bundledChrome) {
        $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
        if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
            # Chrome's automation mode keeps the browser in the benchmark job when Studio is elevated for ETW.
            $targetArgs += '--enable-automation'
        }
    }
    if ($config.nativeRenderer -ceq 'd3d11') {
        $env:BENCHMARK_STUDIO_NATIVE_ADAPTER_LUID = $requestedGpuAdapter.luid
    }
    $appSwitch = @($targetArgs | Where-Object { $_ -cmatch '^--app=http://127\.0\.0\.1:[0-9]+/' })
    $pageUrl = if ($appSwitch.Count -eq 1) { $appSwitch[0].Substring('--app='.Length) }
    $hasPrivateChromeProfile = $bundledChrome -and $config.targetKind -eq 'web' -and
        @($targetArgs | Where-Object { $_ -match '^--user-data-dir=' }).Count -eq 1 -and
        $targetArgs -contains ('--user-data-dir=' + (Join-Path $runDir 'chrome-profile'))
    if ($declaredViewport -and (-not $hasPrivateChromeProfile -or -not $pageUrl -or
            $viewportWidth -lt 1 -or $viewportWidth -gt 8192 -or $viewportHeight -lt 1 -or $viewportHeight -gt 8192)) {
        throw 'target_viewport_placement_failed'
    }
    if ($config.mode -eq 'bench' -and ($hasPrivateChromeProfile -or ($bundledChrome -and $config.requestedAdapter))) {
        $result.gpu.renderer = [ordered]@{
            source = 'chrome_cdp_angle_d3d11'; status = 'unavailable'; reason = 'chrome_renderer_probe_unavailable'
            adapterLuid = $null; vendorId = $null; deviceId = $null; gpuProcessId = $null; atMs = $null
        }
    }
    if ($hasPrivateChromeProfile -and ($declaredViewport -or $config.mode -eq 'bench')) {
        Initialize-BenchmarkChromeProfile (Join-Path $runDir 'chrome-profile')
        $result.environment.chromeEnergySaverPreference = 'disabled'
        try {
            $source = Join-Path $PSScriptRoot 'native\ChromeRenderer.cs'
            Add-Type -Path $source -ReferencedAssemblies 'System.dll', 'System.Core.dll', 'System.Web.Extensions.dll'
            $chromeRenderer = [MapBench.ChromeRenderer]::new()
            if ($result.gpu.renderer) { $result.gpu.renderer.reason = 'chrome_renderer_measurement_incomplete' }
        } catch { if ($declaredViewport) { throw 'target_viewport_placement_failed' } }
    }
    $framebufferPath = $null
    if ($config.mode -eq 'bench' -and $config.targetKind -ceq 'java' -and $config.framebufferCapture) {
        $targetArgs = @("-D$($config.framebufferCapture.javaProperty)=$runDir") + $targetArgs
        $framebufferPath = Join-Path $runDir $config.framebufferCapture.filePrefix
    }
    if (Test-ScopedJavaGpuPreference) {
        try {
            $javaGpuPreference = [MapBench.JavaGpuPreference]::new([string]$config.exe, $config.requestGpu -eq 'integrated')
            $config.exe = $javaGpuPreference.Executable
            $result.gpu.method = 'windows_graphics_settings_scoped_java'
            if (-not $config.requestedAdapter) { $result.gpu.preferenceReason = $null }
        } catch {
            if ($result.gpu.method -eq 'unapplied') { $result.gpu.preferenceReason = 'java_gpu_preference_unavailable' }
        }
    }
    if ($config.mode -eq 'bench') {
        if ($config.fpsMethod -notin 'presentmon', 'custom') { throw 'invalid_fps_method' }
        if ($config.fpsMethod -eq 'presentmon') {
            try {
                . (Join-Path $PSScriptRoot 'presentmon.ps1')
                $presentMonExecutable = Get-PresentMonExecutable ([string]$config.root)
                if ($presentMonExecutable) { Initialize-PresentMonTrace }
                else { $presentMonSetupReason = 'presentmon_missing' }
            } catch { $presentMonSetupReason = 'presentmon_capture_failed' }
        }
        if ($config.javaRenderer) {
            $rendererSource = switch -CaseSensitive ($config.javaRendererKind) {
                'sdl_opengl' { 'sdl_opengl_context' }
                'jogl_opengl' { 'jogl_opengl_context' }
                default { 'java2d_wgl_surface' }
            }
            $result.gpu.renderer = [ordered]@{
                source = $rendererSource; status = 'unavailable'; reason = 'java_renderer_measurement_incomplete'
                adapterLuid = $null; vendorId = $null; deviceId = $null; gpuProcessId = $null; atMs = $null
            }
        }
        if ($config.nativeRenderer -ceq 'd3d11') {
            $env:BENCHMARK_STUDIO_NATIVE_RENDERER_PATH = Join-Path $runDir 'native-renderer.json'
            $env:BENCHMARK_STUDIO_NATIVE_RENDERER_TOKEN = $config.nativeRendererToken
            $result.gpu.renderer = [ordered]@{
                source='d3d11_dxgi_device'; status='unavailable'; reason='native_renderer_measurement_incomplete'
                adapterLuid=$null; vendorId=$null; deviceId=$null; gpuProcessId=$null; atMs=$null
            }
        }
        if ($config.durationMs -le 0 -or $config.warmupMs -lt 0 -or
                $config.captureMs -lt 0 -or $config.captureMs -ge $config.durationMs) {
            throw 'invalid_measurement_timing'
        }
        $os = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
        $result.environment.windowsBuild = $os.CurrentBuildNumber + '.' + $os.UBR
        $build = [int]$os.CurrentBuildNumber
        $revision = [int]$os.UBR
        # PROCESS_MEMORY_COUNTERS_EX2 first shipped for Windows 10/11 22H2 in the September 2023 cumulative updates.
        $privateWorkingSetAvailable = ($build -eq 19045 -and $revision -ge 3448) -or
            ($build -eq 22621 -and $revision -ge 2283) -or $build -ge 22631
        $result.environment.cpuName = (Get-ItemProperty -LiteralPath 'HKLM:\HARDWARE\DESCRIPTION\System\CentralProcessor\0').ProcessorNameString.Trim()
        $runtimeVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo([string]$config.exe).ProductVersion
        if ($runtimeVersion) { $result.environment.targetRuntimeVersion = $runtimeVersion }
        $result.cpu.logicalProcessors = [MapBench.TargetJob]::LogicalProcessors
        $result.environment.logicalProcessors = $result.cpu.logicalProcessors
        $result.ram.totalPhysicalBytes = [MapBench.TargetWindow]::TotalPhysicalMemory()
        $result.environment.totalPhysicalBytes = $result.ram.totalPhysicalBytes
        Read-MemoryModules
        $result.gpu.reason = 'target_render_adapter_unobserved'
        try { $gpuQuery = [MapBench.GpuEngines]::new() }
        catch { $result.gpu.reason = $_.Exception.InnerException.Message }
        try {
            $logicalCpu = [MapBench.LogicalCpuLoad]::new()
            $result.resourceLoad.logicalProcessors = @($logicalCpu.LogicalProcessors)
        } catch { }
    } elseif ($config.mode -ne 'open') { throw 'invalid_mode' }
    Invoke-Measurement
} catch {
    $message = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message }
    Set-Status 'failed' $message
    if ($config.mode -eq 'open') {
        [Console]::Error.WriteLine($message)
        $exitStatus = 2
    }
} finally {
    if ($presentTrace) {
        try { Stop-PresentMonProcess $presentTrace }
        catch { [Console]::Error.WriteLine($_.Exception.Message) }
    }
    if ($job) { $job.Dispose() }
    if ($javaGpuPreference) { $javaGpuPreference.Dispose() }
    if ($chromeRenderer) { $chromeRenderer.Dispose() }
    if ($presentGpuProcess) { $presentGpuProcess.Dispose() }
    if ($fpsAuditGpuProcess) { $fpsAuditGpuProcess.Dispose() }
    if ($gpuQuery) { $gpuQuery.Dispose() }
    if ($logicalCpu) { $logicalCpu.Dispose() }
    if ($runner) { $runner.Dispose() }
    if ($config.mode -eq 'bench') {
        if ($result.status -eq 'failed') { $exitStatus = 2 }
        if ($result.status -eq 'cancelled') { $exitStatus = 3 }
        $json = ConvertTo-Json -InputObject $result -Depth 10
        $output = Join-Path $runDir 'metrics.json'
        [IO.File]::WriteAllText($output + '.tmp', $json, $encoding)
        [IO.File]::Move($output + '.tmp', $output)
    }
}
exit $exitStatus
