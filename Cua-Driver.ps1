# Selects, verifies and tests the Cua Driver that Nexus bundles. Dot-source it.
# cua-driver.json is the oldest version Nexus may ship; releases move on to newer stable versions that pass the compatibility test.
function Get-CuaPin([string]$Root) {
    $pin = Get-Content -LiteralPath (Join-Path $Root 'cua-driver.json') -Raw | ConvertFrom-Json
    if ($pin.version -notmatch '^\d+\.\d+\.\d+$' -or $pin.sha256 -notmatch '^[a-f0-9]{64}$') { throw 'cua-driver.json is invalid.' }
    return [pscustomobject]@{ version = [string]$pin.version; sha256 = [string]$pin.sha256 }
}
# Each release note records the driver it shipped, so the next release never goes back to an older one.
function Get-ShippedCua([string]$Description) {
    $found = [regex]::Matches($Description, '(?im)^\s*-\s*Cua Driver (\d+\.\d+\.\d+): SHA256 ([a-f0-9]{64})\s*$')
    if ($found.Count -ne 1) { return $null }
    return [pscustomobject]@{ version = $found[0].Groups[1].Value; sha256 = $found[0].Groups[2].Value.ToLowerInvariant() }
}
function Select-NewestCua([object[]]$Candidates) {
    return $Candidates | Where-Object { $_ } | Sort-Object { [version]$_.version } -Descending | Select-Object -First 1
}
# Cua marks every driver release as a pre-release, so stable means a plain numbered tag (nightlies use another prefix).
# A release must be a day old, which leaves time for a bad one to be withdrawn.
function Select-CuaRelease([object[]]$Releases, [DateTimeOffset]$Now) {
    $usable = foreach ($release in $Releases) {
        if ($release.draft -or $release.tag_name -notmatch '^cua-driver-rs-v(\d+\.\d+\.\d+)$') { continue }
        $version = $Matches[1]
        if ([DateTimeOffset]::Parse($release.published_at, [Globalization.CultureInfo]::InvariantCulture) -gt $Now.AddHours(-24)) { continue }
        $asset = @($release.assets | Where-Object { $_.name -eq "cua-driver-rs-$version-windows-x86_64-cli.zip" })
        if ($asset.Count -ne 1 -or $asset[0].digest -notmatch '^sha256:([a-f0-9]{64})$') { continue }
        [pscustomobject]@{ version = $version; sha256 = $Matches[1] }
    }
    return Select-NewestCua @($usable)
}
function Find-CuaRelease {
    $headers = @{ 'User-Agent' = 'Nexus-CI'; Accept = 'application/vnd.github+json' }
    if ($env:GH_TOKEN) { $headers.Authorization = "Bearer $env:GH_TOKEN" }
    # Two steps: Windows PowerShell 5.1 passes a JSON array down the pipeline as one object.
    $releases = Invoke-RestMethod -Uri 'https://api.github.com/repos/trycua/cua/releases?per_page=100' -Headers $headers -TimeoutSec 60
    return Select-CuaRelease @($releases) ([DateTimeOffset]::UtcNow)
}
# Downloads once per version, checks the checksum and the publisher's signature, and returns the folder holding cua-driver.exe.
function Install-CuaDriver($Cua) {
    $ProgressPreference = 'SilentlyContinue'
    $dir = "C:\CI-Tools\cua-driver-$($Cua.version)"
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'cua-driver.exe'))) {
        $asset = "cua-driver-rs-$($Cua.version)-windows-x86_64-cli.zip"
        $work = Join-Path $env:TEMP ('nexus-cua-' + [guid]::NewGuid())
        New-Item -ItemType Directory -Path $work -Force | Out-Null
        try {
            $zip = Join-Path $work $asset
            Invoke-WebRequest "https://github.com/trycua/cua/releases/download/cua-driver-rs-v$($Cua.version)/$asset" -UseBasicParsing -OutFile $zip
            if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $Cua.sha256) { throw "Cua Driver $($Cua.version) checksum mismatch." }
            Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $work 'out')
            $source = (Get-ChildItem (Join-Path $work 'out') -Recurse -File -Filter cua-driver.exe | Select-Object -First 1).DirectoryName
            if (-not $source) { throw 'cua-driver.exe is missing from the Cua release.' }
            New-Item -ItemType Directory -Path (Split-Path $dir) -Force | Out-Null
            $part = "$dir.$([guid]::NewGuid().ToString('N')).partial"
            Copy-Item -LiteralPath $source -Destination $part -Recurse
            if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $part -Recurse -Force } else { Rename-Item -LiteralPath $part -NewName (Split-Path $dir -Leaf) }
        } finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
    }
    foreach ($name in 'cua-driver.exe', 'cua-driver-uia.exe') {
        $signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $dir $name)
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN="Cua AI, Inc."*') { throw "$name is not signed by Cua AI, Inc." }
    }
    return $dir
}
# Runs the calls Nexus and its agents make against this driver: 'passed', 'failed' (the driver breaks Nexus) or 'unavailable'.
# Cua needs a desktop, which the CI service does not have, so there the test runs as the signed-in user, without elevation.
function Test-CuaDriver([string]$Root, [string]$Dir) {
    $package = Join-Path $Root 'jev-use'
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $exe = Join-Path $Dir 'cua-driver.exe'
    if ((Get-Process -Id $PID).SessionId -ne 0) {
        Push-Location $package
        try { & $node --import tsx cua-contract.ts $exe | Out-Host } finally { Pop-Location }
        if ($LASTEXITCODE -eq 0) { return 'passed' } else { return 'failed' }
    }
    $user = (Get-CimInstance Win32_ComputerSystem).UserName
    if (!$user) { Write-Warning 'Nobody is signed in on this computer, so Cua Driver could not be tested.'; return 'unavailable' }
    $name = 'nexus-cua-contract-' + [guid]::NewGuid().ToString('N')
    $work = Join-Path $env:ProgramData $name
    New-Item -ItemType Directory -Path $work | Out-Null
    $log = Join-Path $work 'result.txt'
    $quote = { param($value) "'" + ([string]$value).Replace("'", "''") + "'" }
    $script = "Set-Location $(& $quote $package); `$out = & $(& $quote $node) --import tsx cua-contract.ts $(& $quote $exe) 2>&1 | ForEach-Object { [string]`$_ }; [IO.File]::WriteAllLines($(& $quote $log), [string[]]@(`$out) + `"EXIT `$LASTEXITCODE`")"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    try {
        $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded"
        Register-ScheduledTask -TaskName $name -Action $action -Principal (New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited) | Out-Null
        Start-ScheduledTask -TaskName $name
        $deadline = [DateTime]::UtcNow.AddSeconds(90)
        while (!(Test-Path -LiteralPath $log) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 500 }
        Start-Sleep -Milliseconds 500
        if (!(Test-Path -LiteralPath $log)) { Write-Warning 'The Cua Driver test did not finish in the signed-in session.'; return 'unavailable' }
        $lines = @(Get-Content -LiteralPath $log)
        $lines | Out-Host
        if ($lines[-1] -eq 'EXIT 0') { return 'passed' } else { return 'failed' }
    } finally {
        Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
}
# The newest driver that passes the test, never older than the pin or the last release.
function Resolve-CuaDriver([string]$Root, $Shipped, [bool]$CuaOnly) {
    $current = Select-NewestCua @((Get-CuaPin $Root), $Shipped)
    $newer = Find-CuaRelease
    if (!$newer -or [version]$newer.version -le [version]$current.version) { return $current }
    Write-Host "Testing Cua Driver $($newer.version) (current $($current.version))"
    $result = Test-CuaDriver $Root (Install-CuaDriver $newer)
    if ($result -eq 'passed') { return $newer }
    if ($CuaOnly -and $result -eq 'failed') { throw "Cua Driver $($newer.version) breaks Nexus; see the failure above. Nexus stays on $($current.version) until its code is adapted." }
    Write-Warning "Cua Driver $($newer.version) test result: $result. Staying on $($current.version)."
    return $current
}
# Decides whether to publish. A driver-only run never publishes other work that is still waiting on main.
function Get-ReleasePlan([string]$Root, [string]$LastDescription, [string[]]$Subjects, [bool]$CuaOnly) {
    $shipped = Get-ShippedCua $LastDescription
    $cua = Resolve-CuaDriver $Root $shipped $CuaOnly
    $changed = !$shipped -or $shipped.version -ne $cua.version
    $plan = [pscustomobject]@{ publish = $false; cua = $cua; subjects = @($Subjects); message = 'The last release is verified on GitLab and GitHub; nothing new to release.' }
    if ($CuaOnly -and $Subjects) {
        $plan.message = "main has $(@($Subjects).Count) unreleased change(s). Cua Driver $($cua.version) will ship with their release; nothing published now."
    } elseif ($Subjects -or ($CuaOnly -and $changed)) {
        $plan.publish = $true
        $plan.message = "Releasing with Cua Driver $($cua.version)."
        if ($changed) { $plan.subjects += "Updated Cua Driver to $($cua.version) (https://github.com/trycua/cua/releases/tag/cua-driver-rs-v$($cua.version))" }
    }
    return $plan
}
# Branch validation: the release decision tests, then the pinned driver against this source.
function Assert-PinnedCuaWorks([string]$Root) {
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $Root 'tests\CuaDriver.Tests.ps1') | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Cua Driver release checks failed.' }
    if ((Test-CuaDriver $Root (Install-CuaDriver (Get-CuaPin $Root))) -eq 'failed') { throw 'The pinned Cua Driver does not work with this Nexus version.' }
}
