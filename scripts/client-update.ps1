[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][ValidateSet('Check','Download')][string]$Action,
    [Parameter(Mandatory)][string]$Output,
    [string]$Release,
    [string]$Destination,
    [string]$CancelFile
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
. (Join-Path $PSScriptRoot 'panel-url.ps1')
$utf8 = [Text.UTF8Encoding]::new($false)
$zipLimit = [long]64GB

function Fail-Update([string]$Code) {
    $failure = [InvalidOperationException]::new($Code)
    $failure.Data['UpdateCode'] = $Code
    throw $failure
}

function Read-JsonFile([string]$Path) {
    [IO.File]::ReadAllText($Path, $utf8) | ConvertFrom-Json
}

function Split-Version([string]$Value) {
    if ($Value.Length -gt 64 -or $Value -cnotmatch '^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$') {
        Fail-Update 'invalid_release'
    }
    @{ Core=@($Matches[1],$Matches[2],$Matches[3]); Pre=$Matches[4] }
}

function Compare-Part([string]$Left,[string]$Right) {
    $ln = $Left -cmatch '^[0-9]+$'
    $rn = $Right -cmatch '^[0-9]+$'
    if ($ln -and $rn) {
        $Left = $Left.TrimStart('0')
        $Right = $Right.TrimStart('0')
        if ($Left.Length -ne $Right.Length) { return $Left.Length.CompareTo($Right.Length) }
    } elseif ($ln -ne $rn) {
        if ($ln) { return -1 }
        return 1
    }
    return [string]::CompareOrdinal($Left,$Right)
}

function Compare-Version([string]$Remote,[string]$Local) {
    $a = Split-Version $Remote
    $b = Split-Version $Local
    for ($i=0; $i -lt 3; $i++) {
        $cmp = Compare-Part $a.Core[$i] $b.Core[$i]
        if ($cmp -ne 0) { return $cmp }
    }
    if (!$a.Pre -or !$b.Pre) {
        if ($a.Pre) { return -1 }
        if ($b.Pre) { return 1 }
        return 0
    }
    $av, $bv = $a.Pre.Split('.'), $b.Pre.Split('.')
    for ($i=0; $i -lt [Math]::Min($av.Count,$bv.Count); $i++) {
        $cmp = Compare-Part $av[$i] $bv[$i]
        if ($cmp -ne 0) { return $cmp }
    }
    return $av.Count.CompareTo($bv.Count)
}

function Get-Offer($Client,[uri]$Panel,[string]$BundleId) {
    $endpoint = 'api/release'
    $downloadPath = 'download'
    if ($BundleId) {
        $endpoint += '?bundle=' + $BundleId
        $downloadPath += '/' + $BundleId
    }
    $response = $Client.GetAsync([uri]::new($Panel,$endpoint)).GetAwaiter().GetResult()
    try {
        if (-not $response.IsSuccessStatusCode) { Fail-Update 'connection_failed' }
        $info = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    } finally { $response.Dispose() }
    if ($BundleId) {
        if ($info -isnot [pscustomobject]) { Fail-Update 'invalid_release' }
        # Older panels can return the Full release for this query.
        if ($null -eq $info.PSObject.Properties['bundleId']) { return $null }
        if ($info.bundleId -isnot [string] -or $info.bundleId -cne $BundleId -or
            $null -eq $info.PSObject.Properties['bundle'] -or
            $null -eq $info.PSObject.Properties['sourceSha256']) { Fail-Update 'invalid_release' }
        if ($null -eq $info.bundle) {
            if ($null -ne $info.sourceSha256) { Fail-Update 'invalid_release' }
            return $null
        }
        if ($info.bundle -isnot [pscustomobject]) { Fail-Update 'invalid_release' }
    }
    if (!$info.bundle) { return $null }
    $bundle = $info.bundle
    if ($bundle.sha256 -isnot [string] -or $bundle.sha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
        ($BundleId -and $bundle.bytes -isnot [int] -and $bundle.bytes -isnot [long]) -or
        $bundle.bytes -isnot [ValueType] -or [long]$bundle.bytes -ne $bundle.bytes -or
        $bundle.bytes -le 0 -or $bundle.bytes -gt $zipLimit) { Fail-Update 'invalid_release' }
    $route = $downloadPath + '?sha256=' + $bundle.sha256
    if ($bundle.url -isnot [string] -or $bundle.url -cne $route) { Fail-Update 'invalid_release' }
    $null = Split-Version $bundle.version
    $sourceHash = $info.sourceSha256
    if (!$BundleId -and !$sourceHash) { $sourceHash = $bundle.sha256 }
    if ($sourceHash -isnot [string] -or $sourceHash -cnotmatch '\A[a-f0-9]{64}\z') { Fail-Update 'invalid_release' }
    $offer = [ordered]@{status='available'; version=$bundle.version; name=('benchmark-studio-' + $bundle.version + '.zip')
        bytes=[long]$bundle.bytes; sha256=$bundle.sha256; sourceSha256=$sourceHash; url=[uri]::new($Panel,$route).AbsoluteUri}
    if ($BundleId) {
        $offer['bundleId'] = $BundleId
        $offer.name = 'benchmark-studio-' + $bundle.version + '-' + $BundleId + '.zip'
    }
    return $offer
}

