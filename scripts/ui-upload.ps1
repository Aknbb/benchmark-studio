param([Parameter(Mandatory)][string]$Root)
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false,$true)
$inputPipe = [IO.StreamReader]::new([Console]::OpenStandardInput(),$utf8,$true)
$outputPipe = [IO.StreamWriter]::new([Console]::OpenStandardOutput(),$utf8)
$outputPipe.AutoFlush = $true
$packageRoot = $Root
. (Join-Path $PSScriptRoot 'send-result.ps1') -Library
. (Join-Path $PSScriptRoot 'result-archive.ps1')
$Root = $packageRoot

function Write-TransferEvent([hashtable]$Event) {
    $outputPipe.WriteLine(($Event | ConvertTo-Json -Compress))
}

$client = $null
try {
    # StreamReader also consumes the preamble from a Process.StandardInput writer.
    $inputRecord = $inputPipe.ReadLine() | ConvertFrom-Json
    if ($inputRecord.mode -in @('testPanel','savePanel')) {
        try {
            $panel = Resolve-PanelUrl $inputRecord.address
            $address = Get-UploadPanelAddress (Get-MachineUploadUri $panel)
        } catch { throw (New-UploadError 'panel_address') }
        # Only the public session shape is checked. No upload credentials or results are sent.
        $handler = [Net.Http.HttpClientHandler]::new()
        $handler.AllowAutoRedirect = $false
        $handler.UseCookies = $false
        $client = [Net.Http.HttpClient]::new($handler)
        $client.Timeout = [TimeSpan]::FromSeconds(6)
        $client.MaxResponseContentBufferSize = 65536
        try {
            $response = $client.GetStringAsync($address + 'api/session').GetAwaiter().GetResult() | ConvertFrom-Json
            if ($response.modules -isnot [array] -or $response.passwordChangeRequired -isnot [bool]) {
                throw 'Unexpected session response'
            }
        } catch { throw (New-UploadError 'connection_failed') }
        if ($inputRecord.mode -ceq 'savePanel') {
            try { Write-StudioLocalSetting (Get-PanelPreferencePath $Root) $utf8.GetBytes($address) }
            catch { throw (New-UploadError 'panel_preference') }
        }
        Write-TransferEvent @{type='destination'; destination=$address}
        return
    }
    if ($inputRecord.mode -in @('panelState','resetPanel')) {
        $preference = Get-PanelPreferencePath $Root
        if ($inputRecord.mode -ceq 'resetPanel' -and [IO.File]::Exists($preference)) {
            try { [IO.File]::Delete($preference) }
            catch { throw (New-UploadError 'panel_preference') }
        }
        $address = ''
        try { $address = Get-UploadDestination (Resolve-MachineUploadUri $Root) } catch {}
        Write-TransferEvent @{type='panel'; destination=$address; overridden=[IO.File]::Exists($preference)}
        return
    }
    if ($inputRecord.mode -ceq 'publication') {
        $suiteId = $inputRecord.suite
        if ($suiteId -isnot [string] -or $suiteId -cnotmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') {
            throw (New-UploadError 'invalid_result_path')
        }
        $target = Get-UploadPanelAddress (Resolve-MachineUploadUri $Root)
        if (-not $target -or $target -cne $inputRecord.destination) {
            throw (New-UploadError 'upload_destination_changed')
        }
        $client = New-UploadClient
        $client.Timeout = [TimeSpan]::FromSeconds(8)
        try {
            $info = $client.GetStringAsync($target + "api/suites/$suiteId/publication?first=1").GetAwaiter().GetResult() | ConvertFrom-Json
        } catch { throw (New-UploadError 'publication_unavailable') }
        $n = $info.publishedCount
        if (($n -isnot [int] -and $n -isnot [long]) -or $n -lt 0 -or $n -gt 4096) { throw (New-UploadError 'unexpected_response') }
        Write-TransferEvent @{type='publication'; publishedCount=$n; firstPublishedRunId=$info.firstPublishedRunId}
        return
    }
    if ($inputRecord.mode -ceq 'destination') {
        $config = Get-MachineUpload $Root
        Write-TransferEvent @{type='destination'; destination=(Get-UploadDestination $config.Url)}
        return
    }
    $paths = @($inputRecord.paths)
    if (-not $paths.Count) { throw (New-UploadError 'no_packages') }
    if ($inputRecord.mode -and $inputRecord.mode -ne 'machine') {
        throw (New-UploadError 'invalid_submission_mode')
    }

    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $archives = @(foreach ($path in $paths) {
        if ($path -isnot [string]) { throw (New-UploadError 'invalid_result_path') }
        $archive = Resolve-ResultSuitePath $Root $path
        if (-not $archive -or -not $seen.Add($archive.Name)) { throw (New-UploadError 'invalid_result_path') }
        if (-not [IO.File]::Exists($archive.Path)) { throw (New-UploadError 'result_unreadable') }
        $archive
    })
    if ($inputRecord.pairingCode) {
        $machine = Register-MachinePairing $Root $inputRecord.panelAddress $inputRecord.pairingCode
        $inputRecord.pairingCode = $null
    } else { $machine = Get-MachineUpload $Root }
    $destination = Get-UploadDestination $machine.Url
    $panelAddress = Get-UploadPanelAddress $machine.Url
    if ($inputRecord.destination -and $inputRecord.destination -cne $destination) {
        throw (New-UploadError 'upload_destination_changed')
    }
    $client = New-UploadClient
    foreach ($archive in $archives) {
        $fullPath = $archive.Path
        try {
            $receipt = Send-ResultArchive $client $machine $fullPath
        } catch {
            $code = $_.Exception.Data['UploadCode']
            if ($code -ceq 'suite_archive_required') {
                Write-TransferEvent @{type = 'suiteRequired'; path = $fullPath}
                continue
            }
            if ($code -in 'upload_cooldown','outside_upload_window','sprint_context_required','sprint_unknown',
                'sprint_package_mismatch','sprint_catalog_mismatch','sprint_inputs_mismatch','sprint_not_started','sprint_upload_expired') {
                $event = @{type = 'rejected'; path = $fullPath; code = $code; destination = $destination}
                $seconds = $_.Exception.Data['RetryAfterSeconds']
                if ($seconds) { $event.retryAfterSeconds = $seconds }
                Write-TransferEvent $event
                continue
            }
            if ($code) { throw }
            throw (New-UploadError 'result_unreadable')
        }
        if ($receipt.id -cne $archive.Id) { throw (New-UploadError 'unexpected_response') }
        $count = if ($receipt.count) { $receipt.count } else { 1 }
        $published = $receipt.publishedCount
        if ($null -eq $published -and -not $receipt.duplicate) {
            # Older panels leave new machine uploads unpublished and do not return a count.
            $published = 0
        } elseif (($published -isnot [int] -and $published -isnot [long]) -or $published -lt 0 -or $published -gt $count) {
            $published = $null
        }
        $event = @{
            type = 'sent'
            path = $fullPath
            sprint = $receipt.sprintName
            sprintId = $receipt.sprintId
            panelAddress = $panelAddress
            destination = $destination
            duplicate = [bool]$receipt.duplicate
            count = $count
            publishedCount = $published
            firstPublishedRunId = $receipt.firstPublishedRunId
        }
        # The classic UI persists its own receipts. The Tauri client has no queue window.
        if ($inputRecord.saveReceipt -eq $true) {
            try {
                $folder = Join-Path $Root 'private/ui-submissions'
                $marker = Join-Path $folder ($archive.Name + '.sent')
                if (-not [IO.File]::Exists($marker)) {
                    $saved = $event.Clone()
                    $saved.Remove('path')
                    $saved.deliveredUtc = [DateTime]::UtcNow.ToString('o')
                    Write-StudioLocalSetting $marker ($utf8.GetBytes(($saved | ConvertTo-Json -Compress)))
                }
                $event.receiptSaved = $true
                [IO.File]::Delete((Join-Path $folder ($archive.Name + '.pending')))
            } catch { $event.receiptSaved = $false }
        }
        Write-TransferEvent $event
    }
} catch {
    $code = $_.Exception.Data['UploadCode']
    if (-not $code) { $code = 'submission_failed' }
    $event = @{type = 'error';code = $code}
    if ($_.Exception.Data['RetryAfterSeconds']) { $event.retryAfterSeconds = $_.Exception.Data['RetryAfterSeconds'] }
    $panelAddress = $_.Exception.Data['PanelAddress']
    if (-not $panelAddress -and $machine -and
        $code -in 'machine_authorization_required','authorization_changed','machine_credential_unreadable') {
        $panelAddress = Get-UploadPanelAddress $machine.Url
    }
    if ($panelAddress) { $event.panelAddress = $panelAddress }
    Write-TransferEvent $event
    exit 1
} finally {
    if ($client) { $client.Dispose() }
    $inputPipe.Dispose()
    $outputPipe.Dispose()
}
