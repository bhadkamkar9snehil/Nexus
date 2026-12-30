# What Test-CuaDriver runs in the signed-in session: the driver contract, and with -Restart also the restart of applications,
# which closes and opens real windows. The restart helper is built meanwhile, so that its current source is tested.
param([Parameter(Mandatory = $true)][string]$Root, [Parameter(Mandatory = $true)][string]$Driver, [Parameter(Mandatory = $true)][string]$Node, [switch]$Restart)
. (Join-Path $PSScriptRoot 'Build-Steps.ps1')
Set-Location -LiteralPath (Join-Path $Root 'jev-use')
$helper = Join-Path $Root 'Nexus.UpdateHelper.exe'
$stage = Join-Path ([IO.Path]::GetTempPath()) ('nexus-restart-helper-' + [guid]::NewGuid().ToString('N'))
$code = 1
try {
    if ($Restart) {
        $build = Start-BuildStep 'Restart helper' 'dotnet.exe' @('publish', (Join-Path $Root 'installer\Nexus.Setup.csproj'), '-c', 'Release', '-o', "$stage\out", '--artifacts-path', "$stage\artifacts", '-p:OutputType=WinExe', '-p:AssemblyName=Nexus.UpdateHelper')
    }
    & $Node --import tsx cua-contract.ts $Driver
    $code = $LASTEXITCODE
    if ($Restart) {
        Wait-BuildStep @($build)
        if ($code -eq 0) {
            Copy-Item -LiteralPath "$stage\out\Nexus.UpdateHelper.exe" -Destination $helper -Force -ErrorAction Stop
            $env:NEXUS_CUA_DRIVER = $Driver
            & $Node --import tsx --test --test-reporter=spec typescript/restart-application.test.ts
            $code = $LASTEXITCODE
            Remove-Item -LiteralPath $helper -Force -ErrorAction SilentlyContinue
        }
    }
} catch { Write-Output "Failed: $_"; $code = 1 } finally { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
exit $code
