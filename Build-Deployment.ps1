param([string]$Version = 'dev', [string]$SourceRef = 'HEAD', [switch]$Installer, [switch]$InstallerOnly)
$ErrorActionPreference = 'Stop'
if ($InstallerOnly -and -not $Installer) { throw 'InstallerOnly requires Installer.' }
. (Join-Path $PSScriptRoot 'Node-Modules.ps1')
. (Join-Path $PSScriptRoot 'Build-Steps.ps1')

# The payload ships the packed libraries in place of the build's packages.
function Use-PackedModules([string]$stage) {
    $package = Join-Path $stage 'jev-use'
    Remove-NodeModules $package
    Rename-Item -LiteralPath (Join-Path $package 'packed_modules') -NewName 'node_modules'
    & node (Join-Path $package 'pack-modules.mjs') --check
    if ($LASTEXITCODE -ne 0) { throw 'Packed libraries do not work.' }
    & (Join-Path $stage 'Test-Runtime.ps1')
}

# Licence texts of the bundled tools, kept after the first download.
function Copy-Licence([string]$url, [string]$name, [string]$cache, [string]$destination) {
    $kept = Join-Path $cache $name
    if (-not (Test-Path -LiteralPath $kept)) {
        $part = "$kept." + [guid]::NewGuid().ToString('N')
        Invoke-WebRequest $url -UseBasicParsing -OutFile $part
        Move-Item -LiteralPath $part -Destination $kept -Force
    }
    Copy-Item -LiteralPath $kept -Destination $destination
}

