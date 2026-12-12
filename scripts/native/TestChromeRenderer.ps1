$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Web.Extensions
Add-Type -Path (Join-Path $PSScriptRoot 'ChromeRenderer.cs') -ReferencedAssemblies 'System.dll', 'System.Core.dll', 'System.Web.Extensions.dll'
$readHardware = [MapBench.ChromeRenderer].GetMethod('ReadHardware', [Reflection.BindingFlags]'Static,NonPublic')
$json = [System.Web.Script.Serialization.JavaScriptSerializer]::new()
$nvidia = 'NVIDIA GeForce GTX 1650'
$intel = 'Intel(R) UHD Graphics 630'
$driver = 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 (0x00001F91) Direct3D11 vs_5_0 ps_5_0, D3D11)'
$hardware = @{
    gpu = @{
        auxAttributes = @{glRenderer = $driver}
        featureStatus = @{gpu_compositing = 'enabled'; rasterization = 'enabled'}
        devices = @(
            @{deviceString = $nvidia; vendorId = 4318; deviceId = 8081; subSysId = 274996485; revision = 161},
            @{deviceString = $intel; vendorId = 32902; deviceId = 16027; subSysId = 274996485; revision = 0}
        )
    }
}

function Read-Hardware {
    $message = $json.DeserializeObject(($hardware | ConvertTo-Json -Depth 8 -Compress))
    $readHardware.Invoke($null, [object[]]@($message))
}

function Assert-Unsupported {
    try { Read-Hardware | Out-Null }
    catch {
        if ($_.Exception.GetBaseException().Message -eq 'chrome_renderer_unsupported') { return }
        throw
    }
    throw 'Unsupported renderer produced a snapshot.'
}

$snapshot = Read-Hardware
if ($snapshot.Name -ne $nvidia -or $snapshot.VendorId -ne 4318 -or $snapshot.DeviceId -ne 8081 -or
        $snapshot.SubsystemId -ne 274996485) { throw 'Unexpected GPU identity.' }
$hardware.gpu.auxAttributes.glRenderer = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)'
Assert-Unsupported
$hardware.gpu.auxAttributes.glRenderer = $driver
$hardware.gpu.featureStatus.rasterization = 'disabled_software'
Assert-Unsupported
$hardware.gpu.featureStatus.rasterization = 'enabled'
[Array]::Reverse($hardware.gpu.devices)
Assert-Unsupported

# Exercise the production correlator without launching a benchmark window.
$tokens = $null
$errors = $null
$measure = Join-Path (Split-Path -Parent $PSScriptRoot) 'measure.ps1'
$ast = [Management.Automation.Language.Parser]::ParseFile($measure, [ref]$tokens, [ref]$errors)
if ($errors) { throw ($errors -join ', ') }
$definitions = $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -in 'Find-ChromeRendererAdapter', 'Format-ChromeRenderer', 'Format-TargetLiveness', 'Get-ObservedGpuAdapter', 'Get-GpuProblem' }, $false)
foreach ($definition in $definitions) { . ([scriptblock]::Create($definition.Extent.Text)) }
$snapshot.GpuProcessId = 9840
$snapshot.AtMs = 6750
$chromeRenderer = @{Verified = $snapshot; Reason = $null}
$nvidiaLuid = '0x00000000_0x00000010'
$intelLuid = '0x00000000_0x00000020'
$duplicateLuid = '0x00000000_0x00000030'
$nvidiaPnp = 'PCI\VEN_10DE&DEV_1F91&SUBSYS_10641D05&REV_A1'
$observations = @(
    [pscustomobject]@{pid = 9840; luid = $nvidiaLuid},
    [pscustomobject]@{pid = 9840; luid = $intelLuid},
    [pscustomobject]@{pid = 8020; luid = $duplicateLuid}
)
$result = @{gpu = @{requested = 'discrete'; method = 'chrome_force_high_performance_gpu'; status = 'unverified'; adapters = @(
    @{luid = $nvidiaLuid; name = $nvidia; pnpId = $nvidiaPnp; integrated = $false},
    @{luid = $duplicateLuid; name = $nvidia; pnpId = $nvidiaPnp; integrated = $false},
    @{luid = $intelLuid; name = $intel; pnpId = 'PCI\VEN_8086&DEV_3E9B&SUBSYS_10641D05&REV_00'; integrated = $true}
)}}
function Reset-Metric {
    $result.gpu.renderer = @{status = 'unavailable'; reason = 'chrome_renderer_measurement_incomplete';
        adapterLuid = $null; vendorId = $null; deviceId = $null; gpuProcessId = $null; atMs = $null}
}

