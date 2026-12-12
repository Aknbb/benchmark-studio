# Set up Parcel Lab locally. No system installation or administrator access required.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root 'runtime'
$vendor = Join-Path $root 'examples\parcel-lab\web\vendor'
$work = Join-Path $root ('.setup-' + [guid]::NewGuid().ToString('N'))
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'

function Get-FileDigest([string]$Path) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::OpenRead($Path)
        try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose() }
    } finally { $hash.Dispose() }
}

function Get-VerifiedDownload([string]$Url, [string]$Name, [string]$Expected) {
    $file = Join-Path $work $Name
    Write-Host "Downloading $Name ..."
    & $curl --fail --location --proto '=https' --proto-redir '=https' `
        --retry 2 --connect-timeout 30 --progress-bar --output $file $Url
    if ($LASTEXITCODE) { throw "Download failed for $Name. Check your connection and retry." }
    if ((Get-FileDigest $file) -ne $Expected) {
        throw "SHA-256 verification failed for $Name. No files from this download were installed."
    }
    return $file
}

function Install-Archive([string]$Url, [string]$Archive, [string]$Digest,
                         [string]$Folder, [string]$Destination, [string]$Entry) {
    if (Test-Path -LiteralPath (Join-Path $Destination $Entry) -PathType Leaf) { return }
    if (Test-Path -LiteralPath $Destination) {
        throw "Incomplete runtime at $Destination. Extract the Windows ZIP into a new folder."
    }
    $file = Get-VerifiedDownload $Url $Archive $Digest
    Write-Host "Extracting $Archive ..."
    $temp = Join-Path $work ($Archive + '.contents')
    [IO.Compression.ZipFile]::ExtractToDirectory($file, $temp)
    $source = Join-Path $temp $Folder
    if (-not (Test-Path -LiteralPath (Join-Path $source $Entry) -PathType Leaf)) {
        throw "Missing $Entry in $Archive."
    }
    [IO.Directory]::Move($source, $Destination)
}

function Install-File([string]$Url, [string]$Folder, [string]$Name, [string]$Digest) {
    $path = Join-Path $Folder $Name
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        if ((Get-FileDigest $path) -ne $Digest) {
            throw "Unexpected contents at $path. Extract a new copy of the Windows ZIP."
        }
        return
    }
    $file = Get-VerifiedDownload $Url $Name $Digest
    [void][IO.Directory]::CreateDirectory($Folder)
    [IO.File]::Move($file, $path)
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
[void][IO.Directory]::CreateDirectory($work)
try {
    Install-Archive `
        'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_windows_hotspot_21.0.13.1_2.zip' `
        'temurin-jre.zip' 'E15EE1E54A5A3B38027A09CEDFA87BC3348D7DD3CE50866DD3D9671D7FFFC6C1' `
        'jdk-21.0.13.1+2-jre' $runtime 'bin\javaw.exe'

    Install-Archive `
        'https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.59/win64/chrome-win64.zip' `
        'chrome-win64.zip' '111C3B64DDE36B711AF2B676D7A36ED224F7DE9CCE7F59690B272E5809B7716D' `
        'chrome-win64' (Join-Path $runtime 'chrome') 'chrome.exe'

    $base = 'https://cdn.jsdelivr.net/npm/three@0.187.0/build'
    Install-File "$base/three.core.js" $vendor 'three.core.js' `
        '613E370F76638FDEF83926642BF256DC9615684922DE1CE1F63A8583E5D78578'
    Install-File "$base/three.module.js" $vendor 'three.module.js' `
        '104F56145899722094556490D787AAE0617CC2FC3382F31DF02D724EA1AEE341'

    Install-File 'https://github.com/GameTechDev/PresentMon/releases/download/v2.6.0/PresentMon-2.6.0-x64.exe' `
        (Join-Path $root 'tools\PresentMon') 'PresentMon.exe' `
        'B2A706BC6AD475749E3B7E3409263AA1E6906D45BDCF993F6DBC0F660188F1AF'
    Write-Host 'Parcel Lab runtimes are ready.'
} finally {
    $scratch = Get-Item -LiteralPath $work -Force
    if ($scratch.Parent.FullName -eq $root -and $scratch.Name -match '^\.setup-[a-f0-9]{32}$' -and
        -not ($scratch.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $scratch.FullName -Recurse -Force
    }
}