function Test-UpdateAvailable($Offer,[uri]$Panel,$Marker) {
    $installed = Read-JsonFile (Join-Path $Root 'package.json')
    $cmp = Compare-Version $Offer.version $installed.application
    if ($cmp -ne 0) { return $cmp -gt 0 }
    if ($Marker) {
        $sourceHash = $Marker.sourceSha256
        if ($sourceHash -isnot [string] -or $sourceHash -cnotmatch '\A[a-f0-9]{64}\z') { Fail-Update 'invalid_release' }
        return $sourceHash -cne $Offer.sourceSha256
    }
    # A standalone client has no publisher marker. Remember the first release we see
    # for this endpoint/version so later catalog-only revisions can still be offered.
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { $key = [BitConverter]::ToString($hasher.ComputeHash($utf8.GetBytes($Panel.AbsoluteUri + '|' + $installed.application))).Replace('-','') }
    finally { $hasher.Dispose() }
    $directory = Join-Path $Root 'data/update'
    [void][IO.Directory]::CreateDirectory($directory)
    $baseline = Join-Path $directory ($key + '.sha256')
    if (![IO.File]::Exists($baseline)) {
        $stage = Join-Path $directory ([guid]::NewGuid().ToString('N') + '.tmp')
        try {
            [IO.File]::WriteAllText($stage,$Offer.sourceSha256,$utf8)
            try { [IO.File]::Move($stage,$baseline) } catch [IO.IOException] { if (![IO.File]::Exists($baseline)) { throw } }
        } finally { if ([IO.File]::Exists($stage)) { [IO.File]::Delete($stage) } }
    }
    return [IO.File]::ReadAllText($baseline).Trim() -cne $Offer.sourceSha256
}

function Assert-NotCancelled {
    if ($CancelFile -and [IO.File]::Exists($CancelFile)) { Fail-Update 'cancelled' }
}

