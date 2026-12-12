function Resolve-ResultSuitePath([string]$Root, [string]$Archive) {
    if (-not $Archive) { return }
    $results = [IO.Path]::GetFullPath((Join-Path $Root 'results'))
    $prefix = $results + [IO.Path]::DirectorySeparatorChar
    $path = [IO.Path]::GetFullPath($Archive)
    if (-not $path.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { return }

    $relative = $path.Substring($prefix.Length).Replace('\','/')
    $uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
    $session = '[0-9]{4}-[0-9]{2}-[0-9]{2}/[0-9]{6}Z-(?<session>' + $uuid + ')/'
    if ($relative -cnotmatch ('^(?:' + $session + ')?(?<id>' + $uuid + ')\.benchmark-suite\.zip$')) { return }
    $id = $Matches.id
    if ($Matches.session -and $Matches.session -cne $id) { return }

    $locations = @($results)
    if ($Matches.session) {
        $directory = [IO.Path]::GetDirectoryName($path)
        $locations += @([IO.Path]::GetDirectoryName($directory),$directory)
    }
    foreach ($location in ($locations + $path)) {
        $item = Get-Item -LiteralPath $location -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
    }
    return @{ Id=$id; Name=[IO.Path]::GetFileName($path); Path=$path; RelativePath=$relative }
}

function Read-ResultZipEntry($Entry,[int]$Limit) {
    if (-not $Entry -or $Entry.Length -le 0 -or $Entry.Length -gt $Limit) {
        throw [IO.InvalidDataException]::new('Invalid ZIP entry length.')
    }
    $buffer = [byte[]]::new([int]$Entry.Length)
    $stream = $Entry.Open()
    try {
        for ($offset = 0; $offset -lt $buffer.Length; $offset += $read) {
            $read = $stream.Read($buffer,$offset,[Math]::Min(1MB,$buffer.Length - $offset))
            if (-not $read) { throw [IO.InvalidDataException]::new('Incomplete ZIP entry.') }
        }
        if ($stream.ReadByte() -ne -1) { throw [IO.InvalidDataException]::new('Unexpected ZIP entry size.') }
    } finally { $stream.Dispose() }
    return ,$buffer
}

function Read-ResultSuiteMetadata([string]$Root,[string]$Archive) {
    $path = Resolve-ResultSuitePath $Root $Archive
    if (-not $path) { return }
    $file = $zip = $null
    $count = $null
    $utf8 = [Text.UTF8Encoding]::new($false,$true)
    try {
        $file = [IO.File]::OpenRead($path.Path)
        if ($file.Length -gt 256MB) { return }
        $zip = [IO.Compression.ZipArchive]::new($file,[IO.Compression.ZipArchiveMode]::Read,$true)
        $header = ConvertFrom-Json ($utf8.GetString((Read-ResultZipEntry ($zip.GetEntry('suite.json')) 4096))) -ErrorAction Stop
        if ($header.schemaVersion -ne 1 -or $header.suiteId -cne $path.Id -or
            ($header.count -isnot [int] -and $header.count -isnot [long]) -or $header.count -lt 1 -or
            $header.count -gt 4096 -or $zip.Entries.Count -ne $header.count + 1) { return }
        $owner = $header.PSObject.Properties | Where-Object Name -CEQ 'applicationId' | Select-Object -First 1
        $applicationId = $owner.Value
        if ($owner -and ($applicationId -isnot [string] -or $applicationId -cnotmatch '^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}\z')) { return }
        $count = [int]$header.count
        $targets = [Collections.Specialized.OrderedDictionary]::new([StringComparer]::Ordinal)
        $scenarios = [Collections.Specialized.OrderedDictionary]::new([StringComparer]::Ordinal)
        $slots = [Collections.Generic.HashSet[int]]::new()
        $standalone = $true
        $entryBytes = 0L
        $metadataBytes = 0L
        foreach ($entry in $zip.Entries) {
            if ($entry.FullName -ceq 'suite.json') { continue }
            $entryBytes += $entry.Length
            if ($entry.FullName -cnotmatch '^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.benchmark\.zip\z' -or
                $entryBytes -gt 256MB) {
                throw [IO.InvalidDataException]::new('Invalid measurement archive.')
            }
            $runId = $Matches[1]
            $bytes = Read-ResultZipEntry $entry (72MB + 6144)
            $memory = [IO.MemoryStream]::new($bytes,$false)
            try {
                $member = [IO.Compression.ZipArchive]::new($memory,[IO.Compression.ZipArchiveMode]::Read,$true)
                try {
                    $resultEntry = $member.GetEntry('result.json')
                    $metadataBytes += $resultEntry.Length
                    if ($metadataBytes -gt 64MB) { throw [IO.InvalidDataException]::new('Suite metadata is too large.') }
                    $json = Read-ResultZipEntry $resultEntry 8MB
                    $result = ConvertFrom-Json ($utf8.GetString($json)) -ErrorAction Stop
                } finally { $member.Dispose() }
            } finally { $memory.Dispose() }
            $suite = $result.benchmarkSuite
            if ($result.PSObject.Properties['benchmarkPeriod']) { $standalone = $false }
            $resultOwner = $result.PSObject.Properties | Where-Object Name -CEQ 'applicationId' | Select-Object -First 1
            if ($result.runId -cne $runId -or $suite.id -cne $path.Id -or $suite.count -ne $count -or
                [bool]$resultOwner -ne [bool]$owner -or
                ($resultOwner -and ($resultOwner.Value -isnot [string] -or $resultOwner.Value -cne $applicationId -or
                    $result.target.id -cne $applicationId)) -or
                ($suite.index -isnot [int] -and $suite.index -isnot [long]) -or $suite.index -lt 1 -or
                $suite.index -gt $count -or -not $slots.Add([int]$suite.index)) {
                throw [IO.InvalidDataException]::new('Unrelated or duplicate benchmark measurement.')
            }
            foreach ($item in @(@{Value=$result.target; Items=$targets},@{Value=$result.scenario; Items=$scenarios})) {
                $id = $item.Value.id
                $version = $item.Value.version
                if ($id -isnot [string] -or $id -cnotmatch '^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}\z' -or
                    $version -isnot [string] -or $version -cnotmatch '^[A-Za-z0-9._+-]{1,80}\z') {
                    throw [IO.InvalidDataException]::new('Invalid catalog entry in measurement.')
                }
                $item.Items["$id/$version"] = [pscustomobject]@{id=$id;version=$version}
            }
        }
        if ($slots.Count -eq $count) {
            return [pscustomobject]@{Count=$count;Targets=@($targets.Values);Scenarios=@($scenarios.Values);
                ApplicationId=$applicationId;ScopeVerified=$true;Standalone=$standalone}
        }
    } catch {
        # Queue discovery and submission still use the archive's existing validation path.
        if ($count) { return [pscustomobject]@{Count=$count;Targets=@();Scenarios=@()} }
    } finally {
        if ($zip) { $zip.Dispose() }
        if ($file) { $file.Dispose() }
    }
}