function Build-Installer([string]$stage, [string]$outputDir, [string]$Version) {
    $phase = [Diagnostics.Stopwatch]::StartNew()
    $iscc = Join-Path $PSScriptRoot 'dist\inno-compiler\ISCC.exe'
    if (-not (Test-Path -LiteralPath $iscc)) { $iscc = (Get-Command ISCC.exe -ErrorAction Stop).Source }
    & $iscc /Q "/DPayloadDir=$stage" "/DOutputDir=$outputDir" "/DVersion=$Version" (Join-Path $stage 'installer\Nexus.iss')
    if ($LASTEXITCODE -ne 0) { throw 'Installer build failed.' }
    Get-FileHash -LiteralPath (Join-Path $outputDir "Nexus-Harness-Setup-$Version-windows-x64.exe") -Algorithm SHA256
    Write-Host ('Installer compile: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
}

$phase = [Diagnostics.Stopwatch]::StartNew()
$total = [Diagnostics.Stopwatch]::StartNew()
$native = @(); $assets = @()
if ($Version -notmatch '^[A-Za-z0-9.-]+$') { throw 'Invalid version label.' }
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stageRoot = Join-Path $env:TEMP ('harness-bundle-' + [guid]::NewGuid())
$stage = Join-Path $stageRoot 'shared-computer-use'
New-Item -ItemType Directory -Path $stageRoot -Force | Out-Null
$archive = Join-Path $stageRoot 'source.zip'
& git -C $PSScriptRoot archive --format=zip --output=$archive $SourceRef
if ($LASTEXITCODE -ne 0) { throw 'Source archive failed.' }
[IO.Compression.ZipFile]::ExtractToDirectory($archive, $stage)
try {
# The .NET programs do not depend on the Node packages, so both are built and tested at the same time.
$native = @(Start-BuildStep 'Setup publish and self-tests' (Join-Path $stage 'Publish-Setup.ps1') @('-PayloadDir', $stage))
if ($Installer) { $native += Start-BuildStep 'Desktop publish' (Join-Path $stage 'Publish-Desktop.ps1') @('-PayloadDir', $stage) }
$runtime = Join-Path $stage 'runtime'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
Restore-NodeModules (Join-Path $stage 'jev-use')
Write-Host ('Source staging and dependency restore: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
$phase.Restart()
$assets = @(
    Start-BuildStep 'Monitor assets' 'node.exe' @((Join-Path $stage 'monitor-ui\build.mjs'))
    Start-BuildStep 'Compiled MCP server' 'node.exe' @((Join-Path $stage 'jev-use\build-server.mjs'))
    Start-BuildStep 'Packed libraries' 'node.exe' @((Join-Path $stage 'jev-use\pack-modules.mjs'))
)
# The Windows CI baseline is also the redistributable Node runtime.
$nodeVersion = 'v22.22.0'
$nodeAsset = "node-$nodeVersion-win-x64.zip"
# Download once and keep the verified archive; the checksum is re-checked on every use.
$cache = Join-Path $env:LOCALAPPDATA 'NexusBuildCache'
New-Item -ItemType Directory -Path $cache -Force | Out-Null
$nodeZip = Join-Path $cache $nodeAsset
$expectedFile = Join-Path $cache "$nodeAsset.sha256"
if (-not (Test-Path -LiteralPath $nodeZip) -or -not (Test-Path -LiteralPath $expectedFile)) {
    Invoke-WebRequest "https://nodejs.org/dist/$nodeVersion/$nodeAsset" -UseBasicParsing -OutFile $nodeZip
    $sums = (Invoke-WebRequest "https://nodejs.org/dist/$nodeVersion/SHASUMS256.txt" -UseBasicParsing).Content
    Set-Content -LiteralPath $expectedFile -Value ((($sums -split "`n" | Where-Object { $_.Trim().EndsWith(" $nodeAsset") }) -split '\s+')[0]) -Encoding ASCII
}
$expected = (Get-Content -LiteralPath $expectedFile -Raw).Trim()
if (-not $expected -or (Get-FileHash -LiteralPath $nodeZip -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { Remove-Item -LiteralPath $nodeZip, $expectedFile -Force; throw 'Node checksum mismatch.' }
$nodeArchive = [IO.Compression.ZipFile]::OpenRead($nodeZip)
try {
    $entryRoot = "node-$nodeVersion-win-x64"
    [IO.Compression.ZipFileExtensions]::ExtractToFile($nodeArchive.GetEntry("$entryRoot/node.exe"), (Join-Path $runtime 'node.exe'))
    [IO.Compression.ZipFileExtensions]::ExtractToFile($nodeArchive.GetEntry("$entryRoot/LICENSE"), (Join-Path $runtime 'NODE-LICENSE'))
} finally { $nodeArchive.Dispose() }
Copy-Licence 'https://raw.githubusercontent.com/skyllc-ai/UltraFastFileSearch/v0.6.47/LICENSES/MPL-2.0.txt' 'UFFS-MPL-2.0-v0.6.47.txt' $cache (Join-Path $runtime 'UFFS-MPL-2.0.txt')
Copy-Licence 'https://raw.githubusercontent.com/BurntSushi/ripgrep/15.1.0/LICENSE-MIT' 'RIPGREP-LICENSE-MIT-15.1.0' $cache (Join-Path $runtime 'RIPGREP-LICENSE-MIT')
$driver = (Get-Command cua-driver -ErrorAction Stop).Source
foreach ($path in @($driver, (Join-Path (Split-Path $driver) 'cua-driver-uia.exe'))) {
    if (Test-Path -LiteralPath $path) { [IO.File]::Copy($path, (Join-Path $runtime (Split-Path $path -Leaf))) }
}
foreach ($name in 'uffs','uffsd','uffs-broker','rg') {
    $alias = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\$name.exe"
    $path = if (Test-Path -LiteralPath $alias) { $alias } else { (Get-Command $name -ErrorAction Stop).Source }
    [IO.File]::Copy($path, (Join-Path $runtime "$name.exe"))
}
$lock = (Get-FileHash -LiteralPath (Join-Path $stage 'jev-use\package-lock.json') -Algorithm SHA256).Hash
Set-Content -LiteralPath (Join-Path $stage '.bundled-lock.sha256') -Value $lock -Encoding ASCII
Set-Content -LiteralPath (Join-Path $stage 'VERSION') -Value $Version -Encoding ASCII
$manifest = Get-ChildItem -LiteralPath $runtime -File | ForEach-Object {
    [pscustomobject]@{name=$_.Name;sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}
}
$manifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runtime 'SHA256.json') -Encoding UTF8
$env:PATH = $runtime + ';' + $env:PATH
& (Join-Path $stage 'Test-Package.ps1')
Wait-BuildStep $assets
Use-PackedModules $stage
Write-Host ('Runtime staging and validation: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
$phase.Restart()
Wait-BuildStep $native
Write-Host ('Waited for the .NET programs: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
& node (Join-Path $stage 'payload-manifest.mjs') $stage
if ($LASTEXITCODE -ne 0) { throw 'Payload manifest failed.' }
$phase.Restart()
$outputDir = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
if (-not $InstallerOnly) {
    $output = Join-Path $outputDir "shared-computer-use-$Version-windows-x64.zip"
    if (Test-Path -LiteralPath $output) { throw 'Output archive exists; choose a fresh version label.' }
    $sevenZip = Get-Command 7z.exe -ErrorAction SilentlyContinue
    if (-not $sevenZip) {
        $installedSevenZip = Join-Path $env:ProgramFiles '7-Zip\7z.exe'
        $sevenZip = Get-Command $installedSevenZip -ErrorAction SilentlyContinue
    }
    if ($sevenZip) {
        Push-Location $stageRoot
        try {
            & $sevenZip.Source a -tzip -mx=1 -bd -bso0 $output 'shared-computer-use'
            if ($LASTEXITCODE -ne 0) { throw 'Deployment archive creation failed.' }
        } finally { Pop-Location }
    } else {
        [IO.Compression.ZipFile]::CreateFromDirectory($stage,$output,[IO.Compression.CompressionLevel]::Fastest,$true)
    }
    Get-Item -LiteralPath $output | Select-Object FullName,Length
    Get-FileHash -LiteralPath $output -Algorithm SHA256
    Write-Host ('Deployment ZIP: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
}
if ($Installer) { Build-Installer $stage $outputDir $Version }
Write-Host ('Build total: {0:N1}s' -f $total.Elapsed.TotalSeconds)
} finally {
    # Unlink the shared packages first, so that deleting the stage cannot reach them.
    foreach ($step in $native + $assets) { if ($step -and -not $step.Process.HasExited) { & taskkill.exe /PID $step.Process.Id /T /F | Out-Null } }
    Remove-NodeModules (Join-Path $stage 'jev-use')
    Remove-Item -LiteralPath $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
}
