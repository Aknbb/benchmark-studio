param(
    [string] $Scene = (Join-Path $PSScriptRoot '../scenes/java-routing.json'),
    [string] $Java = 'java'
)

$ErrorActionPreference = 'Stop'
$classes = Join-Path $PSScriptRoot 'classes'
if (-not (Test-Path -LiteralPath (Join-Path $classes 'ConveyorMonitor.class') -PathType Leaf)) {
    throw 'Compile Conveyor Monitor first with build.ps1.'
}
$file = (Resolve-Path -LiteralPath $Scene).ProviderPath
& $Java '-Dsun.java2d.d3d=false' '-Dsun.java2d.opengl=true' -cp $classes ConveyorMonitor $file
if ($LASTEXITCODE -ne 0) { throw "java exited with code $LASTEXITCODE" }
