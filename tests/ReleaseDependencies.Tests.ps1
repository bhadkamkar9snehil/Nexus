$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'Runtimes.ps1')
. (Join-Path $root 'Release-Mirror.ps1')
. (Join-Path $root 'Release-Dependencies.ps1')
function Assert($condition, [string]$message) { if (!$condition) { throw $message } }
foreach ($name in 'node', 'ripgrep', 'uffs') { Assert ((Get-Runtime $root $name).sha256.Length -eq 64) "No usable entry for $name" }
$report = [pscustomobject]@{ updated = @([pscustomobject]@{ name = 'zod'; from = '1.0.0'; to = '1.1.0' })
    held = @([pscustomobject]@{ packages = @([pscustomobject]@{ name = 'sharp'; from = '1.0.0'; to = '9.0.0' }); output = "one line`nError: image check failed" }) }
$none = [pscustomobject]@{ updated = @(); held = @() }
Assert ((@(Get-ReleaseSubjects @('feat: waiting') $report $true) -join '|') -eq 'Updated zod to 1.1.0') 'The weekly job must not publish waiting work'
Assert (@(Get-ReleaseSubjects @('feat: ready') $report $false).Count -eq 2) 'A normal release must take tested updates'
Assert (@(Get-ReleaseSubjects @('feat: waiting') $none $true).Count -eq 0) 'No update must publish nothing'
Assert ((@(Get-ReleaseSubjects @() $none $true 'Updated Cua Driver to 9.9.9') -join '|') -eq 'Updated Cua Driver to 9.9.9') 'A new Cua Driver must be released'
Assert ((Get-CuaSubject '- Cua Driver 0.88.2' '0.88.2') -eq '' -and (Get-CuaSubject '- Cua Driver 0.88.20' '0.88.2') -ne '') 'A new Cua Driver was not recognised'
Assert (@(Get-HeldLines $none).Count -eq 0) 'Nothing held must give no lines'
Assert ((Get-HeldLines $report) -eq '- sharp stays on 1.0.0, because 9.0.0 fails the checks: Error: image check failed') 'Held package not explained'
Assert ((Get-NextVersion 'v1.44.2' @('feat(mac): app')) -eq '1.45.0' -and (Get-NextVersion 'v1.44.2' @('Updated zod to 1.1.0')) -eq '1.44.3') 'Wrong next version'
Assert ((Get-NextVersion 'v1.48.7' @('release 3.0.0: tools only', 'feat: x')) -eq '3.0.0' -and (Get-NextVersion 'v3.0.0' @('release 3.0.0: tools only', 'fix: x')) -eq '3.0.1') 'A named version was not used once'
# Newer files become a commit that leaves the checkout alone; the same files give the original commit.
$folder = Join-Path $env:TEMP ('nexus-dependency-test-' + [guid]::NewGuid())
Push-Location $root
try {
    foreach ($name in $DependencyFiles) { $file = Join-Path $folder $name; New-Item -ItemType Directory -Path (Split-Path $file) -Force | Out-Null; Copy-Item -LiteralPath $name -Destination $file }
    # Other build steps write into the checkout at the same time, so look only at the files this function handles.
    $before = (Invoke-ReleaseGit status --porcelain -- $DependencyFiles) -join '|'
    [IO.File]::WriteAllText((Join-Path $folder 'runtimes.json'), '{"changed":true}')
    $commit = New-DependencyCommit 'HEAD' $folder
    Assert ([string](Invoke-ReleaseGit show "$($commit):runtimes.json") -eq '{"changed":true}') 'The commit does not hold the newer file'
    Assert (((Invoke-ReleaseGit status --porcelain -- $DependencyFiles) -join '|') -eq $before) 'The checkout changed'
} finally { Pop-Location; Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue }
'PASS: dependency release decisions and the commit made for them.'
