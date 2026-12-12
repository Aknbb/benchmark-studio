$ErrorActionPreference = 'Stop'

$measure = Join-Path (Split-Path -Parent $PSScriptRoot) 'measure.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($measure, [ref]$tokens, [ref]$errors)
if ($errors) { throw ($errors -join ', ') }
$functions = $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -in 'Get-RequestedGpuAdapter', 'Set-GpuPreference', 'Test-ScopedJavaGpuPreference',
        'Format-GpuObservation', 'Set-ExactGpuOutcome',
        'Get-ObservedGpuAdapter', 'Get-GpuProblem' }, $false)
foreach ($function in $functions) { . ([scriptblock]::Create($function.Extent.Text)) }

$scope = 'windows_job_process_tree'
$selected = @{name = 'GPU A'; pnpId = 'PCI\VEN_1002&DEV_0001'; luid = '0xffffffff_0x80000001'; integrated = $false}
$sameModel = @{name = $selected.name; pnpId = $selected.pnpId; luid = '0x00000000_0x00000002'; integrated = $false}
$adapters = @($selected, $sameModel)
$config = @{requestGpu = 'discrete'; requestedAdapter = $selected.Clone()}
$primary = [pscustomobject]@{pid = 10; luid = $selected.luid; utilizationPercent = 3.0}
$other = [pscustomobject]@{pid = 20; luid = $sameModel.luid; utilizationPercent = 20.0}
$zero = [pscustomobject]@{pid = 20; luid = $sameModel.luid; utilizationPercent = 0.0}

function Reset-Measurement {
    $script:result = @{gpu = @{requested = $config.requestGpu; adapters = $adapters; method = 'unapplied';
        status = 'unverified'; requestedAdapterStatus = 'unverified'; preferenceReason = 'requested_gpu_adapter_unverified'}}
    $script:requestedGpuAdapter = Get-RequestedGpuAdapter
}

function Assert-Outcome([string]$status, $reason) {
    $problem = Get-GpuProblem (Get-ObservedGpuAdapter)
    $result.gpu.requestedAdapterStatus = 'unverified'
    Set-ExactGpuOutcome $problem
    if ($result.gpu.requestedAdapterStatus -ne $status -or $result.gpu.preferenceReason -ne $reason -or
            (-not $problem) -ne ($status -eq 'verified')) {
        throw "Expected $status / $reason, got $($result.gpu.requestedAdapterStatus) / $($result.gpu.preferenceReason)."
    }
}

Reset-Measurement
if ($requestedGpuAdapter.luid -ne $selected.luid) { throw 'The selected LUID did not distinguish identical models.' }
Format-GpuObservation @($primary, $zero) $true
Assert-Outcome 'verified' $null

Reset-Measurement
Format-GpuObservation @($other) $true
Assert-Outcome 'mismatch' 'requested_gpu_adapter_mismatch'

Reset-Measurement
Format-GpuObservation @($primary, $other) $true
Assert-Outcome 'unverified' 'requested_gpu_adapter_unverified'
$result.gpu.method = 'windows_graphics_settings_scoped_java'
Assert-Outcome 'unverified' 'requested_gpu_adapter_unverified'
$result.gpu.renderer = @{status = 'verified'; adapterLuid = $selected.luid}
Assert-Outcome 'verified' $null
if ($result.gpu.status -ne 'unverified' -or $result.gpu.observed -or
        $result.gpu.reason -ne 'multiple_3d_gpu_adapters_observed') {
    throw 'Renderer verification changed the independently recorded mixed process evidence.'
}

Reset-Measurement
Format-GpuObservation @($primary) $true
$result.gpu.renderer = @{status = 'verified'; adapterLuid = $sameModel.luid}
Assert-Outcome 'mismatch' 'requested_gpu_adapter_mismatch'
$result.gpu.renderer = @{status = 'unavailable'; reason = 'chrome_renderer_pdh_unmatched'}
Assert-Outcome 'unverified' 'requested_gpu_renderer_unverified'
$result.gpu.method = 'windows_graphics_settings_scoped_java'
Assert-Outcome 'unverified' 'requested_gpu_renderer_unverified'

Reset-Measurement
Format-GpuObservation @($zero) $true
Assert-Outcome 'unverified' 'requested_gpu_adapter_unverified'
if ((Get-GpuProblem (Get-ObservedGpuAdapter)) -ne 'target_render_adapter_unobserved') {
    throw 'No activity was treated as verified evidence.'
}

$bundledChrome = $true
Reset-Measurement
$args = @(Set-GpuPreference 'chrome.exe' @('--no-first-run'))
if (($args -join ' ') -ne '--no-first-run --use-angle=d3d11 --use-adapter-luid=-1,2147483649' -or
        $result.gpu.method -ne 'chrome_use_adapter_luid') {
    throw 'Chrome ANGLE LUID must include the signed high and unsigned low decimal parts.'
}

