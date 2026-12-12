function Resolve-PanelUrl([string]$Address) {
    $uri = $null
    if (-not $Address -or $Address -match '\s' -or
        -not [Uri]::TryCreate($Address, [UriKind]::Absolute, [ref]$uri) -or
        -not $uri.Host -or $uri.UserInfo -or
        $uri.Scheme -notin @('http', 'https')) {
        throw 'Enter an HTTP or HTTPS dashboard address with a host and optional path.'
    }
    return $uri
}

function Get-PanelPreferencePath([string]$Root) {
    $location = [IO.Path]::GetFullPath($Root).TrimEnd('\','/').ToUpperInvariant()
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $key = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($location))).Replace('-','') }
    finally { $sha.Dispose() }
    $directory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MapBench/panels'
    return (Join-Path $directory ($key + '.url'))
}

function Read-PreferredPanelUrl([string]$Root) {
    $path = Get-PanelPreferencePath $Root
    if ([IO.File]::Exists($path)) { return Resolve-PanelUrl ([IO.File]::ReadAllText($path).Trim()) }
}

function Write-StudioLocalSetting([string]$Path, [byte[]]$Bytes) {
    $directory = [IO.Path]::GetDirectoryName($Path)
    [void][IO.Directory]::CreateDirectory($directory)
    $temporary = Join-Path $directory ([guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllBytes($temporary,$Bytes)
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary,$Path,[NullString]::Value) }
        else { [IO.File]::Move($temporary,$Path) }
    } finally { [IO.File]::Delete($temporary) }
}

function Read-PanelUrl([string]$Root) {
    $preferred = Read-PreferredPanelUrl $Root
    if ($preferred) { return $preferred }
    $path = Join-Path $Root 'panel.url'
    $lines = @(if ([IO.File]::Exists($path)) {
        [IO.File]::ReadAllLines($path) | ForEach-Object Trim | Where-Object { $_ -and -not $_.StartsWith('#') }
    })
    if (-not $lines.Count) {
        throw 'Set the dashboard address in panel.url next to benchmark-studio.exe.'
    }
    if ($lines.Count -ne 1) { throw 'Enter one dashboard URL in panel.url.' }
    return Resolve-PanelUrl $lines[0]
}

function Get-MachineUploadUri([uri]$Panel) {
    if ($Panel.Query -or $Panel.Fragment) { throw 'The dashboard URL must not contain a query or fragment.' }
    return [uri]($Panel.GetLeftPart([UriPartial]::Path).TrimEnd('/') + '/api/machine-upload')
}

function Resolve-MachineUploadUri([string]$Root) {
    $preferred = Read-PreferredPanelUrl $Root
    if ($preferred) { return Get-MachineUploadUri $preferred }
    $configFile = Join-Path $Root 'upload.json'
    if ([IO.File]::Exists($configFile)) {
        $config = Get-Content -Raw -Encoding UTF8 -LiteralPath $configFile | ConvertFrom-Json -ErrorAction Stop
        $url = Resolve-PanelUrl $config.url
        if ($url.Query -or $url.Fragment) { throw 'The machine upload URL must not contain a query or fragment.' }
        return $url
    }
    return Get-MachineUploadUri (Read-PanelUrl $Root)
}

function Get-UploadPanelAddress([uri]$UploadUri) {
    $suffix = '/api/machine-upload'
    $upload = $UploadUri.AbsoluteUri
    if ($upload.EndsWith($suffix,[StringComparison]::Ordinal)) {
        return $upload.Substring(0,$upload.Length - $suffix.Length) + '/'
    }
}

function Get-UploadDestination([uri]$UploadUri) {
    $panel = Get-UploadPanelAddress $UploadUri
    if ($panel) { return $panel }
    return $UploadUri.AbsoluteUri
}
