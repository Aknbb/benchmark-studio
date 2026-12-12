[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    $triple = 'x86_64-pc-windows-gnu'
    pnpm install --frozen-lockfile --ignore-scripts
    if ($LASTEXITCODE) { throw 'Dependency install failed' }
    pnpm check
    if ($LASTEXITCODE) { throw 'Svelte check failed' }
    pnpm test
    if ($LASTEXITCODE) { throw 'Model tests failed' }
    pnpm build
    if ($LASTEXITCODE) { throw 'UI build failed' }
    $common = @('--locked','--release','--target',$triple,'--manifest-path','src-tauri/Cargo.toml')
    cargo +stable-x86_64-pc-windows-gnu build @common
    if ($LASTEXITCODE) { throw 'Desktop build failed' }
    $meta = cargo +stable-x86_64-pc-windows-gnu metadata --locked --offline --format-version 1 --manifest-path src-tauri/Cargo.toml --filter-platform $triple
    if ($LASTEXITCODE) { throw 'Cargo metadata unavailable' }
    $meta = $meta | ConvertFrom-Json
    $loader = $meta.packages | Where-Object { $_.name -eq 'webview2-com-sys' } | Select-Object -First 1
    $native = Join-Path (Split-Path -Parent $loader.manifest_path) 'x64'
    $release = Join-Path $meta.target_directory "$triple/release"
    $oldPath = $env:Path
    try {
        $env:Path = "$native;$oldPath"
        cargo +stable-x86_64-pc-windows-gnu test @common
        if ($LASTEXITCODE) { throw 'Bridge tests failed' }
    } finally { $env:Path = $oldPath }
    $out = Join-Path $PSScriptRoot 'dist-windows'
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $release 'benchmark-studio-desktop.exe') -Destination (Join-Path $out 'BenchmarkStudio.App.exe')
    Copy-Item -LiteralPath (Join-Path $native 'WebView2Loader.dll') -Destination $out
    $scripts = Join-Path $out 'scripts'
    New-Item -ItemType Directory -Path $scripts -Force | Out-Null
    Copy-Item -LiteralPath 'launch.ps1' -Destination (Join-Path $scripts 'ui.ps1')
    Copy-Item -LiteralPath '../scripts/open-dashboard.ps1','../scripts/panel-url.ps1' -Destination $scripts
    Copy-Item -LiteralPath '../scripts/ui-upload.ps1','../scripts/send-result.ps1','../scripts/result-archive.ps1' -Destination $scripts
    Get-FileHash -LiteralPath (Join-Path $out 'BenchmarkStudio.App.exe'),(Join-Path $out 'WebView2Loader.dll')
} finally { Pop-Location }
