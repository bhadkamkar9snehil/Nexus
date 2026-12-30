# Stable releases are not complete until the exact installers are verified on both hosts.
# Every release first takes the newest dependency versions that pass the checks. The weekly job (NEXUS_CUA_UPDATE=1) releases only those,
# on top of the source of the last release, so work that waits on main is never published by it.
# GitLab is authoritative for the version, source, changelog and installer hash.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Use-CITools.ps1')
. (Join-Path $PSScriptRoot 'Use-BuildTools.ps1')
. (Join-Path $PSScriptRoot 'Release-Mirror.ps1')
. (Join-Path $PSScriptRoot 'Release-Dependencies.ps1')
. (Join-Path $PSScriptRoot 'Cua-Driver.ps1')
$runTemp = Open-RunTemp
try {
$api = $ciApi; $project = $env:CI_PROJECT_ID; $headers = @{ 'JOB-TOKEN' = $env:CI_JOB_TOKEN }
$repo = 'bhadkamkar9snehil/Nexus'
if (!$project -or !$env:CI_JOB_TOKEN -or !$env:CI_COMMIT_SHA -or $env:CI_COMMIT_BRANCH -ne $env:CI_DEFAULT_BRANCH) {
    throw 'Stable release requires the protected main-branch CI context.'
}
Assert-MirrorAccess $repo
Invoke-ReleaseGit fetch --tags --force | Out-Null
$last = Invoke-ReleaseGit tag --list 'v*.*.*' --sort=-v:refname | Where-Object { $_ -match '^v\d+\.\d+\.\d+$' } | Select-Object -First 1
if (!$last) { throw 'No previous Stable release tag.' }

# Before allocating a new version, finish/verify the preceding publication.
# This also makes a retry after GitLab publication repair the SAME release and bytes.
$previous = Invoke-RestMethod -Uri "$api/projects/$project/releases/$last" -Headers $headers -TimeoutSec 30
if ($previous.tag_name -ne $last) { throw 'Previous GitLab release identity could not be verified.' }
$prior = Get-ReleaseInstallerContract $last ([string]$previous.description)
$priorVersion = $last.Substring(1)
$packages = "$api/projects/$project/packages/generic/nexus-harness"
$priorUrl = "$packages/$priorVersion/$($prior.name)"
# Match the GitLab package link before sending a job credential to the canonical package endpoint.
$priorLinks = @($previous.assets.links | Where-Object { $_.name -eq $prior.name })
if ($priorLinks.Count -ne 1 -or ([uri]$priorLinks[0].url).AbsolutePath -ne ([uri]$priorUrl).AbsolutePath) {
    throw 'Previous release package link could not be verified.'
}
$shipped = Get-ReleaseDependencies "$packages/$priorVersion" $headers
$lastSource = if ($shipped) { New-DependencyCommit $last $shipped -Flat } else { $last }
Sync-GithubRelease $repo $last $lastSource ([string]$previous.description) "$packages/$priorVersion" $headers
& git.exe merge-base --is-ancestor $last HEAD
if ($LASTEXITCODE -ne 0) { throw 'Release job checkout does not contain the latest Stable tag. No version allocated.' }
$subjects = @(Invoke-ReleaseGit log "$last..HEAD" --no-merges --pretty=format:%s | Where-Object { $_ })
$dependenciesOnly = $env:NEXUS_CUA_UPDATE -eq '1'
if ($dependenciesOnly) { Invoke-ReleaseGit checkout --quiet --force --detach $last }
$source = ([string](Invoke-ReleaseGit rev-parse HEAD)).Trim()
if ($shipped) { Invoke-Dependencies carry $shipped }
$reportFile = Join-Path $env:TEMP ('nexus-dependencies-' + [guid]::NewGuid() + '.json')
Invoke-Dependencies update --test "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File Test-Dependencies.ps1" --report $reportFile
$report = Get-Content -LiteralPath $reportFile -Raw | ConvertFrom-Json
$held = @(Get-HeldLines $report)
# Releases up to 3.3.0 name their driver in runtimes.json and take a newer one through the report above.
$cua = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'cua-release.mjs')) { (Get-CuaRelease $PSScriptRoot).version } else { '' }
$cuaSubject = if ($cua) { Get-CuaSubject ([string]$previous.description) $cua } else { '' }
$subjects = @(Get-ReleaseSubjects $subjects $report $dependenciesOnly $cuaSubject)
if (!$subjects.Count) {
    if ($held) { throw "Nothing to release. These newer versions were held back and are tried again next time:`n$($held -join "`n")" }
    Write-Host 'Nothing to release: no waiting changes, and every dependency is on its newest version.'
    exit 0
}
. (Join-Path $PSScriptRoot 'Use-CITools.ps1') # Node and ripgrep may have changed
if ($cua) {
    # A release without new dependency versions starts from a checkout without libraries.
    . (Join-Path $PSScriptRoot 'Node-Modules.ps1')
    Restore-NodeModules (Join-Path $PSScriptRoot 'jev-use')
    ./Test-Cua.ps1 -Root $PSScriptRoot -Required -Restart:([bool]$cuaSubject) # the validation tested restarts, unless the driver is newer
}
$build = New-DependencyCommit $source $PSScriptRoot
$version = Get-NextVersion $last $subjects
$tag = "v$version"
Write-Host "Releasing $tag (previous $last)"
./Build-Deployment.ps1 -Version $version -SourceRef $build -Installer -InstallerOnly -Mac
Save-ReleaseDependencies $PSScriptRoot (Join-Path $PSScriptRoot 'dist\dependencies.zip')
$installers = "Nexus-Harness-Setup-$version-windows-x64.exe", "Nexus-Harness-Setup-$version-macos-arm64.tar.gz"
$base = "$packages/$version"
$dist = Join-Path $PSScriptRoot 'dist'
Send-ReleaseFiles $dist ($installers + 'dependencies.zip') $base
$description = Get-ReleaseDescription $subjects $held $dist $installers $cua
$body = @{
    tag_name = $tag; ref = $source; name = "Nexus Harness $version"
    description = $description
    assets = @{ links = @($installers | ForEach-Object { @{name=$_;url="$base/$_";link_type='package'} }) }
} | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "$api/projects/$project/releases" -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 60 | Out-Null
Write-Host "GitLab published $tag; required GitHub publication follows."
Sync-GithubRelease $repo $tag $build $description $base $headers $dist
Write-Host "RELEASE VERIFIED: $tag on GitLab and GitHub with matching installer SHA256."
# Fails on purpose: GitLab then reports the pipeline to the owner. The release above is complete.
if ($held) { throw "$tag is published. These newer versions were held back and are tried again next time:`n$($held -join "`n")" }
} finally { Close-RunTemp $runTemp }