function Save-Update($Client,$Offer) {
    if (!$Destination -or !$Release) { Fail-Update 'save_failed' }
    $selected = Read-JsonFile $Release
    if ($selected.sha256 -cne $Offer.sha256 -or $selected.url -cne $Offer.url -or $selected.bytes -ne $Offer.bytes -or
        $selected.bundleId -cne $Offer.bundleId -or ($Offer.bundleId -and $selected.sourceSha256 -cne $Offer.sourceSha256)) {
        Fail-Update 'release_changed'
    }
    $path = [IO.Path]::GetFullPath($Destination)
    if ([IO.Path]::GetExtension($path) -ine '.zip') { Fail-Update 'save_failed' }
    if ([IO.File]::Exists($path)) { Fail-Update 'destination_exists' }
    Assert-NotCancelled
    $hasher = [Security.Cryptography.SHA256]::Create()
    $volume = [IO.Path]::GetPathRoot($path)
    $keyBytes = $utf8.GetBytes($path.ToUpperInvariant() + '|' + $Offer.url + '|' + $Offer.sha256)
    $key = [BitConverter]::ToString($hasher.ComputeHash($keyBytes)).Replace('-','').ToLowerInvariant()
    $stage = Join-Path ([IO.Path]::GetDirectoryName($path)) ('.studio-' + $key + '.part')
    $lock = $null
    $outStream = $null
    $discard = $false
    try {
        foreach ($file in @($stage, ($stage + '.lock'))) {
            if ([IO.File]::Exists($file) -and ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint)) {
                Fail-Update 'save_failed'
            }
        }
        $lock = [IO.FileStream]::new(($stage + '.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,
            [IO.FileShare]::None,4096,[IO.FileOptions]::DeleteOnClose)
        if ([IO.File]::Exists($path)) { Fail-Update 'destination_exists' }
        $outStream = [IO.File]::Open($stage,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        if ($outStream.Length -gt $Offer.bytes) { $outStream.SetLength(0) }
        $etag = '"' + $Offer.sha256 + '"'
        while ($outStream.Length -lt $Offer.bytes) {
            $offset = $outStream.Length
            if ($volume -match '^[A-Za-z]:\\$' -and
                [IO.DriveInfo]::new($volume).AvailableFreeSpace -lt ($Offer.bytes - $offset)) { Fail-Update 'insufficient_space' }
            $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get,[uri]$Offer.url)
            $response = $null
            try {
                if ($offset) {
                    $request.Headers.Range = [Net.Http.Headers.RangeHeaderValue]::new([long]$offset,$null)
                    [void]$request.Headers.TryAddWithoutValidation('If-Range',$etag)
                }
                $response = $Client.SendAsync($request,[Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
                $status = [int]$response.StatusCode
                if ($status -eq 404) { Fail-Update 'release_changed' }
                if ($status -eq 416 -and $offset) { $outStream.SetLength(0); continue }
                if ($status -eq 206) {
                    $range = $response.Content.Headers.ContentRange
                    if (!$offset -or !$range -or $range.Unit -ine 'bytes' -or $range.From -ne $offset -or
                        $range.To -ne ($Offer.bytes - 1) -or $range.Length -ne $Offer.bytes -or
                        [string]$response.Headers.ETag -cne $etag) { Fail-Update 'integrity_failed' }
                } elseif ($status -eq 200) {
                    $outStream.SetLength(0)
                    $offset = [long]0
                } else { Fail-Update 'connection_failed' }
                if ($response.Content.Headers.ContentLength -ne ($Offer.bytes - $offset)) { Fail-Update 'integrity_failed' }
                $outStream.Position = $offset
                $inputStream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
                $buf = New-Object byte[] (1MB)
                while ($true) {
                    Assert-NotCancelled
                    $task = $inputStream.ReadAsync($buf,0,$buf.Length)
                    $idle = [Diagnostics.Stopwatch]::StartNew()
                    while (!$task.Wait(250)) {
                        Assert-NotCancelled
                        if ($idle.Elapsed.TotalSeconds -ge 30) { Fail-Update 'connection_failed' }
                    }
                    $length = $task.GetAwaiter().GetResult()
                    if (!$length) { break }
                    if ($outStream.Position + $length -gt $Offer.bytes) { Fail-Update 'integrity_failed' }
                    $outStream.Write($buf,0,$length)
                }
                if ($outStream.Length -ne $Offer.bytes) { Fail-Update 'connection_failed' }
            } finally {
                if ($response) { $response.Dispose() }
                $request.Dispose()
            }
        }
        $outStream.Flush($true)
        $outStream.Position = 0
        $digest = [BitConverter]::ToString($hasher.ComputeHash($outStream)).Replace('-','').ToLowerInvariant()
        if ($digest -cne $Offer.sha256) { Fail-Update 'integrity_failed' }
        Assert-NotCancelled
        $outStream.Dispose()
        $outStream = $null
        [IO.File]::Move($stage,$path)
        return $path
    } catch {
        $discard = $_.Exception.Data['UpdateCode'] -in @('integrity_failed','cancelled')
        throw
    } finally {
        if ($outStream) { $outStream.Dispose() }
        $hasher.Dispose()
        if ($lock) {
            try { if ($discard -and [IO.File]::Exists($stage)) { [IO.File]::Delete($stage) } }
            finally { $lock.Dispose() }
        }
    }
}

$client = $null
try {
    if ([IO.File]::Exists((Join-Path $Root 'studio-benchmark-period.json'))) {
        Fail-Update 'sprint_pinned'
    }
    $panel = Read-PanelUrl $Root
    $panel = [uri]($panel.GetLeftPart([UriPartial]::Path).TrimEnd('/') + '/')
    $marker = $null
    $bundleId = $null
    $markerPath = Join-Path $Root 'studio-release.json'
    if ([IO.File]::Exists($markerPath)) {
        try { $marker = Read-JsonFile $markerPath } catch { Fail-Update 'invalid_release' }
        if ($marker -isnot [pscustomobject]) { Fail-Update 'invalid_release' }
        if ($marker.PSObject.Properties['bundleId']) {
            $bundleId = $marker.bundleId
            if ($bundleId -isnot [string] -or $bundleId.Length -gt 64 -or
                $bundleId -cnotmatch '\A[a-z0-9]+(?:-[a-z0-9]+)*\z' -or
                $marker.sourceSha256 -isnot [string] -or $marker.sourceSha256 -cnotmatch '\A[a-f0-9]{64}\z') {
                Fail-Update 'invalid_release'
            }
        }
    }
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(10)
    $client.MaxResponseContentBufferSize = 65536
    $offer = Get-Offer $client $panel $bundleId
    if ($Action -eq 'Download') {
        if (!$offer) { Fail-Update 'release_changed' }
        $value = @{status='downloaded'; path=(Save-Update $client $offer); sha256=$offer.sha256; version=$offer.version}
    } elseif ($offer -and (Test-UpdateAvailable $offer $panel $marker)) {
        $value = $offer
    } else { $value = @{status='up_to_date'} }
} catch {
    $code = $_.Exception.Data['UpdateCode']
    if (!$code) { $code = if ($_.Exception -is [IO.IOException]) { 'save_failed' } else { 'connection_failed' } }
    $value = if ($code -eq 'cancelled') { @{status='cancelled'} } else { @{status='error'; code=$code} }
} finally { if ($client) { $client.Dispose() } }
$temporary = $Output + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
try {
    [IO.File]::WriteAllText($temporary,($value | ConvertTo-Json -Compress),$utf8)
    [IO.File]::Move($temporary,$Output)
} finally { if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
