param([ValidateSet('en','tr')][string]$Language = 'en', [guid]$RunId, [switch]$Measurements)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'panel-url.ps1')

# Keep the client's saved preference ahead of the packaged address. Do not
# expose the address, profile path or browser diagnostics to the web view.
try { $panel = Read-PanelUrl $root }
catch {
    if ([IO.File]::Exists((Get-PanelPreferencePath $root))) { exit 11 }
    exit 10
}

# Only the browser link carries a language. Keep the configured upload address unchanged.
$link = [UriBuilder]::new($panel)
$query = @($link.Query.TrimStart('?') -split '&' | Where-Object { $_ -and $_ -notmatch '^lang=' })
$link.Query = ($query + "lang=$Language") -join '&'
if ($Measurements) { $link.Fragment = 'measurements' }
if ($RunId -and $RunId -ne [guid]::Empty) {
    $link.Query = "lang=$Language&run=$RunId"
    $link.Fragment = 'measurements'
}
$panel = $link.Uri

if ([IO.File]::Exists((Join-Path $root 'runtime/chrome/chrome.exe'))) {
    . (Join-Path $PSScriptRoot 'chrome.ps1')
    $browser = Initialize-PortableChrome $root
    $profile = Join-Path $root 'private/panel-profile'
    [void][IO.Directory]::CreateDirectory($profile)
    $options = @("--user-data-dir=`"$profile`"", "--lang=$Language", '--no-first-run',
        '--no-default-browser-check', '--disable-background-networking',
        '--disable-background-mode', '--disable-component-update', '--disable-sync',
        '--new-window', $panel.AbsoluteUri)
    Start-Process -FilePath $browser -WorkingDirectory $root -ArgumentList $options -WindowStyle Normal
} else {
    Start-Process -FilePath $panel.AbsoluteUri -WindowStyle Normal
}
