$ErrorActionPreference = 'Stop'

$measure = Join-Path (Split-Path -Parent $PSScriptRoot) 'measure.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($measure, [ref]$tokens, [ref]$errors)
if ($errors) { throw ($errors -join ', ') }
$functions = $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -in 'Read-RendererReport', 'Get-OpenGlIdentity', 'Find-OpenGlRendererAdapter',
        'Format-JavaRenderer', 'Set-ExactGpuOutcome', 'Get-ObservedGpuAdapter', 'Get-GpuProblem' }, $false)
foreach ($function in $functions) { . ([scriptblock]::Create($function.Extent.Text)) }

$runDir = Join-Path ([IO.Path]::GetTempPath()) ('benchmark-java-evidence-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($runDir)
$reportPath = Join-Path $runDir 'java-renderer.json'
$token = '3bac1858-115c-4275-aab6-b999d2ef7191'
$config = @{javaRenderer = $true; javaRendererToken = $token; durationMs = 10000}
$job = @{RootProcessId = 9840}
$nvidia = 'NVIDIA GeForce GTX 1650'
$intel = 'Intel(R) UHD Graphics 630'
$nvidiaDriver = "NVIDIA Corporation $nvidia/PCIe/SSE2 (4.6.0 NVIDIA 566.36)"
$intelDriver = "Intel $intel (4.6.0 - Build 31.0.101.1999)"
$nvidiaLuid = '0x00000000_0x00000010'
$intelLuid = '0x00000000_0x00000020'
$duplicateLuid = '0x00000000_0x00000030'
$nvidiaPnp = 'PCI\VEN_10DE&DEV_1F91&SUBSYS_10641D05&REV_A1'
$observations = @(
    [pscustomobject]@{pid = 9840; luid = $nvidiaLuid; utilizationPercent = 25},
    [pscustomobject]@{pid = 9840; luid = $intelLuid; utilizationPercent = 10},
    [pscustomobject]@{pid = 8020; luid = $duplicateLuid; utilizationPercent = 60}
)
$result = @{
    display = @{initial = @{pid = 9840}; final = @{pid = 9840}}
    gpu = @{requested = 'discrete'; method = 'windows_graphics_settings_scoped_java'; status = 'unverified'; adapters = @(
        @{luid = $nvidiaLuid; name = $nvidia; pnpId = $nvidiaPnp; integrated = $false},
        @{luid = $duplicateLuid; name = $nvidia; pnpId = $nvidiaPnp; integrated = $false},
        @{luid = $intelLuid; name = $intel; pnpId = 'PCI\VEN_8086&DEV_3E9B&SUBSYS_10641D05&REV_00'; integrated = $true}
    )}
}
$report = @{
    schemaVersion = 1; token = $token; pid = 9840
    early = @{atMs = 2500; pipeline = 'wgl'; renderer = $nvidiaDriver}
    late = @{atMs = 7500; pipeline = 'wgl'; renderer = $nvidiaDriver}
}

function Test-RequestedRenderer {
    return -not (Get-GpuProblem (Get-ObservedGpuAdapter))
}

$config.requestGpu = 'discrete'
function Probe($readings, [bool]$incomplete = $false) {
    $source = switch ($config.javaRendererKind) {
        'sdl_opengl' { 'sdl_opengl_context' }
        'jogl_opengl' { 'jogl_opengl_context' }
        default { 'java2d_wgl_surface' }
    }
    $result.gpu.renderer = @{source = $source; status = 'unavailable';
        reason = 'java_renderer_measurement_incomplete'; adapterLuid = $null; vendorId = $null;
        deviceId = $null; gpuProcessId = $null; atMs = $null}
    $report | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 -LiteralPath $reportPath
    Format-JavaRenderer $readings $incomplete
    return $result.gpu.renderer
}

try {
    $metric = Probe $observations
    if ($metric.status -ne 'verified' -or $metric.adapterLuid -ne $nvidiaLuid -or
            $metric.vendorId -ne 4318 -or $metric.deviceId -ne 8081 -or $metric.atMs -ne 7500 -or
            $metric.gpuProcessId -ne 9840 -or !(Test-RequestedRenderer)) {
        throw 'Recognized NVIDIA paint should verify NVIDIA even with concurrent Intel engine activity.'
    }
    $config.requestGpu = 'integrated'
    if (Test-RequestedRenderer) { throw 'A confirmed discrete renderer met the integrated preference.' }
    $report.early.renderer = $intelDriver
    $report.late.renderer = $intelDriver
    if ((Probe $observations).adapterLuid -ne $intelLuid -or !(Test-RequestedRenderer)) {
        throw 'Recognized Intel paint did not verify Intel.'
    }
    $report.late.renderer = $nvidiaDriver
    if ((Probe $observations).reason -ne 'java_renderer_unstable') { throw 'An unstable renderer was accepted.' }
    $report.early.renderer = $nvidiaDriver
    if ((Probe $observations $true).reason -ne 'java_renderer_measurement_incomplete') { throw 'An incomplete run was accepted.' }
    $report.late.atMs = 10000
    if ((Probe $observations).reason -ne 'java_renderer_measurement_incomplete') { throw 'A late snapshot was accepted.' }
    $report.late.atMs = 7500
    $report.token = 'another-run'
    if ((Probe $observations).reason -ne 'java_renderer_probe_unavailable') { throw 'A mismatched report was accepted.' }
    $report.token = $token
    $result.display.final.pid = 8020
    if ((Probe $observations).reason -ne 'java_renderer_probe_unavailable') { throw 'A report from the wrong window was accepted.' }
    $result.display.final.pid = 9840
    if ((Probe ($observations | Select-Object -Skip 1)).reason -ne 'java_renderer_pdh_unmatched') {
        throw 'Unconfirmed process activity was accepted.'
    }
    $observations[2].pid = 9840
    if ((Probe $observations).reason -ne 'java_renderer_pdh_unmatched') { throw 'An ambiguous adapter was accepted.' }
    $report.early.renderer = $null
    $report.late.renderer = $null
    $report.early.pipeline = 'software'
    $report.late.pipeline = 'software'
    $result.gpu.status = 'verified'
    if ((Probe $observations).reason -ne 'java_renderer_unsupported' -or (Test-RequestedRenderer)) {
        throw 'Software paint was assigned a rendering GPU.'
    }

    $config.javaRendererKind = 'sdl_opengl'
    $observations[2].pid = 8020
    $config.requestGpu = 'discrete'
    $report.early = @{atMs = 2500; pipeline = 'sdl_opengl'; renderer = "$nvidia/PCIe/SSE2";
        vendor = 'NVIDIA Corporation'; version = '4.6.0 NVIDIA 566.36'}
    $report.late = $report.early.Clone()
    $report.late.atMs = 7500
    $metric = Probe $observations
    if ($metric.status -ne 'verified' -or $metric.adapterLuid -ne $nvidiaLuid -or
            $metric.vendorId -ne 4318 -or $metric.deviceId -ne 8081 -or $metric.gpuProcessId -ne 9840 -or
            $metric.atMs -ne 7500 -or $metric.glVendor -cne $report.late.vendor -or
            $metric.glRenderer -cne $report.late.renderer -or $metric.glVersion -cne $report.late.version -or
            !(Test-RequestedRenderer)) {
        throw 'Native OpenGL should retain the raw driver strings and verify the matching NVIDIA 3D adapter.'
    }

    $report.late.version = '4.6.0 NVIDIA 600.00'
    if ((Probe $observations).reason -ne 'java_renderer_unstable') { throw 'A changed GL version was accepted.' }
    $report.late.version = $report.early.version
    $observations[0].utilizationPercent = 0
    if ((Probe $observations).reason -ne 'java_renderer_pdh_unmatched' -or (Test-RequestedRenderer)) {
        throw 'An installed GL renderer with zero matching 3D activity was accepted.'
    }
    $observations[0].utilizationPercent = 25
    $observations[2].pid = 9840
    if ((Probe $observations).reason -ne 'java_renderer_pdh_unmatched') {
        throw 'Two active adapters with the same GL model name attributed a renderer.'
    }
    $observations[2].pid = 8020
    $nvidiaPnpOriginal = $result.gpu.adapters[0].pnpId
    $result.gpu.adapters[0].pnpId = 'PCI\VEN_8086&DEV_1F91&SUBSYS_10641D05&REV_A1'
    if ((Probe $observations).reason -ne 'java_renderer_pdh_unmatched') {
        throw 'The GL vendor was allowed to disagree with the PCI vendor.'
    }
    $result.gpu.adapters[0].pnpId = $nvidiaPnpOriginal
    foreach ($snapshot in $report.early, $report.late) {
        $snapshot.vendor = 'Intel'
        $snapshot.renderer = $intel
        $snapshot.version = '4.6.0 - Build 31.0.101.1999'
    }
    if ((Probe $observations).adapterLuid -ne $intelLuid -or (Test-RequestedRenderer)) {
        throw 'Intel OpenGL was misidentified or met the discrete request.'
    }
    $report.schemaVersion = 2
    $report.sameContext = $true
    $report.early.atMs = -5024
    $report.early.phase = 'scene_ready'
    $report.late.phase = 'completed_swap'
    $report.late.atMs = 9070
    $metric = Probe $observations
    if ($metric.adapterLuid -ne $intelLuid -or $metric.atMs -ne 9070 -or
            $metric.contextSamples.readyAtMs -ne -5024 -or $metric.contextSamples.measurementPhase -cne 'completed_swap') {
        throw 'A late first swap in the same Intel context did not corroborate the ready sample.'
    }
    $report.late.atMs = 120
    $report.late.phase = 'measurement_render'
    if ((Probe $observations).adapterLuid -ne $intelLuid) { throw 'An in-window render callback did not corroborate the ready context.' }
    $report.late.atMs = -1
    if ((Probe $observations).status -eq 'verified') { throw 'A pre-window callback was used as in-window evidence.' }
    $report.late.atMs = 120
    $report.late.phase = 'scene_ready'
    if ((Probe $observations).status -eq 'verified') { throw 'Two readiness samples were accepted.' }
    $report.late.phase = 'measurement_render'
    $report.sameContext = $false
    if ((Probe $observations).reason -ne 'java_renderer_unstable') { throw 'Two different native GL contexts were accepted.' }
    $report.sameContext = 'true'
    if ((Probe $observations).status -eq 'verified') { throw 'Malformed context continuity evidence was accepted.' }
    $report.sameContext = $true
    if ((Probe @($observations[0])).reason -ne 'java_renderer_pdh_unmatched') { throw 'Native context without Intel engine activity was accepted.' }
    $originalLate = $report.late
    $report.late = $null
    if ((Probe $observations).status -eq 'verified') { throw 'Readiness alone established a rendering adapter.' }
    $report.late = $originalLate
    $config.javaRendererKind = 'java2d'
    if ((Probe $observations).status -eq 'verified') { throw 'A ready SDL context was accepted for a Java2D target.' }
    $config.javaRendererKind = 'sdl_opengl'
    foreach ($snapshot in $report.early, $report.late) {
        $snapshot.vendor = 'Microsoft Corporation'
        $snapshot.renderer = 'GDI Generic'
        $snapshot.version = '1.1.0'
    }
    if ((Probe $observations).reason -ne 'java_renderer_unsupported' -or (Test-RequestedRenderer)) {
        throw 'A software OpenGL context was assigned a renderer because engine work was present.'
    }

    $config.javaRendererKind = 'jogl_opengl'
    $report.early = @{atMs = -5040; phase = 'scene_ready'; pipeline = 'jogl_opengl'; vendor = 'Intel';
        renderer = $intel; version = '4.6.0 - Build 31.0.101.1999'}
    $report.late = $report.early.Clone()
    $report.late.atMs = 35
    $report.late.phase = 'measurement_render'
    $config.requestGpu = 'integrated'
    $metric = Probe $observations
    if ($metric.source -ne 'jogl_opengl_context' -or $metric.adapterLuid -ne $intelLuid -or
            $metric.glVendor -cne 'Intel' -or $metric.glRenderer -cne $intel -or
            $metric.glVersion -cne $report.late.version -or $metric.contextSamples.readyAtMs -ne -5040 -or
            $metric.contextSamples.measurementPhase -cne 'measurement_render' -or !(Test-RequestedRenderer)) {
        throw 'The current JOGL canvas failed Intel verification.'
    }
    $config.requestedAdapter = $true
    $requestedGpuAdapter = @{luid = $nvidiaLuid}
    Set-ExactGpuOutcome (Get-GpuProblem (Get-ObservedGpuAdapter))
    if ($result.gpu.requestedAdapterStatus -ne 'mismatch' -or $result.gpu.renderer.adapterLuid -ne $intelLuid -or
            (Test-RequestedRenderer)) { throw 'A JOGL fallback was reported as the requested NVIDIA adapter.' }
    $requestedGpuAdapter = @{luid = $intelLuid}
    Set-ExactGpuOutcome (Get-GpuProblem (Get-ObservedGpuAdapter))
    if (!(Test-RequestedRenderer)) { throw 'Matching JOGL evidence failed exact adapter verification.' }
    $report.schemaVersion = 1
    if ((Probe $observations).status -eq 'verified') { throw 'JOGL accepted a report without paired context evidence.' }
    $report.schemaVersion = 2
    $report.late.phase = 'completed_swap'
    if ((Probe $observations).status -eq 'verified') { throw 'JOGL accepted an SDL-only phase.' }
    $report.late.phase = 'measurement_render'
    if ((Probe @($observations[0])).status -eq 'verified') { throw 'A JOGL renderer without matching activity was accepted.' }
    $report.sameContext = $false
    if ((Probe $observations).reason -ne 'java_renderer_unstable') { throw 'JOGL accepted a different scene context.' }
} finally {
    [IO.File]::Delete($reportPath)
    [IO.Directory]::Delete($runDir)
}

Write-Output 'PASS Java WGL, SDL and JOGL evidence, process and token ownership, timing, mixed engines, ambiguity, and preference attribution.'
