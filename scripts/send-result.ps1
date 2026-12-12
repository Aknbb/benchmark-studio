[CmdletBinding(DefaultParameterSetName='Send')]
param(
    [Parameter(ParameterSetName='Register',Mandatory)]
    [Parameter(ParameterSetName='RegisterPipe',Mandatory)]
    [Parameter(ParameterSetName='Pair',Mandatory)]
    [Parameter(ParameterSetName='Send',Mandatory)]
    [string]$Root,
    [Parameter(ParameterSetName='Send',Mandatory)][string]$File,
    [Parameter(ParameterSetName='Register',Mandatory)][string]$RegisterTokenFile,
    [Parameter(ParameterSetName='RegisterPipe',Mandatory)][switch]$RegisterTokenFromStdin,
    [Parameter(ParameterSetName='Pair',Mandatory)][switch]$PairCodeFromStdin,
    [Parameter(ParameterSetName='Pair')][string]$PanelAddress,
    [Parameter(ParameterSetName='Library',Mandatory)][switch]$Library
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security, System.Net.Http, System.IO.Compression
. (Join-Path $PSScriptRoot 'panel-url.ps1')
$uploadZipLimit = 256MB

function New-UploadError([string]$Code, [long]$RetryAfterSeconds = 0) {
    $exception = [InvalidOperationException]::new($Code)
    $exception.Data['UploadCode'] = $Code
    if ($RetryAfterSeconds -gt 0 -and $RetryAfterSeconds -le 31536000) {
        $exception.Data['RetryAfterSeconds'] = $RetryAfterSeconds
    }
    return $exception
}

function Get-MachineUpload([string]$PackageRoot) {
    try {
        return Get-MachineUploadConfig (Resolve-MachineUploadUri $PackageRoot)
    } catch { throw (New-UploadError 'upload_configuration_invalid') }
}

function Get-MachineUploadConfig([uri]$Url) {
    if ($url.Query -or $url.Fragment) { throw 'The machine upload URL must not contain a query or fragment.' }
    $encoding = [Text.Encoding]::UTF8
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $key = [BitConverter]::ToString($sha.ComputeHash($encoding.GetBytes($url.AbsoluteUri))).Replace('-','') }
    finally { $sha.Dispose() }
    # Keep registrations from earlier clients usable.
    $dir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MapBench/credentials'
    return @{
        Url = $url
        Directory = $dir
        Path = Join-Path $dir ($key + '.bin')
        PendingPath = Join-Path $dir ($key + '.pending.bin')
        Entropy = $encoding.GetBytes($url.AbsoluteUri)
        Scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    }
}

