param([switch]$EnrollKey, [switch]$NoBrowserAtSignIn, [switch]$InstallBrowser, [switch]$InstallSearch)
$ErrorActionPreference = 'Stop'
$compiledSetup = Join-Path $PSScriptRoot 'Nexus.Setup.exe'
if (Test-Path -LiteralPath $compiledSetup -PathType Leaf) {
    $arguments = @('repair', $PSScriptRoot)
    if ($InstallBrowser) { $arguments += '--browser' }
    if ($InstallSearch) { $arguments += '--search' }
    & $compiledSetup @arguments
    if ($LASTEXITCODE -ne 0) { throw "Nexus setup failed (exit $LASTEXITCODE). See Nexus setup.log." }
    if ($EnrollKey) { & (Join-Path $PSScriptRoot 'Set-ComputerUseKey.ps1') }
    return
}
throw 'Native setup helper missing. Use a complete deployment bundle. For a Git checkout, use Install.ps1 to prepare development dependencies.'
