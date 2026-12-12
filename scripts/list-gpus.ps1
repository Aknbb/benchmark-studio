param([switch]$InventoryOnly)

$ErrorActionPreference = 'Stop'
try {
    if (-not ('MapBench.GpuAdapter' -as [type])) {
        Add-Type -Path (Join-Path $PSScriptRoot 'native\GpuMetrics.cs') -ReferencedAssemblies 'System.dll', 'System.Core.dll'
    }
    $adapters = @(
        [MapBench.GpuAdapter]::List() | ForEach-Object {
            [ordered]@{name = $_.Name; pnpId = $_.HardwareId; luid = $_.Luid; integrated = $_.Integrated}
        }
    )
    if ($InventoryOnly) { return $adapters }
    $json = ConvertTo-Json -InputObject $adapters -Compress
    $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($json + "`n")
    $output = [Console]::OpenStandardOutput()
    $output.Write($bytes, 0, $bytes.Length)
    $output.Flush()
} catch {
    if ($InventoryOnly) { throw }
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
