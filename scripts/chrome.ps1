function Initialize-PortableChrome([string]$Root) {
    $runtime = Join-Path $Root 'runtime'
    $browser = Join-Path $runtime 'chrome'
    $executable = Join-Path $browser 'chrome.exe'
    $items = Get-Item -LiteralPath $Root, $runtime, $browser, $executable -ErrorAction Stop
    foreach ($item in $items) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'Chrome runtime paths must be ordinary local package files and directories.'
        }
    }
    if ($items[-1].PSIsContainer) { throw 'Expected the bundled chrome.exe file.' }

    # Chromium's Windows network service uses the lpacChromeInstallFiles capability.
    # A ZIP extraction does not reproduce the read/execute ACL stored by Chrome Setup.
    $capability = [Security.Principal.SecurityIdentifier]::new(
        'S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798')
    $rights = [Security.AccessControl.FileSystemRights]::ReadAndExecute
    $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
    $allow = [Security.AccessControl.AccessControlType]::Allow
    $accessOnly = [Security.AccessControl.AccessControlSections]::Access
    try {
        $acl = [IO.Directory]::GetAccessControl($browser, $accessOnly)
        $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
        $ready = $rules | Where-Object {
            $_.IdentityReference -eq $capability -and $_.AccessControlType -eq $allow -and
                ($_.FileSystemRights -band $rights) -eq $rights -and
                ($_.InheritanceFlags -band $inherit) -eq $inherit -and
                $_.PropagationFlags -eq [Security.AccessControl.PropagationFlags]::None
        }
        if (!$ready) {
            $link = Get-ChildItem -LiteralPath $browser -Recurse -Force -Attributes ReparsePoint -ErrorAction Stop |
                Select-Object -First 1
            if ($link) { throw 'A reparse point was found inside the bundled Chrome runtime.' }
            $rule = [Security.AccessControl.FileSystemAccessRule]::new(
                $capability, $rights, $inherit, [Security.AccessControl.PropagationFlags]::None, $allow)
            [void]$acl.AddAccessRule($rule)
            [IO.Directory]::SetAccessControl($browser, $acl)
        }
        $exeRules = [IO.File]::GetAccessControl($executable, $accessOnly).
            GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
        $canLaunch = $exeRules | Where-Object {
            $_.IdentityReference -eq $capability -and $_.AccessControlType -eq $allow -and
                ($_.FileSystemRights -band $rights) -eq $rights
        }
        if (!$canLaunch) { throw 'The bundled Chrome executable did not inherit the required access.' }
    } catch {
        throw ('Chrome AppContainer could not access the bundled browser. Extract this ZIP to a writable NTFS folder owned by your user. ' + $_.Exception.Message)
    }
    return $executable
}

function Initialize-BenchmarkChromeProfile([string]$Profile) {
    [void][IO.Directory]::CreateDirectory($Profile)
    $localState = Join-Path $Profile 'Local State'
    $settings = '{"performance_tuning":{"battery_saver_mode":{"state":0}}}'
    $bytes = [Text.Encoding]::UTF8.GetBytes($settings)
    $output = [IO.File]::Open($localState, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $output.Write($bytes, 0, $bytes.Length) }
    finally { $output.Dispose() }
}
