$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'Cua-Driver.ps1')
. (Join-Path $root 'Release-Mirror.ps1')
function Assert($condition, [string]$message) { if (!$condition) { throw $message } }
$now = [DateTimeOffset]'2026-12-24T12:00:00Z'
function Release([string]$tag, [string]$published, [string]$digest = ('sha256:' + 'a' * 64)) {
    $version = $tag -replace '^.*-v', ''
    [pscustomobject]@{ tag_name = $tag; draft = $false; prerelease = $true; published_at = $published
        assets = @([pscustomobject]@{ name = "cua-driver-rs-$version-windows-x86_64-cli.zip"; digest = $digest }) }
}
$old = '2026-12-20T00:00:00Z'
$found = Select-CuaRelease @((Release 'cua-driver-rs-v0.9.0' $old), (Release 'cua-driver-rs-v0.10.0' $old), (Release 'nightly-cua-driver-rs-v9.0.0' $old),
    (Release 'cua-driver-rs-v8.0.0-beta.1' $old), (Release 'cua-spaces-v9.0.0' $old), (Release 'cua-driver-rs-v7.0.0' '2026-12-24T11:00:00Z'), (Release 'cua-driver-rs-v6.0.0' $old '')) $now
Assert ($found.version -eq '0.10.0' -and $found.sha256 -eq ('a' * 64)) "Wrong Cua release selected: $($found.version)"
Assert ($null -eq (Select-CuaRelease @() $now)) 'An empty release list must select nothing'
$note = "## Checksums`r`n- Nexus-Harness-Setup-1.39.0-windows-x64.exe: SHA256 $('b' * 64)`r`n- Cua Driver 0.85.0: SHA256 $('c' * 64)"
Assert ((Get-ShippedCua $note).version -eq '0.85.0') 'Shipped driver not read from the release note'
Assert ($null -eq (Get-ShippedCua 'no driver line')) 'A note without a driver must return nothing'
Assert ((Get-ReleaseInstallerContract 'v1.39.0' $note).sha256 -eq ('b' * 64)) 'The driver line broke the installer checksum'
Assert ((Select-NewestCua @((Get-ShippedCua $note), $null, [pscustomobject]@{ version = '0.9.0' })).version -eq '0.85.0') 'Newest driver not selected'
Assert ((Get-CuaPin $root).version -match '^\d') 'Pin unreadable'
# Release decisions, with the download, test and lookup replaced.
$script:result = 'passed'
$script:latest = [pscustomobject]@{ version = '99.0.0'; sha256 = 'd' * 64 }
function Find-CuaRelease { $script:latest }
function Install-CuaDriver($Cua) { 'C:\fixture' }
function Test-CuaDriver([string]$Root, [string]$Dir) { $script:result }
$plan = Get-ReleasePlan $root $note @() $true
Assert ($plan.publish -and $plan.cua.version -eq '99.0.0' -and @($plan.subjects).Count -eq 1 -and $plan.subjects[0] -like 'Updated Cua Driver to 99.0.0*') 'A tested driver update must publish'
Assert (!(Get-ReleasePlan $root $note @('feat: waiting') $true).publish) 'A driver-only run must not publish waiting work'
$plan = Get-ReleasePlan $root $note @('feat: ready') $false
Assert ($plan.publish -and $plan.cua.version -eq '99.0.0' -and $plan.subjects.Count -eq 2) 'A normal release must take the tested driver'
$script:result = 'failed'
$blocked = $false
try { Get-ReleasePlan $root $note @() $true | Out-Null } catch { $blocked = $_.Exception.Message -match 'breaks Nexus' }
Assert $blocked 'A breaking driver must fail the driver-only run'
$plan = Get-ReleasePlan $root $note @('fix: ready') $false
Assert ($plan.publish -and $plan.cua.version -eq '0.85.0' -and $plan.subjects.Count -eq 1) 'A normal release must keep the working driver'
$script:result = 'unavailable'
Assert ((Get-ReleasePlan $root $note @('fix: ready') $false).cua.version -eq '0.85.0') 'An untested driver must not ship'
Assert (!(Get-ReleasePlan $root $note @() $true).publish) 'An untested driver must not publish'
$script:latest = $null
Assert (!(Get-ReleasePlan $root $note @() $true).publish) 'No newer driver must publish nothing'
Assert (!(Get-ReleasePlan $root $note @() $false).publish) 'A release without changes must publish nothing'
'PASS: Cua Driver selection and release checks.'
