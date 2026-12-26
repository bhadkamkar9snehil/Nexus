# Publishes Nexus.Setup.exe and the windowless helper made from it into the payload, and tests both.
param([Parameter(Mandatory = $true)][string]$PayloadDir)
$ErrorActionPreference = 'Stop'
$publish = Join-Path $env:TEMP ('nexus-setup-publish-' + [guid]::NewGuid())
try {
    & dotnet publish (Join-Path $PSScriptRoot 'installer\Nexus.Setup.csproj') --configuration Release --artifacts-path (Join-Path $publish 'artifacts') --output (Join-Path $publish 'output')
    if ($LASTEXITCODE -ne 0) { throw 'Installer backend publish failed.' }
    $setupExe = Join-Path $publish 'output\Nexus.Setup.exe'
    & $setupExe self-test
    if ($LASTEXITCODE -ne 0) { throw 'Installer backend self-test failed.' }
    # The scheduled update must outlive Setup without opening a console window. The installer makes the helper the same way.
    $updateExe = Join-Path $publish 'output\Nexus.UpdateHelper.exe'
    Copy-Item -LiteralPath $setupExe -Destination $updateExe
    & $setupExe windowless $updateExe
    if ($LASTEXITCODE -ne 0) { throw 'Windowless update helper could not be made.' }
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($updateExe))
    try {
        $reader.BaseStream.Position = 0x3c
        $pe = $reader.ReadInt32()
        $reader.BaseStream.Position = $pe + 24 + 68
        if ($reader.ReadUInt16() -ne 2) { throw 'Scheduled helper must use the Windows GUI subsystem.' }
    } finally { $reader.Dispose() }
    $updateTest = Start-Process -FilePath $updateExe -ArgumentList 'self-test' -Wait -PassThru
    if ($updateTest.ExitCode -ne 0) { throw 'Windowless update helper self-test failed.' }
    Copy-Item -LiteralPath $setupExe, $updateExe -Destination $PayloadDir
} finally {
    if (Test-Path -LiteralPath $publish) { Remove-Item -LiteralPath $publish -Recurse -Force }
}
