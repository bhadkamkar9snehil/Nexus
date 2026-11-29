# Compatibility command only. Installed and source-fixture decisions use the native updater.
param([switch]$Install, [string]$File, [string]$Version, [switch]$DryRun, [string]$ReleasesJson, [string]$InstalledVersion, [int]$IdleSeconds = -1, [string]$RunsJson, [switch]$NoRecovery, [switch]$CurrentUser)
$ErrorActionPreference = 'Stop'
$nativeArgs = @('auto-update','--root',$PSScriptRoot)
if ($Install) { $nativeArgs += '--install' }
if ($DryRun) { $nativeArgs += '--dry-run' }
if ($NoRecovery) { $nativeArgs += '--no-recovery' }
if ($CurrentUser) { $nativeArgs += '--current-user' }
if ($File) { $nativeArgs += @('--file', $File) }
if ($Version) { $nativeArgs += @('--version', $Version) }
if ($ReleasesJson) { $nativeArgs += @('--releases-json', $ReleasesJson) }
if ($RunsJson) { $nativeArgs += @('--runs-json', $RunsJson) }
if ($InstalledVersion) { $nativeArgs += @('--installed-version', $InstalledVersion) }
if ($IdleSeconds -ge 0) { $nativeArgs += @('--idle-seconds', [string]$IdleSeconds) }
$native = Join-Path $PSScriptRoot 'Nexus.Setup.exe'
if (Test-Path -LiteralPath $native -PathType Leaf) { & $native @nativeArgs; exit $LASTEXITCODE }
if ($DryRun -and !$Install -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.git'))) {
    & dotnet run --project (Join-Path $PSScriptRoot 'installer/Nexus.Setup.csproj') -- @nativeArgs
    exit $LASTEXITCODE
}
if ($Install) { throw 'A complete Nexus deployment with its native helper is required.' }
# Git checkouts are updated through Git.
