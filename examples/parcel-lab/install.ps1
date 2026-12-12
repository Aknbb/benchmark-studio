param([string]$Javac = 'javac')

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$runner = Join-Path $root 'benchmark-studio.exe'
if (-not (Test-Path -LiteralPath $runner -PathType Leaf)) {
    throw 'Build Benchmark Studio and place benchmark-studio.exe at the package root first.'
}

& (Join-Path $PSScriptRoot 'web/install.ps1')
& (Join-Path $PSScriptRoot 'java/build.ps1') -Javac $Javac

foreach ($kind in 'targets', 'scenarios') {
    $manifests = Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot "manifests/$kind") -File -Filter '*.json'
    foreach ($manifest in $manifests) {
        $installed = Join-Path $root "schemas/catalog/$kind/$($manifest.Name)"
        if (Test-Path -LiteralPath $installed -PathType Leaf) {
            # Imports normalize whitespace and property order in the manifest.
            $expected = Get-Content -LiteralPath $manifest.FullName -Encoding UTF8 -Raw | ConvertFrom-Json
            $actual = Get-Content -LiteralPath $installed -Encoding UTF8 -Raw | ConvertFrom-Json
            if ($actual.id -cne $expected.id -or $actual.version -cne $expected.version) {
                throw "A different catalog entry already exists at $installed."
            }
            continue
        }
        & $runner import --root $root --file $manifest.FullName
        if ($LASTEXITCODE -ne 0) { throw "Could not install $($manifest.Name)." }
    }
}

$profile = Join-Path $root 'profiles/scenario-sets.json'
if (-not (Test-Path -LiteralPath $profile)) {
    [void](New-Item -ItemType Directory -Path (Split-Path -Parent $profile) -Force)
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'manifests/scenario-sets.json') -Destination $profile
}
Write-Output 'Installed Parcel Sorter, Conveyor Monitor, and the Parcel Lab scenarios.'
