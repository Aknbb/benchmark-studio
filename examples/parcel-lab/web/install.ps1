# Only the two ES modules used by the browser are served with the scene.
$ErrorActionPreference = 'Stop'
$modules = @{
    'three.core.js' = '613E370F76638FDEF83926642BF256DC9615684922DE1CE1F63A8583E5D78578'
    'three.module.js' = '104F56145899722094556490D787AAE0617CC2FC3382F31DF02D724EA1AEE341'
}
$vendor = Join-Path $PSScriptRoot 'vendor'
function Test-SceneModules([string]$Directory) {
    foreach ($name in $modules.Keys) {
        $path = Join-Path $Directory $name
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $false }
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash -ne $modules[$name]) { return $false }
    }
    return $true
}

if (Test-SceneModules $vendor) { return }
& pnpm --dir $PSScriptRoot install --frozen-lockfile --ignore-scripts
if ($LASTEXITCODE) { throw 'Unable to install the Parcel Sorter dependency.' }
$build = Join-Path $PSScriptRoot 'node_modules/three/build'
if (-not (Test-SceneModules $build)) { throw 'Three.js module hashes differ from the expected release.' }
[void](New-Item -ItemType Directory -Path $vendor -Force)
foreach ($name in $modules.Keys) {
    Copy-Item -LiteralPath (Join-Path $build $name) -Destination $vendor -Force
}
Write-Output 'Installed Three.js for Parcel Sorter.'
