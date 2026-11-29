param([ValidateSet('Start','Stop','Status','InstallStartup','Run')][string]$Action='Start',[switch]$OpenAtSignIn,[switch]$NoBrowserAtSignIn)
$ErrorActionPreference='Stop'
$native=Join-Path $PSScriptRoot 'Nexus.Setup.exe'
$helper=Join-Path $PSScriptRoot 'Nexus.UpdateHelper.exe'
if (!(Test-Path -LiteralPath $native)) {
    # Git checkout only: compile the same native helper; deployment bundles already contain it.
    if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot '.git'))) { throw 'Native monitor helper missing. Use a complete Nexus deployment bundle.' }
    if ($Action -in 'Start','InstallStartup','Run' -and !(Test-Path -LiteralPath $helper)) {
        $out=Join-Path $PSScriptRoot 'installer\bin\monitor-helper'
        & dotnet publish (Join-Path $PSScriptRoot 'installer\Nexus.Setup.csproj') -c Release -o $out --artifacts-path (Join-Path $PSScriptRoot 'installer\obj\monitor-helper') -p:OutputType=WinExe -p:AssemblyName=Nexus.UpdateHelper
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        Copy-Item -LiteralPath (Join-Path $out 'Nexus.UpdateHelper.exe') -Destination $helper
    }
    if ($Action -ne 'Run') {
        & dotnet run --project (Join-Path $PSScriptRoot 'installer\Nexus.Setup.csproj') -- monitor $Action.ToLowerInvariant() $PSScriptRoot
        exit $LASTEXITCODE
    }
}
if ($Action -eq 'Run') {
    # Compatibility with a pre-native task until the next Start or InstallStartup migrates it.
    $p=Start-Process -FilePath $helper -ArgumentList 'monitor-run' -Wait -PassThru
    exit $p.ExitCode
}
& $native monitor $Action.ToLowerInvariant() $PSScriptRoot
exit $LASTEXITCODE
