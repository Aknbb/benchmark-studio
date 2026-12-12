$ErrorActionPreference = 'Stop'
$measurement = Join-Path (Split-Path -Parent $PSScriptRoot) 'measure.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($measurement, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$function = $ast.Find({
    param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Read-MemoryModules'
}, $false)
if (-not $function) { throw 'Read-MemoryModules was not found.' }
. ([scriptblock]::Create($function.Extent.Text))

function Get-CimInstance {
    [CmdletBinding()]
    param([string]$ClassName, [string[]]$Property, [int]$OperationTimeoutSec)
    if ($ClassName -ne 'Win32_PhysicalMemory' -or ($Property -join ',') -ne 'Capacity,ConfiguredClockSpeed') {
        throw 'Unexpected CIM query.'
    }
    if ($queryFails) { throw 'Access denied.' }
    $fixture
}

function Confirm-Inventory($fixture, [bool]$queryFails, $expectedReason, [int]$expectedCount) {
    $result = @{ environment = @{ memoryModules = @(); memoryModulesReason = 'memory_module_inventory_unavailable' } }
    Read-MemoryModules
    if ($result.environment.memoryModulesReason -ne $expectedReason -or
            $result.environment.memoryModules.Count -ne $expectedCount) {
        throw "Unexpected memory inventory state. Expected count $expectedCount and reason '$expectedReason'."
    }
    $result.environment.memoryModules
}

$modules = @(Confirm-Inventory @(
    [pscustomobject]@{ Capacity = 8589934592; ConfiguredClockSpeed = 2667; SerialNumber = 'must-not-be-reported' }
    [pscustomobject]@{ Capacity = 17179869184; ConfiguredClockSpeed = 3200 }
) $false $null 2)
if ($modules[0].capacityBytes -ne 8589934592 -or $modules[0].configuredSpeedMHz -ne 2667 -or
        $modules[0].Count -ne 2 -or $modules[1].configuredSpeedMHz -ne 3200) {
    throw 'Module sizes and speeds must be preserved individually without identifiers.'
}

$missing = Confirm-Inventory @([pscustomobject]@{ Capacity = 8589934592; ConfiguredClockSpeed = 0 }) $false 'memory_module_data_incomplete' 1
if ($null -ne $missing.configuredSpeedMHz -or $missing.capacityBytes -ne 8589934592) {
    throw 'An unknown configured speed must remain null.'
}
[void](Confirm-Inventory @() $false 'memory_modules_not_reported' 0)
[void](Confirm-Inventory @() $true 'memory_module_inventory_unavailable' 0)
Write-Output 'Memory module inventory passed all four cases.'
