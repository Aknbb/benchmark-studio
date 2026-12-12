param(
    [string] $OutputDirectory = (Join-Path $PSScriptRoot 'classes'),
    [string] $Javac = 'javac'
)

$ErrorActionPreference = 'Stop'
$output = [IO.Path]::GetFullPath($OutputDirectory)
[void][IO.Directory]::CreateDirectory($output)
$sources = @('ConveyorMonitor.java', 'ConveyorDrawing.java', 'WarehouseDrawing.java', 'ParcelScene.java', 'Java2DRenderer.java') |
    ForEach-Object { Join-Path $PSScriptRoot $_ }
& $Javac --release 11 -encoding UTF-8 -d $output @sources
if ($LASTEXITCODE -ne 0) { throw "javac exited with code $LASTEXITCODE" }