$config.requestedAdapter.pnpId = 'PCI\VEN_1002&DEV_FFFF'
Reset-Measurement
$args = @(Set-GpuPreference 'chrome.exe' @('--no-first-run'))
if ($requestedGpuAdapter -or ($args -join ' ') -ne '--no-first-run') { throw 'A stale adapter was forwarded to Chrome.' }
Assert-Outcome 'unverified' 'requested_gpu_adapter_unavailable'

$config.requestedAdapter = $null
foreach ($choice in 'default', 'integrated', 'discrete') {
    $config.requestGpu = $choice
    Reset-Measurement
    $args = @(Set-GpuPreference 'chrome.exe' @('--no-first-run'))
    $expected = switch ($choice) {
        'default' { '--no-first-run' }
        'integrated' { '--no-first-run --force_low_power_gpu' }
        'discrete' { '--no-first-run --force-high-performance-gpu' }
    }
    if (($args -join ' ') -ne $expected) { throw "Legacy $choice Chrome GPU selection changed." }
}

$bundledChrome = $false
$config.cwd = [IO.Path]::GetTempPath()
$config.exe = Join-Path $config.cwd 'runtime\bin\javaw.exe'
$config.targetKind = 'java'
$config.scopedJavaGpuPreference = $true
$config.requestGpu = 'discrete'
$config.requestedAdapter = $selected.Clone()
foreach ($mode in 'bench', 'open') {
    $config.mode = $mode
    Reset-Measurement
    if (-not (Test-ScopedJavaGpuPreference)) {
        throw "The scoped Java preference setting must support $mode."
    }
}

$config.requestedAdapter.pnpId = 'PCI\VEN_1002&DEV_FFFF'
Reset-Measurement
if (Test-ScopedJavaGpuPreference) { throw 'A stale adapter received a scoped preference.' }

$config.requestedAdapter = $null
$config.requestGpu = 'default'
if (Test-ScopedJavaGpuPreference) { throw 'The default GPU choice received an explicit preference.' }
$config.requestGpu = 'integrated'
if (-not (Test-ScopedJavaGpuPreference)) { throw 'The Java target did not accept an integrated class preference.' }

$config.exe = Join-Path $config.cwd 'other-java\bin\javaw.exe'
if (Test-ScopedJavaGpuPreference) { throw 'A non-bundled runtime received a scoped preference.' }
$config.exe = Join-Path $config.cwd 'runtime\bin\javaw.exe'
$config.scopedJavaGpuPreference = $false
$config.mode = 'bench'
if (Test-ScopedJavaGpuPreference) { throw 'An unrelated Java launcher received a scoped preference.' }
$config.javaRenderer = $true
if (-not (Test-ScopedJavaGpuPreference)) { throw 'The existing Java2D benchmark preference changed.' }
$config.mode = 'open'
if (Test-ScopedJavaGpuPreference) { throw 'The existing Java2D preview preference changed.' }

Add-Type -Path (Join-Path $PSScriptRoot 'GpuMetrics.cs') -ReferencedAssemblies 'System.dll', 'System.Core.dll'
function New-EngineReading([uint32]$processId, [string]$luid, [uint32]$physical, [uint32]$engine, $percent) {
    $reading = [MapBench.GpuEngines+Observation]::new()
    $reading.Pid = $processId
    $reading.Luid = $luid
    $reading.PhysicalAdapter = $physical
    $reading.Engine = $engine
    $reading.UtilizationPercent = $percent
    return $reading
}

$adapterA = $selected.luid
$adapterB = $sameModel.luid
$engines = @(
    (New-EngineReading 10 $adapterA 0 0 12.5), (New-EngineReading 20 $adapterA 0 0 22.5),
    (New-EngineReading 10 $adapterA 0 1 28), (New-EngineReading 10 $adapterA 1 0 29),
    (New-EngineReading 10 $adapterB 0 0 0)
)
$load = [MapBench.GpuEngines]::BusiestByAdapter($engines)
if ($load[$adapterA] -ne 35 -or !$load.ContainsKey($adapterB) -or $load[$adapterB] -ne 0) {
    throw 'Engine utilization must sum PIDs on each physical engine and select the busiest, retaining valid zero.'
}
$engines[0].UtilizationPercent = 90
if ([MapBench.GpuEngines]::BusiestByAdapter($engines)[$adapterA] -ne 100) { throw 'GPU utilization exceeded 100%.' }
$engineUnavailable = New-EngineReading 10 $adapterA 0 2 $null
$load = [MapBench.GpuEngines]::BusiestByAdapter($engines + $engineUnavailable)
if ($load.ContainsKey($adapterA) -or !$load.ContainsKey($adapterB)) {
    throw 'Invalid GPU samples must remain unavailable on the affected adapter only.'
}
if ([MapBench.GpuEngines]::BusiestByAdapter($engines + $engines[0]).ContainsKey($adapterA)) {
    throw 'Duplicated PDH contexts must not inflate utilization.'
}
if ([MapBench.GpuEngines]::BusiestByAdapter(@()).Count -ne 0) { throw 'An empty sample supplied a false zero.' }

Write-Output 'PASS exact GPU lookup, mixed and missing evidence, renderer precedence, Chrome switches, scoped Java preferences, and attributed 3D engine utilization.'
