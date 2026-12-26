# Runs independent build and validation steps at the same time. Dot-source it.
function Start-BuildStep([string]$Name, [string]$File, [string[]]$Arguments) {
    $log = Join-Path ([IO.Path]::GetTempPath()) ('nexus-step-' + [guid]::NewGuid())
    $quoted = @($Arguments | ForEach-Object { '"' + $_ + '"' })
    if ($File -like '*.ps1') { $quoted = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$File`"") + $quoted; $File = 'powershell.exe' }
    $process = Start-Process -FilePath $File -ArgumentList $quoted -NoNewWindow -PassThru -RedirectStandardOutput "$log.out" -RedirectStandardError "$log.err"
    $null = $process.Handle # Keeps the exit code readable after the process ends.
    [pscustomobject]@{ Name = $Name; Process = $process; Log = $log }
}

# Waits for every step, prints its output and then reports all failures.
function Wait-BuildStep([object[]]$Steps) {
    $failed = @()
    foreach ($step in $Steps) {
        $step.Process.WaitForExit()
        foreach ($stream in 'out', 'err') {
            $text = [IO.File]::ReadAllText("$($step.Log).$stream").Trim()
            if ($text) { Write-Host $text }
            Remove-Item -LiteralPath "$($step.Log).$stream" -Force -ErrorAction SilentlyContinue
        }
        Write-Host ('{0}: {1:N1}s' -f $step.Name, ($step.Process.ExitTime - $step.Process.StartTime).TotalSeconds)
        if ($step.Process.ExitCode -ne 0) { $failed += "$($step.Name) (exit code $($step.Process.ExitCode))" }
    }
    if ($failed) { throw 'Failed: ' + ($failed -join ', ') }
}