function Invoke-WithMachineCredentialLock($Config, [scriptblock]$Action) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    try { $sid = $identity.User.Value } finally { $identity.Dispose() }
    $key = [IO.Path]::GetFileNameWithoutExtension($Config.Path)
    $mutex = [Threading.Mutex]::new($false,('Global\BenchmarkStudio-Credential-{0}-{1}' -f $sid,$key))
    $owned = $false
    try {
        try { $owned = $mutex.WaitOne(20000) } catch [Threading.AbandonedMutexException] { $owned = $true }
        if (-not $owned) { throw (New-UploadError 'machine_credential_busy') }
        & $Action
    } finally {
        if ($owned) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Write-MachineToken($Config, [string]$Path, [string]$Token) {
    if ($Token -cnotmatch '^mbm_[A-Za-z0-9_-]{43}$') { throw (New-UploadError 'machine_credential_invalid') }
    $plain = [Text.Encoding]::UTF8.GetBytes($Token)
    try {
        $encrypted = [Security.Cryptography.ProtectedData]::Protect($plain,$Config.Entropy,$Config.Scope)
        Write-StudioLocalSetting $Path $encrypted
    } finally { [Array]::Clear($plain,0,$plain.Length) }
}

function Save-MachineToken($Config, [string]$Token) {
    Invoke-WithMachineCredentialLock $Config {
        Write-MachineToken $Config $Config.Path $Token
        [IO.File]::Delete($Config.PendingPath)
    }
}

function Get-MachineInstallationId($Config) {
    $path = $Config.Path + '.installation-id'
    try { $id = [IO.File]::ReadAllText($path) }
    catch [IO.FileNotFoundException] { $id = $null }
    catch [IO.DirectoryNotFoundException] { $id = $null }
    catch { throw (New-UploadError 'machine_credential_unreadable') }
    if ($null -eq $id) {
        $id = [Guid]::NewGuid().ToString('D')
        try { Write-StudioLocalSetting $path ([Text.Encoding]::ASCII.GetBytes($id)) }
        catch { throw (New-UploadError 'machine_credential_save_failed') }
    }
    if ($id -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') {
        throw (New-UploadError 'machine_credential_unreadable')
    }
    return $id
}

function Read-MachineToken($Config, [string]$Path) {
    try { $encrypted = [IO.File]::ReadAllBytes($Path) }
    catch [IO.FileNotFoundException] { return }
    catch [IO.DirectoryNotFoundException] { return }
    catch { throw (New-UploadError 'machine_credential_unreadable') }
    try {
        $plain = [Security.Cryptography.ProtectedData]::Unprotect($encrypted,$Config.Entropy,$Config.Scope)
        try { $token = [Text.Encoding]::UTF8.GetString($plain) }
        finally { [Array]::Clear($plain,0,$plain.Length) }
        if ($token -cnotmatch '^mbm_[A-Za-z0-9_-]{43}$') { throw (New-UploadError 'machine_credential_invalid') }
        return $token
    } catch { throw (New-UploadError 'machine_credential_unreadable') }
}

function New-MachineToken {
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = [byte[]]::new(32)
    try {
        $random.GetBytes($bytes)
        return 'mbm_' + [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
    } finally {
        [Array]::Clear($bytes,0,$bytes.Length)
        $random.Dispose()
    }
}

function New-UploadClient {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromMinutes(5)
    $client.MaxResponseContentBufferSize = 32768
    return ,$client
}

function Get-SuitePublication($Client,[uri]$Panel,[string]$SuiteId,[int]$Count) {
    $reply = $Client.GetAsync([uri]::new($Panel,"api/suites/$SuiteId/publication")).GetAwaiter().GetResult()
    try {
        if (-not $reply.IsSuccessStatusCode) { throw (New-UploadError 'publication_unavailable') }
        $status = $reply.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json -ErrorAction Stop
        $published = $status.publishedCount
        if (($published -isnot [int] -and $published -isnot [long]) -or $published -lt 0 -or $published -gt $Count) {
            throw (New-UploadError 'unexpected_response')
        }
        return [int]$published
    } finally { $reply.Dispose() }
}

function Invoke-UploadRequest($Client, [uri]$Uri, [hashtable]$Headers, [Net.Http.HttpContent]$Content, [int[]]$SuccessStatuses) {
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post,$Uri)
    try {
        $request.Content = $Content
        foreach ($key in $Headers.Keys) { [void]$request.Headers.TryAddWithoutValidation($key,[string]$Headers[$key]) }
        try { $reply = $Client.SendAsync($request).GetAwaiter().GetResult() }
        catch { throw (New-UploadError 'connection_failed') }
        try {
            if ($reply.Content.Headers.ContentLength -gt 32768) { throw (New-UploadError 'unexpected_response') }
            $raw = $reply.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            $json = try { ConvertFrom-Json $raw -ErrorAction Stop } catch { $null }
            if (-not $reply.IsSuccessStatusCode) {
                $code = if ($json.code -cmatch '^[a-z0-9_]{1,64}$') { $json.code } else { 'server_rejected' }
                $seconds = 0
                if ([int]$reply.StatusCode -eq 429 -and $code -ceq 'upload_cooldown') {
                    $wait = $json.retryAfterSeconds
                    if (($wait -is [int] -or $wait -is [long]) -and $wait -gt 0 -and $wait -le 31536000) { $seconds = $wait }
                    elseif ($reply.Headers.RetryAfter.Delta) { $seconds = $reply.Headers.RetryAfter.Delta.TotalSeconds }
                    elseif ($reply.Headers.RetryAfter.Date) {
                        $seconds = [Math]::Ceiling(($reply.Headers.RetryAfter.Date - [DateTimeOffset]::UtcNow).TotalSeconds)
                    }
                }
                $requestError = New-UploadError $code $seconds
                $requestError.Data['HttpStatus'] = [int]$reply.StatusCode
                throw $requestError
            }
            if (-not $json -or ($SuccessStatuses -and [int]$reply.StatusCode -notin $SuccessStatuses)) {
                throw (New-UploadError 'unexpected_response')
            }
            return $json
        } finally { $reply.Dispose() }
    } finally { $request.Dispose() }
}

function Invoke-MachineEnrollmentRequest($Client,[uri]$Endpoint,[hashtable]$Payload) {
    $json = $Payload | ConvertTo-Json -Compress
    $body = [Net.Http.StringContent]::new($json,[Text.Encoding]::UTF8,'application/json')
    try { Invoke-UploadRequest $Client $Endpoint @{} $body @(200,201) }
    finally { $body.Dispose() }
}

function Get-MachineUploadToken($Config) {
    Invoke-WithMachineCredentialLock $Config {
        $registered = Read-MachineToken $Config $Config.Path
        if ($registered) { return $registered }
        $panelAddress = Get-UploadPanelAddress $Config.Url
        if (-not $panelAddress) {
            throw (New-UploadError 'machine_enrollment_invalid_url')
        }
        $endpoint = [uri]($panelAddress + 'api/machine-enrollment')
        $pending = Read-MachineToken $Config $Config.PendingPath
        if (-not $pending) {
            $pending = New-MachineToken
            try { Write-MachineToken $Config $Config.PendingPath $pending }
            catch { throw (New-UploadError 'machine_credential_save_failed') }
        }
        $client = New-UploadClient
        $client.Timeout = [TimeSpan]::FromSeconds(15)
        try {
            $payload = @{name=[Environment]::MachineName;token=$pending;installationId=(Get-MachineInstallationId $Config)}
            try {
                try { $result = Invoke-MachineEnrollmentRequest $client $endpoint $payload }
                catch {
                    if ($_.Exception.Data['HttpStatus'] -ne 400 -or
                        $_.Exception.Data['UploadCode'] -cne 'invalid_machine_enrollment') { throw }
                    # Older panels only accept the workstation name and token.
                    $payload.Remove('installationId')
                    $result = Invoke-MachineEnrollmentRequest $client $endpoint $payload
                }
            }
            catch {
                $failure = $_.Exception
                if ($failure.Data['HttpStatus'] -eq 404 -or $failure.Data['UploadCode'] -ceq 'machine_enrollment_unavailable') {
                    $failure = New-UploadError 'machine_enrollment_unavailable'
                }
                throw $failure
            }
            if ($result.id -isnot [string] -or $result.id -cnotmatch '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$') {
                throw (New-UploadError 'unexpected_response')
            }
            try { [IO.File]::Move($Config.PendingPath,$Config.Path) }
            catch { throw (New-UploadError 'machine_credential_save_failed') }
            return $pending
        } finally { $client.Dispose() }
    }
}

function Register-MachinePairing([string]$PackageRoot, [string]$Address, [string]$Code) {
    if ($Code -cnotmatch '^mbp_[A-Za-z0-9_-]{43}$') { throw (New-UploadError 'pairing_code_invalid') }
    try { $panel = if ($Address) { Resolve-PanelUrl $Address } else { Read-PanelUrl $PackageRoot } }
    catch { throw (New-UploadError 'upload_configuration_invalid') }
    if ($panel.Query -or $panel.Fragment) { throw (New-UploadError 'upload_configuration_invalid') }
    $base = $panel.GetLeftPart([UriPartial]::Path).TrimEnd('/')
    $endpoint = [uri]($base + '/api/machine-pairing/redeem')
    $client = New-UploadClient
    $client.Timeout = [TimeSpan]::FromSeconds(15)
    try {
        $body = [Net.Http.StringContent]::new((@{code=$Code} | ConvertTo-Json -Compress),[Text.Encoding]::UTF8,'application/json')
        try { $result = Invoke-UploadRequest $client $endpoint @{} $body }
        finally { $body.Dispose() }
        if ($result.token -cnotmatch '^mbm_[A-Za-z0-9_-]{43}$') { throw (New-UploadError 'unexpected_response') }
        $machine = Get-MachineUploadConfig (Get-MachineUploadUri $panel)
        try {
            Save-MachineToken $machine $result.token
            $setting = [Text.Encoding]::UTF8.GetBytes($base + "/`n")
            Write-StudioLocalSetting (Get-PanelPreferencePath $PackageRoot) $setting
        } catch { throw (New-UploadError 'pairing_save_failed') }
        return $machine
    } finally { $client.Dispose() }
}

function Send-ResultArchive($Client,$Machine,[string]$Archive) {
    $stream = [IO.File]::Open($Archive,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try {
        if ($stream.Length -gt $uploadZipLimit) { throw (New-UploadError 'too_large') }
        if ($Archive -inotmatch '\.benchmark-suite\.zip$' -and (Test-SuiteMember $stream)) {
            throw (New-UploadError 'suite_archive_required')
        }
        $headers = @{Authorization = 'Bearer ' + (Get-MachineUploadToken $Machine)}
        $body = [Net.Http.StreamContent]::new($stream)
        try {
            $body.Headers.ContentType = [Net.Http.Headers.MediaTypeHeaderValue]::new('application/zip')
            $body.Headers.ContentLength = $stream.Length
            $receipt = Invoke-UploadRequest $Client $Machine.Url $headers $body
            if ($receipt.id -cnotmatch '^[0-9a-f-]{36}$') { throw (New-UploadError 'unexpected_response') }
            if ($Archive -imatch '\.benchmark-suite\.zip$' -and
                (($receipt.count -isnot [int] -and $receipt.count -isnot [long]) -or $receipt.count -lt 1 -or $receipt.count -gt 4096)) {
                throw (New-UploadError 'unexpected_response')
            }
            return $receipt
        } finally { $body.Dispose() }
    } finally { $stream.Dispose() }
}

function Test-SuiteMember([IO.Stream]$Stream) {
    $zip = $null
    try {
        $zip = [IO.Compression.ZipArchive]::new($Stream,[IO.Compression.ZipArchiveMode]::Read,$true)
        if ($zip.GetEntry('suite.json')) { return $false }
        $entry = $zip.GetEntry('result.json')
        if (-not $entry -or $entry.Length -gt 8MB) { return $false }
        $reader = [IO.StreamReader]::new($entry.Open(),[Text.UTF8Encoding]::new($false,$true))
        try {
            $characters = [char[]]::new([int]$entry.Length + 1)
            $count = $reader.ReadBlock($characters,0,$characters.Length)
            if ($count -gt $entry.Length) { return $false }
            $result = ConvertFrom-Json -InputObject ([string]::new($characters,0,$count))
            return ($null -ne $result.benchmarkSuite)
        } finally { $reader.Dispose() }
    } catch {
        return $false
    } finally {
        if ($zip) { $zip.Dispose() }
        $Stream.Position = 0
    }
}

if ($Library) { return }
if ($PSCmdlet.ParameterSetName -eq 'Pair') {
    $code = ([string][Console]::ReadLine()).Trim()
    [void](Register-MachinePairing $Root $PanelAddress $code)
    Write-Output 'Machine credential registered for this Windows user.'
    return
}
if ($PSCmdlet.ParameterSetName -in 'Register','RegisterPipe') {
    $machine = Get-MachineUpload $Root
    $token = if ($RegisterTokenFromStdin) { [Console]::ReadLine() }
        else { [IO.File]::ReadAllText((Resolve-Path -LiteralPath $RegisterTokenFile)).Trim() }
    Save-MachineToken $machine $token
    Write-Output 'Machine credential registered for this Windows user.'
    return
}
$client = New-UploadClient
try {
    $machine = Get-MachineUpload $Root
    $receipt = Send-ResultArchive $client $machine $File
    if ($receipt.count) {
        Write-Output ("Server benchmark {0} ({1} measurements, duplicate {2})" -f $receipt.id,$receipt.count,$receipt.duplicate)
    } else { Write-Output ("Server run {0} (duplicate {1})" -f $receipt.id,$receipt.duplicate) }
} catch {
    $failure = $_.Exception
    $code = $failure.Data['UploadCode']
    $message = switch ($code) {
        'uploads_closed' { 'Uploads are paused. The result is saved locally. Contact your administrator.' }
        'outside_upload_window' { 'No submission window is open. The result is saved locally. Contact your administrator.' }
        'sprint_context_required' { 'Download the package for the benchmark period and run the benchmark again.' }
        'sprint_unknown' { 'The assigned benchmark period is unavailable on this dashboard.' }
        'sprint_package_mismatch' { 'The client package does not match the assigned benchmark period.' }
        'sprint_catalog_mismatch' { 'An application or scenario is outside the sprint package.' }
        'sprint_inputs_mismatch' { 'The measured application or test inputs changed from the sprint package.' }
        'sprint_not_started' { 'The assigned benchmark period has not started.' }
        'sprint_upload_expired' { 'The upload deadline for the assigned benchmark period has passed.' }
        'suite_archive_required' {
            'This ZIP contains one measurement from a benchmark. Submit the complete .benchmark-suite.zip. For an earlier complete run, use assemble-suite to create it.'
        }
        'too_large' { 'This ZIP exceeds the upload limit of 256 MiB. The package stays on this computer.' }
        'upload_timeout' { 'The upload timed out. The package is saved locally. Check the connection and try again.' }
        'upload_cooldown' {
            $seconds = $failure.Data['RetryAfterSeconds']
            if ($seconds) {
                $wait = [TimeSpan]::FromSeconds($seconds)
                $duration = @(
                    if ($wait.Days) { "$($wait.Days) d" }
                    if ($wait.Hours) { "$($wait.Hours) h" }
                    if ($wait.Minutes) { "$($wait.Minutes) min" }
                    if ($wait.Seconds) { "$($wait.Seconds) s" }
                ) -join ' '
                "Upload limit reached. Try again in $duration. The result is saved locally. Contact your administrator if you need to upload sooner."
            } else { 'Upload limit reached. The result is saved locally. Contact your administrator.' }
        }
        'connection_failed' { 'Could not reach the dashboard. The result is saved locally. Check the connection and try again.' }
        'machine_enrollment_unavailable' { 'Automatic registration is unavailable on this dashboard or network. Contact your administrator. The result is saved locally.' }
        'machine_enrollment_invalid_url' { 'Automatic registration requires a standard dashboard upload address. Check the configuration or ask your administrator for a machine token.' }
        'enrollment_conflict' { 'The dashboard could not authorize this workstation registration. Contact your administrator. The result is saved locally.' }
        'enrollment_rate_limited' { 'The dashboard is limiting new registrations. The result is saved locally. Try again later.' }
        'machine_credential_unreadable' { 'Windows could not read the saved upload credential. Ask your administrator to authorize this Windows user.' }
        'machine_credential_save_failed' { 'Windows could not save the upload credential. The result is saved locally. Try again.' }
        'machine_credential_busy' { 'Another send is registering this computer. The result is saved locally. Try again.' }
        'machine_authorization_required' { 'The dashboard rejected the saved upload credential. Ask your administrator to authorize this Windows user.' }
        'authorization_changed' { 'The dashboard rejected the saved upload credential. Ask your administrator to authorize this Windows user.' }
        'upload_configuration_invalid' { 'The dashboard upload address is invalid. Check the client configuration.' }
        default { $failure.Message }
    }
    throw $message
} finally { $client.Dispose() }
