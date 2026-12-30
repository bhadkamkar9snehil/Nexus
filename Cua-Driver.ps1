# Checks and tests the Cua Driver that Nexus bundles. Dot-source it.
. (Join-Path $PSScriptRoot 'Runtimes.ps1')
# The newest driver release. It is looked up once; the programs started from here use the same one through NEXUS_CUA_RELEASE.
function Get-CuaRelease([string]$Root) {
    if (!$env:NEXUS_CUA_RELEASE) {
        $found = [string](& node (Join-Path $Root 'cua-release.mjs'))
        if ($LASTEXITCODE -ne 0 -or !$found) { throw 'The newest Cua Driver release could not be read from GitHub.' }
        $env:NEXUS_CUA_RELEASE = $found
    }
    $release = $env:NEXUS_CUA_RELEASE | ConvertFrom-Json
    return [pscustomobject]@{ name = 'cua'; version = [string]$release.version; url = [string]$release.'win-x64'.url; sha256 = [string]$release.'win-x64'.sha256 }
}
# The folder with cua-driver.exe, after checking the publisher's signature as well as the checksum.
function Install-CuaDriver([string]$Root) {
    $dir = Install-Runtime (Get-CuaRelease $Root) 'cua-driver.exe'
    foreach ($name in 'cua-driver.exe', 'cua-driver-uia.exe') {
        $signature = Get-AuthenticodeSignature -LiteralPath (Join-Path $dir $name)
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN="Cua AI, Inc."*') { throw "$name is not signed by Cua AI, Inc." }
    }
    return $dir
}
# Runs the calls Nexus and its agents make against this driver: 'passed', 'failed' (the driver breaks Nexus) or 'unavailable'.
# Cua needs a desktop, which the CI service does not have, so there the test runs as the signed-in user, without elevation.
function Test-CuaDriver([string]$Root, [string]$Dir, [switch]$Restart) {
    $session = Join-Path $PSScriptRoot 'Test-CuaSession.ps1'
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $exe = Join-Path $Dir 'cua-driver.exe'
    if ((Get-Process -Id $PID).SessionId -ne 0) {
        $more = @(); if ($Restart) { $more += '-Restart' }
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $session -Root $Root -Driver $exe -Node $node @more | Out-Host
        if ($LASTEXITCODE -eq 0) { return 'passed' } else { return 'failed' }
    }
    # A session left open by Remote Desktop has no console user, but it has a desktop: its Explorer names the user.
    $user = (Get-CimInstance Win32_ComputerSystem).UserName
    if (!$user) {
        $explorer = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" | Select-Object -First 1
        if ($explorer) { $owner = Invoke-CimMethod $explorer -MethodName GetOwner; if ($owner.User) { $user = "$($owner.Domain)\$($owner.User)" } }
    }
    if (!$user) { Write-Warning 'Nobody is signed in on this computer, so Cua Driver could not be tested.'; return 'unavailable' }
    $name = 'nexus-cua-contract-' + [guid]::NewGuid().ToString('N')
    $work = Join-Path $env:ProgramData $name
    New-Item -ItemType Directory -Path $work | Out-Null
    $log = Join-Path $work 'result.txt'
    $quote = { param($value) "'" + ([string]$value).Replace("'", "''") + "'" }
    $script = "`$out = & $(& $quote $session) -Root $(& $quote $Root) -Driver $(& $quote $exe) -Node $(& $quote $node) -Restart:`$$([bool]$Restart) 2>&1 | ForEach-Object { [string]`$_ }; [IO.File]::WriteAllLines($(& $quote $log), [string[]]@(`$out) + `"EXIT `$LASTEXITCODE`")"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    try {
        $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand $encoded"
        Register-ScheduledTask -TaskName $name -Action $action -Principal (New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited) | Out-Null
        Start-ScheduledTask -TaskName $name
        $deadline = [DateTime]::UtcNow.AddSeconds(180)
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
