# Keeps builds and tests from leaving files behind. Dot-source it.
# Everything a run writes to the temporary folder, also through the programs it starts, goes to one folder that Close-RunTemp removes.
function Open-RunTemp {
    if ($env:NEXUS_RUN_TEMP) { return $null } # the script that started this one owns the folder
    $base = [IO.Path]::GetTempPath().TrimEnd('\')
    # A run that was stopped could not remove its folder. The CI account's temporary folder also holds what older versions of these scripts left.
    $old = if ($env:CI) { '^(nexus|nx|jev|harness|mcp-request)-' } else { '^nexus-run-[0-9a-f]{8}$' }
    Remove-Unused $base $old 1
    $folder = Join-Path $base ('nexus-run-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $folder | Out-Null
    $run = [pscustomobject]@{ Folder = $folder; Temp = $env:TEMP; Tmp = $env:TMP }
    $env:TEMP = $env:TMP = $env:NEXUS_RUN_TEMP = $folder
    return $run
}
function Close-RunTemp($Run) {
    if (!$Run) { return }
    $env:TEMP = $Run.Temp; $env:TMP = $Run.Tmp; $env:NEXUS_RUN_TEMP = $null
    [Environment]::CurrentDirectory = $Run.Temp # Test-Package.ps1 works from the folder, and Windows keeps a working directory
    Remove-Tree $Run.Folder
    if (Test-Path -LiteralPath $Run.Folder) { Write-Warning "Not removed: $($Run.Folder). The next run tries again after a day." }
}
# Fails when a test left a folder of its own behind. Compiler caches of Node and .NET are not leftovers.
function Assert-NoLeftovers {
    $left = @(Get-ChildItem -LiteralPath $env:NEXUS_RUN_TEMP, (Join-Path $env:NEXUS_RUN_TEMP 'nexus-tests') -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^(nexus|nx|jev|harness|mcp-request)' -and $_.Name -notin 'nexus-tests', 'nexus-pictures', 'nexus-shown' } | ForEach-Object Name)
    if ($left) { throw "Left behind in the temporary folder: $($left -join ', '). Tests make their folders with tempFolder (tests/temp-folder.mts)." }
}
# Removes what matches $Pattern in $Folder and was not used for $Days days. Set-Used marks an entry as used.
function Remove-Unused([string]$Folder, [string]$Pattern, [int]$Days) {
    $limit = [DateTime]::UtcNow.AddDays(-$Days)
    Get-ChildItem -LiteralPath $Folder -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match $Pattern -and $_.LastWriteTimeUtc -lt $limit } | ForEach-Object { Remove-Tree $_.FullName }
}
function Set-Used([string]$Folder) {
    try { [IO.Directory]::SetLastWriteTimeUtc($Folder, [DateTime]::UtcNow) } catch { Write-Verbose "Not marked as used: $Folder" }
}
# rmdir removes a link inside the folder without touching what it points to; Remove-Item of Windows PowerShell can follow it.
function Remove-Tree([string]$Path) {
    if (Test-Path -LiteralPath $Path -PathType Container) { & cmd.exe /d /c "rmdir /s /q `"$Path`" 2>nul" }
    elseif (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue }
}
