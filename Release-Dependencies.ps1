# Versions of the shipped dependencies in a release. The job cannot write to the repository, so the files with the newest versions are
# stored with the release, and become a commit that exists only in the job: installers and the GitHub source are made from it. Dot-source it.
$DependencyFiles = 'jev-use/package.json', 'jev-use/package-lock.json', 'runtimes.json', 'desktop/Nexus.Desktop.csproj'

function Invoke-Dependencies {
    & node (Join-Path $PSScriptRoot 'tools\dependencies.mjs') @args | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'The dependency check failed.' }
}
# The files a release was built with, or nothing when it used the ones in its own source.
function Get-ReleaseDependencies([string]$PackageBase, [hashtable]$Headers) {
    $folder = Join-Path $env:TEMP ('nexus-dependencies-' + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $folder | Out-Null
    $zip = Join-Path $folder 'dependencies.zip'
    try { Invoke-WebRequest "$PackageBase/dependencies.zip" -Headers $Headers -UseBasicParsing -OutFile $zip -TimeoutSec 60 }
    catch {
        Remove-Item -LiteralPath $folder -Recurse -Force
        if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) { return '' }
        throw 'The dependency versions of the last release could not be read.'
    }
    Expand-Archive -LiteralPath $zip -DestinationPath $folder
    return $folder
}
function Save-ReleaseDependencies([string]$Root, [string]$Zip) {
    Compress-Archive -LiteralPath @($DependencyFiles | ForEach-Object { Join-Path $Root $_ }) -DestinationPath $Zip -Force
}
# $Ref with these files in place of its own. Without a difference it is $Ref itself. The work tree and the index stay as they are.
function New-DependencyCommit([string]$Ref, [string]$Folder, [switch]$Flat) {
    $commit = ([string](Invoke-ReleaseGit rev-parse "$Ref^{commit}")).Trim()
    $index = Join-Path $env:TEMP ('nexus-index-' + [guid]::NewGuid())
    $env:GIT_INDEX_FILE = $index
    try {
        Invoke-ReleaseGit read-tree $commit | Out-Null
        foreach ($name in $DependencyFiles) {
            $file = Join-Path $Folder $(if ($Flat) { Split-Path $name -Leaf } else { $name })
            $blob = ([string](Invoke-ReleaseGit hash-object -w "--path=$name" $file)).Trim()
            Invoke-ReleaseGit update-index --cacheinfo "100644,$blob,$name" | Out-Null
        }
        $tree = ([string](Invoke-ReleaseGit write-tree)).Trim()
    } finally {
        Remove-Item Env:GIT_INDEX_FILE
        Remove-Item -LiteralPath $index -Force -ErrorAction SilentlyContinue
    }
    if ($tree -eq ([string](Invoke-ReleaseGit rev-parse "$commit^{tree}")).Trim()) { return $commit }
    return ([string](Invoke-ReleaseGit -c user.name=Nexus -c user.email=nexus@users.noreply.github.com commit-tree $tree -p $commit -m 'Use the newest dependency versions')).Trim()
}
# Empty when the last release already names this driver.
function Get-CuaSubject([string]$LastDescription, [string]$Version) {
    if ($LastDescription -match ('Cua Driver ' + [regex]::Escape($Version) + '(?![\d.]*\d)')) { return '' }
    return "Updated Cua Driver to $Version"
}
# What to release: waiting changes together with newer dependencies, or only the latter for the weekly job.
function Get-ReleaseSubjects([string[]]$Subjects, $Report, [bool]$DependenciesOnly, [string]$Cua) {
    $updated = @($Report.updated | Where-Object { $_ })
    $lines = @()
    if (!$DependenciesOnly) { $lines += @($Subjects | Where-Object { $_ }) }
    if ($updated.Count) { $lines += 'Updated ' + (@($updated | ForEach-Object { "$($_.name) to $($_.to)" }) -join ', ') }
    if ($Cua) { $lines += $Cua }
    return $lines
}
# One line per package that stays on its older version because the newer one breaks a check.
function Get-HeldLines($Report) {
    foreach ($entry in @($Report.held | Where-Object { $_ })) {
        $reason = @(([string]$entry.output) -split '\r?\n' | Where-Object { $_ -match 'FAIL|Error|error|not |✖' } | Select-Object -First 1) + 'see the job log'
        '- ' + (@($entry.packages | ForEach-Object { "$($_.name) stays on $($_.from), because $($_.to) fails the checks" }) -join '; ') + ': ' + ([string]$reason[0]).Trim()
    }
}
function Get-NextVersion([string]$Last, [string[]]$Subjects) {
    $major, $minor, $patch = ($Last.TrimStart('v') -split '\.') | ForEach-Object { [int]$_ }
    # A commit "release 3.0.0: ..." names the version itself; an older or equal one is ignored.
    $named = $Subjects | ForEach-Object { if ($_ -match '^release (\d+\.\d+\.\d+)\b') { [version]$Matches[1] } } | Sort-Object -Descending | Select-Object -First 1
    if ($named -and $named -gt [version]"$major.$minor.$patch") { return "$named" }
    if ($Subjects -match '^(?i)(?:[\w-]+:\s*)?(feat|add|new)\b') { return "$major.$($minor + 1).0" }
    return "$major.$minor.$($patch + 1)"
}
# Uploads the files at the same time, each streamed from disk. Never echoes the authentication argument.
function Send-ReleaseFiles([string]$Folder, [string[]]$Names, [string]$PackageBase) {
    $uploads = foreach ($name in $Names) {
        $file = Join-Path $Folder $name
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "The build made no $name." }
        Write-Host ('Uploading {0} ({1:N1} MB)' -f $name, ((Get-Item -LiteralPath $file).Length / 1e6))
        $timing = '"GitLab ' + $name + ' HTTP %{http_code}, %{size_upload} bytes in %{time_total}s, %{speed_upload} bytes/s\n"'
        $process = Start-Process -FilePath curl.exe -NoNewWindow -PassThru -ArgumentList '-sS', '-f', '--retry', '3', '--write-out', $timing, '-H', ('"JOB-TOKEN: '+$env:CI_JOB_TOKEN+'"'), '-T', ('"'+$file+'"'), ('"'+"$PackageBase/$name"+'"'), '-o', 'NUL'
        $null = $process.Handle
        $process
    }
    foreach ($process in $uploads) { $process.WaitForExit() }
    if (@($uploads | Where-Object { $_.ExitCode -ne 0 }).Count) { throw 'GitLab package upload failed.' }
}
function Get-ReleaseDescription([string[]]$Subjects, [string[]]$Held, [string]$Folder, [string[]]$Installers, [string]$Cua) {
    $notes = ($Subjects | ForEach-Object { "- $_" }) -join [Environment]::NewLine
    if (-not [string]::IsNullOrWhiteSpace($env:NEXUS_RELEASE_NOTES)) { $notes = $env:NEXUS_RELEASE_NOTES.Trim() }
    $sums = $Installers | ForEach-Object { "- $($_): SHA256 " + (Get-FileHash -LiteralPath (Join-Path $Folder $_) -Algorithm SHA256).Hash.ToLowerInvariant() }
    $sections = @("## What's new", $notes)
    if ($Held) { $sections += @('', '## Held back', ($Held -join [Environment]::NewLine)) }
    if ($Cua) { $sections += @('', '## Included', "- Cua Driver $Cua") }
    return ($sections + @('', '## Checksums', ($sums -join [Environment]::NewLine))) -join [Environment]::NewLine
}
