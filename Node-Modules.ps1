# Restores the locked npm packages once per lockfile and links them into a checkout. Dot-source it.
# npm ci writes about 25,000 files, which took 12 seconds in every build.
. (Join-Path $PSScriptRoot 'Build-Cache.ps1')
function Restore-NodeModules([string]$Package) {
    $env:NPM_CONFIG_CACHE = Join-Path $env:LOCALAPPDATA 'NexusBuildCache\npm'
    $identity = (& node --version) + (Get-FileHash -LiteralPath (Join-Path $Package 'package-lock.json') -Algorithm SHA256).Hash + (Get-FileHash -LiteralPath (Join-Path $Package 'package.json') -Algorithm SHA256).Hash
    $sha = [Security.Cryptography.SHA256]::Create()
    $key = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($identity))) -replace '-').Substring(0, 24).ToLowerInvariant()
    # A CI job runs as the service account, but its Cua Driver test runs as the signed-in user, who can read the builds folder.
    $stores = if ($env:CI_BUILDS_DIR) { Join-Path $env:CI_BUILDS_DIR '.nexus-modules' } else { Join-Path $env:LOCALAPPDATA 'NexusBuildCache\modules' }
    $store = Join-Path $stores $key
    $count = Join-Path $store 'files.txt'
    # A store that lost or gained files is not used.
    $valid = (Test-Path -LiteralPath $count) -and
        [int](Get-Content -LiteralPath $count) -eq [Linq.Enumerable]::Count([IO.Directory]::EnumerateFiles((Join-Path $store 'node_modules'), '*', 'AllDirectories'))
    if (-not $valid) {
        $part = Join-Path $stores ("$key." + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $part -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $Package 'package.json'), (Join-Path $Package 'package-lock.json') -Destination $part
        Push-Location $part
        try {
            & npm.cmd ci --ignore-scripts --prefer-offline --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { throw 'Dependency restore failed.' }
        } catch { Remove-Tree $part; throw } finally { Pop-Location }
        [IO.File]::WriteAllText((Join-Path $part 'files.txt'), [string][Linq.Enumerable]::Count([IO.Directory]::EnumerateFiles((Join-Path $part 'node_modules'), '*', 'AllDirectories')))
        if (Test-Path -LiteralPath $store) { Rename-Item -LiteralPath $store -NewName ("$key.invalid." + [guid]::NewGuid().ToString('N')) }
        # Another build may have finished the same packages first.
        try { Rename-Item -LiteralPath $part -NewName $key }
        catch { if (-not (Test-Path -LiteralPath $count)) { throw }; Remove-Item -LiteralPath $part -Recurse -Force }
    }
    # A checkout that still links to a removed store gets it back here.
    Set-Used $store
    Remove-Unused $stores '^[0-9a-f]{24}(\..+)?$' 14
    $modules = Join-Path $Package 'node_modules'
    Remove-NodeModules $Package
    New-Item -ItemType Junction -Path $modules -Value (Join-Path $store 'node_modules') | Out-Null
}

# Removes a link without touching the shared packages behind it.
function Remove-NodeModules([string]$Package) {
    $modules = Join-Path $Package 'node_modules'
    if (-not (Test-Path -LiteralPath $modules)) { return }
    if ((Get-Item -LiteralPath $modules -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { [IO.Directory]::Delete($modules, $false) }
    else { Remove-Item -LiteralPath $modules -Recurse -Force }
}