Reset-Metric
Format-ChromeRenderer $observations $false
if ($result.gpu.renderer.status -ne 'verified' -or $result.gpu.renderer.adapterLuid -ne $nvidiaLuid -or
        $result.gpu.renderer.gpuProcessId -ne 9840 -or $result.gpu.renderer.atMs -ne 6750) {
    throw 'Matching NVIDIA activity should verify NVIDIA even when Intel activity is present.'
}
$config = @{requestGpu = 'discrete'}
if (Get-GpuProblem (Get-ObservedGpuAdapter)) { throw 'A confirmed discrete renderer did not match the request.' }
$config.requestGpu = 'integrated'
if ((Get-GpuProblem (Get-ObservedGpuAdapter)) -ne 'observed_gpu_type_does_not_match_request') {
    throw 'The discrete renderer met the integrated request.'
}
$config.requestGpu = 'discrete'
Reset-Metric
Format-ChromeRenderer ($observations | Select-Object -Skip 1) $false
if ($result.gpu.renderer.reason -ne 'chrome_renderer_pdh_unmatched') { throw 'Activity from an unrelated GPU process was accepted.' }
Reset-Metric
$observations[2].pid = 9840
Format-ChromeRenderer $observations $false
if ($result.gpu.renderer.reason -ne 'chrome_renderer_pdh_unmatched') { throw 'An ambiguous physical adapter was accepted.' }
Reset-Metric
Format-ChromeRenderer $observations $true
if ($result.gpu.renderer.reason -ne 'chrome_renderer_measurement_incomplete') { throw 'An incomplete run was accepted.' }

function Assert-Liveness($observer, $incomplete, $status, $reason, $samples) {
    $result.targetLiveness = @{status = 'unknown'; reason = 'target_liveness_unavailable'; samples = 0; unresponsiveSamples = 0}
    Format-TargetLiveness $observer $incomplete
    $actual = $result.targetLiveness
    if ($actual.status -ne $status -or $actual.reason -ne $reason -or $actual.samples -ne $samples) {
        throw "Unexpected liveness outcome: $($actual | ConvertTo-Json -Compress)"
    }
}
$observer = @{LivenessAvailable = $false; LivenessResponses = 0; LivenessTimeouts = 0;
    LivenessSustained = $false; LivenessInterrupted = $false}
Assert-Liveness $observer $false 'unknown' 'target_liveness_unavailable' 0
$observer.LivenessAvailable = $true
$observer.LivenessResponses = 2
Assert-Liveness $observer $false 'responsive' $null 2
$observer.LivenessTimeouts = 1
Assert-Liveness $observer $false 'unknown' 'target_liveness_insufficient_evidence' 3
$observer.LivenessTimeouts = 2
$observer.LivenessSustained = $true
Assert-Liveness $observer $false 'unresponsive' $null 4
Assert-Liveness $observer $true 'unknown' 'target_liveness_observation_interrupted' 4

$parseViewport = [MapBench.ChromeRenderer].GetMethod('ParseViewport', [Reflection.BindingFlags]'Static,NonPublic')
$geometry = @{
    browserWidth = 1920; browserHeight = 1080
    canvas = @{left = 0; top = 0; width = 1920; height = 1080; backingWidth = 1920; backingHeight = 1080}
}
function Read-Viewport {
    $message = $json.DeserializeObject(($geometry | ConvertTo-Json -Depth 3 -Compress))
    $parseViewport.Invoke($null, [object[]]@($message))
}
if (-not (Read-Viewport).MatchesCanvas(1920,1080)) { throw 'The actual and requested viewport should match.' }
foreach ($field in 'backingWidth','width','left') {
    $original = $geometry.canvas[$field]
    $geometry.canvas[$field] = $original + 1
    if ((Read-Viewport).MatchesCanvas(1920,1080)) { throw "An incorrect $field incorrectly matched the requested viewport." }
    $geometry.canvas[$field] = $original
}
$geometry.canvas = $null
if ((Read-Viewport).CanvasAvailable -or (Read-Viewport).MatchesCanvas(1920,1080)) { throw 'The canvas cannot be inferred from browser dimensions.' }

# No browser consumes these handles. A missing response must time out and both ends must close.
$pipe = [MapBench.ChromeRenderer]::new()
$requests = [MapBench.ChromeRenderer].GetField('requests', [Reflection.BindingFlags]'Instance,NonPublic').GetValue($pipe).SafePipeHandle
$replies = [MapBench.ChromeRenderer].GetField('replies', [Reflection.BindingFlags]'Instance,NonPublic').GetValue($pipe).SafePipeHandle
try {
    $start = [Diagnostics.Stopwatch]::GetTimestamp()
    $pipe.Start($start, ($start + [Diagnostics.Stopwatch]::Frequency / 3), $null)
    $worker = [MapBench.ChromeRenderer].GetField('worker', [Reflection.BindingFlags]'Instance,NonPublic').GetValue($pipe)
    if (!$worker.Join(2000) -or $pipe.Verified -or $pipe.Reason -ne 'chrome_renderer_probe_timeout') {
        throw 'An unanswered private pipe did not reach its deadline.'
    }
} finally { $pipe.Dispose() }
if (!$requests.IsClosed -or !$replies.IsClosed) { throw 'A private pipe handle was left open.' }

Write-Output 'PASS Chrome D3D11 identity, software rejection, mixed activity, PID ownership, ambiguity, preference, liveness evidence, pipe timeout and resource cleanup.'
