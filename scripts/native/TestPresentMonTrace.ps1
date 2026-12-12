$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'presentmon.ps1')
Initialize-PresentMonTrace

$path = Join-Path ([IO.Path]::GetTempPath()) ('presentmon-test-' + [Guid]::NewGuid().ToString('N') + '.csv')
$header = 'Application,ProcessID,SwapChainAddress,CPUStartQPC,DisplayLatency,DisplayedTime'

function Read-Fixture([string[]]$Rows, [string]$HeaderLine = $header,
                      [long]$StartQpc = 1000, [long]$EndQpc = 2000, [long]$Frequency = 1000) {
    [IO.File]::WriteAllLines($path, @($HeaderLine) + $Rows)
    [MapBench.PresentMonTrace]::Read($path, 42, $StartQpc, $EndQpc, $Frequency)
}

function Assert-Equal($Actual, $Expected, [string]$Failure) {
    if ($Actual -ne $Expected) { throw "$Failure (expected '$Expected', got '$Actual')" }
}

try {
    $result = Read-Fixture @(
        'target.exe,42,0x0010,950,40,10',       # Before the measurement window.
        'target.exe,42,0x0010,980,20,16.7',     # CPU started before the first counted display.
        'target.exe,42,0x0010,990,10,16.7',     # Duplicate display timestamp.
        '"other, app.exe",100,0x0300,1040,2,16.7',
        'target.exe,42,0x0010,1010,6,16.7',
        'target.exe,42,0x0010,1020,NA,NA',      # Dropped frame.
        'target.exe,42,0x0010,1035,8,16.7',
        'target.exe,42,0x0030,1995,5,16.7'      # Display exactly at the excluded upper boundary.
    )
    Assert-Equal $result.Reason $null 'Valid trace rejected'
    Assert-Equal $result.SwapChain '0x10' 'Swap chain identity'
    Assert-Equal $result.Count 3 'Displayed transition count'
    Assert-Equal $result.Fps 3 'Count divided by full window'
    Assert-Equal $result.FrameTimeSampleCount 2 'Only adjacent in-window displays produce intervals'
    Assert-Equal $result.P50Ms 16 'Nearest-rank P50 display interval'
    Assert-Equal $result.P95Ms $null 'Sparse intervals do not yield P95'
    Assert-Equal $result.P99Ms $null 'Sparse intervals do not yield P99'

    $result = Read-Fixture @('target.exe,42,0x10,1000,0,16.7')
    Assert-Equal $result.Count 1 'Single displayed transition'
    Assert-Equal $result.FrameTimeSampleCount 0 'One transition has no interval'
    Assert-Equal $result.FrameMs.Length 1 'Single timestamp retained'
    Assert-Equal $result.FrameMs[0] 0 'First transition is at measurement origin'
    Assert-Equal $result.P50Ms $null 'One transition has no median'

    $qpc = 1000
    $ordered = @('target.exe,42,0x10,1000,0,1') + @(1..100 | ForEach-Object {
        $qpc += $_
        "target.exe,42,0x10,$qpc,0,1"
    })
    $result = Read-Fixture ($ordered | Select-Object -First 20) $header 1000 7000
    Assert-Equal $result.P95Ms $null 'Nineteen intervals do not resolve the P95 tail'
    $result = Read-Fixture ($ordered | Select-Object -First 21) $header 1000 7000
    Assert-Equal $result.P95Ms 19 'Nearest-rank P95 with twenty intervals'
    $result = Read-Fixture ($ordered | Select-Object -First 100) $header 1000 7000
    Assert-Equal $result.P99Ms $null 'Ninety-nine intervals do not resolve the P99 tail'
    [array]::Reverse($ordered)
    $result = Read-Fixture $ordered $header 1000 7000
    Assert-Equal $result.FrameTimeSampleCount 100 'A hundred in-window intervals'
    Assert-Equal $result.P50Ms 50 'Nearest-rank P50 with a hundred intervals'
    Assert-Equal $result.P95Ms 95 'Nearest-rank P95 with a hundred intervals'
    Assert-Equal $result.P99Ms 99 'Nearest-rank P99 with a hundred intervals'
    Assert-Equal $result.FrameMs.Length 101 'All 101 display transitions retained'
    Assert-Equal $result.FrameMs[100] 5050 'Last transition aligned to measurement origin'

    # At 24 MHz the same display QPC can reconstruct to adjacent ticks from rounded latency.
    $roundedDuplicates = @(
        'chrome.exe,42,0x10,24615999,16.0000,16.6667',
        'chrome.exe,42,0x10,24615998,16.0001,16.6667'
    )
    $result = Read-Fixture $roundedDuplicates $header 24000000 48000000 24000000
    Assert-Equal $result.Count 1 'Rounded copies of one display transition must be deduplicated'
    Assert-Equal $result.P50Ms $null 'Sub-quantum latency disagreement is not a display interval'
    $result = Read-Fixture ($roundedDuplicates + 'chrome.exe,42,0x10,24616002,16.0000,16.6667') `
        $header 24000000 48000000 24000000
    Assert-Equal $result.Count 2 'Deduplication must not move the anchor through successive rows'

    $absoluteHeader = "$header,DisplayTimeAbs"
    $result = Read-Fixture @(
        ($roundedDuplicates[0] + ',500.0000'),
        ($roundedDuplicates[1] + ',500.0000'),
        'chrome.exe,42,0x10,24615998,NA,NA,500.0000',
        'chrome.exe,42,0x10,25016000,16.0000,0.0000,516.6667',
        'chrome.exe,42,0x10,25016002,16.0000,16.6667,516.6668'
    ) $absoluteHeader 24000000 48000000 24000000
    Assert-Equal $result.Count 3 'Exact trace-relative times keep distinct events and merge duplicates'
    Assert-Equal $result.P50Ms 0.0001 'Exact trace-relative times determine the display intervals'

    $result = Read-Fixture @(
        'chrome.exe,42,0x10,980,1,16.7,1.0000',
        'chrome.exe,42,0x10,1200,NA,NA,220.0000'
    ) $absoluteHeader
    Assert-Equal $result.Reason 'presentmon_measurement_incomplete' 'Unlocated display must not become a measured zero'
    $result = Read-Fixture @(
        'chrome.exe,42,0x10,980,1,16.7,1.0000',
        'chrome.exe,42,0x10,1200,NA,NA,NA'
    ) $absoluteHeader
    Assert-Equal $result.Count 0 'Identified chain with explicit non-display evidence can show zero'
    $result = Read-Fixture @('chrome.exe,42,0x10,1200,2,16.7,NA') $absoluteHeader
    Assert-Equal $result.Reason 'presentmon_csv_invalid' 'Displayed row cannot lack its declared trace timestamp'
    $result = Read-Fixture @('chrome.exe,42,0x10,1200,2,16.7,-1.0000') $absoluteHeader
    Assert-Equal $result.Reason 'presentmon_csv_invalid' 'Trace-relative time cannot be negative'

    $result = Read-Fixture @('target.exe,42,0x10,980,1,16.7','target.exe,42,0x10,1200,NA,NA')
    Assert-Equal $result.Reason $null 'Known zero must be retained'
    Assert-Equal $result.Count 0 'Known zero count'
    Assert-Equal $result.Fps 0 'Known zero FPS'

    $result = Read-Fixture @('target.exe,42,0x10,1200,NA,NA')
    Assert-Equal $result.Reason 'presentmon_no_displayed_frames' 'Dropped-only unidentified stream is unavailable'

    $result = Read-Fixture @('target.exe,42,0x10,1000,0,16.7','target.exe,42,0x20,1200,2,16.7')
    Assert-Equal $result.Reason 'presentmon_swap_chain_ambiguous' 'Multiple displayed streams are ambiguous'

    $result = Read-Fixture @('target.exe,42,0x0,1000,0,16.7')
    Assert-Equal $result.Reason 'presentmon_swap_chain_unavailable' 'Unattributable chain cannot be accepted'

    $copyHeader = "$absoluteHeader,PresentRuntime,PresentMode"
    $first = 'javaw.exe,42,0x0,1000,2,16,202,Other,Composed: Copy with GPU GDI'
    $second = 'javaw.exe,42,0x0,1016,2,16,218,Other,Composed: Copy with GPU GDI'
    $result = Read-Fixture @($first, $second, $second) $copyHeader
    Assert-Equal $result.Reason 'presentmon_swap_chain_unavailable' 'Window verification is required'
    $result = [MapBench.PresentMonTrace]::ReadWindow($path, 42, 1000, 2000, 1000, $true)
    Assert-Equal $result.Count 2 'A verified Java2D window retains distinct display transitions'
    Assert-Equal $result.P50Ms 16 'The interval comes from display timestamps'
    Assert-Equal $result.SwapChain '0x0' 'Preserve the reported address'
    foreach ($bad in $second.Replace('Other','DXGI'), $second.Replace('Copy with GPU GDI','Flip')) {
        [IO.File]::WriteAllLines($path, @($copyHeader, $first, $bad))
        $result = [MapBench.PresentMonTrace]::ReadWindow($path, 42, 1000, 2000, 1000, $true)
        Assert-Equal $result.Reason 'presentmon_swap_chain_unavailable' 'Unexpected presentation mode'
    }
    [IO.File]::WriteAllLines($path, @($copyHeader, $first, $second.Replace('0x0','0x12')))
    $result = [MapBench.PresentMonTrace]::ReadWindow($path, 42, 1000, 2000, 1000, $true)
    Assert-Equal $result.Reason 'presentmon_swap_chain_ambiguous' 'Never merge a copy and a named chain'
    [IO.File]::WriteAllLines($path, @($copyHeader, $first.Replace('1000','970'), $second.Replace('2,16,218','NA,NA,NA')))
    $result = [MapBench.PresentMonTrace]::ReadWindow($path, 42, 1000, 2000, 1000, $true)
    Assert-Equal $result.Reason 'presentmon_no_displayed_frames' 'A copy needs an in-window transition'

    foreach ($invalid in 'NaN','Infinity','-1') {
        $result = Read-Fixture @("target.exe,42,0x10,1000,$invalid,16.7")
        Assert-Equal $result.Reason 'presentmon_csv_invalid' "Invalid display latency $invalid"
    }

    $result = Read-Fixture @('target.exe,42,0x10,1000,0')
    Assert-Equal $result.Reason 'presentmon_csv_invalid' 'Truncated row must fail'
    $result = Read-Fixture @('target.exe,42,0x10,1000,0,16.7') 'unknown,header'
    Assert-Equal $result.Reason 'presentmon_csv_invalid' 'Unexpected schema must fail'
    Write-Output 'PresentMon trace parser passed.'
} finally { [IO.File]::Delete($path) }
