param([string]$Version = 'dev', [string]$SourceRef = 'HEAD', [switch]$Installer, [switch]$InstallerOnly)
$ErrorActionPreference = 'Stop'
if ($InstallerOnly -and -not $Installer) { throw 'InstallerOnly requires Installer.' }
function Optimize-ProductionDependencies([string]$stage, [string]$lock) {
    # The compiled monitor has no dependency on the UI build toolchain.
    # Preserve tsx and its transitive runtime dependencies for the MCP launcher.
    Push-Location (Join-Path $stage 'jev-use')
    try {
        $before = @(Get-ChildItem node_modules -File -Recurse -Force)
        & npm.cmd prune --omit=dev --ignore-scripts --offline --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Production dependency pruning failed.' }
        $after = @(Get-ChildItem node_modules -File -Recurse -Force)
        Write-Host ('Production dependencies: {0} -> {1} files; {2:N1} -> {3:N1} MiB' -f $before.Count,$after.Count,(($before | Measure-Object Length -Sum).Sum/1MB),(($after | Measure-Object Length -Sum).Sum/1MB))
        if ((Get-FileHash package-lock.json -Algorithm SHA256).Hash -ne $lock) { throw 'Production pruning changed the locked dependency manifest.' }
    } finally { Pop-Location }
    & (Join-Path $stage 'Test-Runtime.ps1')
}

function Build-Installer([string]$stage, [string]$outputDir, [string]$Version) {
    $phase = [Diagnostics.Stopwatch]::StartNew()
    $iscc = Join-Path $PSScriptRoot 'dist\inno-compiler\ISCC.exe'
    if (-not (Test-Path -LiteralPath $iscc)) { $iscc = (Get-Command ISCC.exe -ErrorAction Stop).Source }
    $phase.Restart()
    & (Join-Path $stage 'Publish-Desktop.ps1') -PayloadDir $stage
    Write-Host ('Desktop publish: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
    $phase.Restart()
    $hashes = Join-Path (Split-Path $stage) 'nexus-payload-hashes.txt'
    Get-ChildItem -LiteralPath $stage -File -Recurse -Force | ForEach-Object {
        '{0}={1}' -f $_.FullName.Substring($stage.Length + 1), (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    } | Set-Content -LiteralPath $hashes -Encoding Unicode
    & $iscc /Q "/DPayloadDir=$stage" "/DPayloadHashes=$hashes" "/DOutputDir=$outputDir" "/DVersion=$Version" (Join-Path $stage 'installer\Nexus.iss')
    if ($LASTEXITCODE -ne 0) { throw 'Installer build failed.' }
    Get-FileHash -LiteralPath (Join-Path $outputDir "Nexus-Harness-Setup-$Version-windows-x64.exe") -Algorithm SHA256
    Write-Host ('Installer compile: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
}

$phase = [Diagnostics.Stopwatch]::StartNew()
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
$runtime = Join-Path $stage 'runtime'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
Push-Location (Join-Path $stage 'jev-use')
try {
    $env:NPM_CONFIG_CACHE = Join-Path $env:LOCALAPPDATA 'NexusBuildCache\npm'
    & npm.cmd ci --ignore-scripts --prefer-offline --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Dependency restore failed.' }
} finally { Pop-Location }
Write-Host ('Source staging and dependency restore: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
$phase.Restart()
& node (Join-Path $stage 'monitor-ui\build.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Monitor build failed.' }
Write-Host ('Monitor assets: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
$phase.Restart()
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
Invoke-WebRequest 'https://raw.githubusercontent.com/skyllc-ai/UltraFastFileSearch/v0.6.47/LICENSES/MPL-2.0.txt' -UseBasicParsing -OutFile (Join-Path $runtime 'UFFS-MPL-2.0.txt')
Invoke-WebRequest 'https://raw.githubusercontent.com/BurntSushi/ripgrep/15.1.0/LICENSE-MIT' -UseBasicParsing -OutFile (Join-Path $runtime 'RIPGREP-LICENSE-MIT')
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
Optimize-ProductionDependencies $stage $lock
Write-Host ('Runtime staging and validation: {0:N1}s' -f $phase.Elapsed.TotalSeconds)
$phase.Restart()
$setupPublish = Join-Path $stageRoot 'setup-publish'
& dotnet publish (Join-Path $stage 'installer\Nexus.Setup.csproj') --configuration Release --artifacts-path (Join-Path $stageRoot 'setup-artifacts') --output $setupPublish
if ($LASTEXITCODE -ne 0) { throw 'Installer backend publish failed.' }
$setupExe = Join-Path $setupPublish 'Nexus.Setup.exe'
& $setupExe self-test
if ($LASTEXITCODE -ne 0) { throw 'Installer backend self-test failed.' }
Copy-Item -LiteralPath $setupExe -Destination $stage
# The scheduled update must outlive Setup without opening a console window.
$updatePublish = Join-Path $stageRoot 'update-helper-publish'
& dotnet publish (Join-Path $stage 'installer\Nexus.Setup.csproj') --configuration Release --artifacts-path (Join-Path $stageRoot 'update-helper-artifacts') --output $updatePublish -p:OutputType=WinExe -p:AssemblyName=Nexus.UpdateHelper
if ($LASTEXITCODE -ne 0) { throw 'Windowless update helper publish failed.' }
$updateExe = Join-Path $updatePublish 'Nexus.UpdateHelper.exe'
$reader = [IO.BinaryReader]::new([IO.File]::OpenRead($updateExe))
try {
    $reader.BaseStream.Position = 0x3c
    $pe = $reader.ReadInt32()
    $reader.BaseStream.Position = $pe + 24 + 68
    if ($reader.ReadUInt16() -ne 2) { throw 'Scheduled helper must use the Windows GUI subsystem.' }
} finally { $reader.Dispose() }
$updateTest = Start-Process -FilePath $updateExe -ArgumentList 'self-test' -Wait -PassThru
if ($updateTest.ExitCode -ne 0) { throw 'Windowless update helper self-test failed.' }
Copy-Item -LiteralPath $updateExe -Destination $stage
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
