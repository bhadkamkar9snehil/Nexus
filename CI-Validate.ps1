# Branch-only validation. Produces bounded evidence for GitLab; never publishes or installs Nexus.
param([switch]$Regression)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
. (Join-Path $root 'Node-Modules.ps1')
. (Join-Path $root 'Build-Steps.ps1')
$evidence = Join-Path $root 'ci-evidence'
New-Item -ItemType Directory -Path $evidence -Force | Out-Null
$summaryFile = Join-Path $evidence 'validation.json'
$junitFile = Join-Path $evidence 'unit-tests.xml'
Remove-Item -LiteralPath $summaryFile, $junitFile -Force -ErrorAction SilentlyContinue
$startUtc = [DateTimeOffset]::UtcNow
$clock = [Diagnostics.Stopwatch]::StartNew()
$phases = New-Object System.Collections.ArrayList
$failedPhase = $null
$status = 'failed'
$tests = 0
$failures = 0

function Invoke-ValidationStep([string]$name, [scriptblock]$operation) {
    $step = [Diagnostics.Stopwatch]::StartNew()
    Write-Host ('CI START {0}' -f $name)
    try {
        & $operation
        [void]$script:phases.Add([pscustomobject]@{
            name = $name; status = 'passed'; duration_seconds = [Math]::Round($step.Elapsed.TotalSeconds, 2)
        })
        Write-Host ('CI PASS {0}: {1:N2}s' -f $name, $step.Elapsed.TotalSeconds)
    } catch {
        $script:failedPhase = $name
        [void]$script:phases.Add([pscustomobject]@{
            name = $name; status = 'failed'; duration_seconds = [Math]::Round($step.Elapsed.TotalSeconds, 2)
        })
        Write-Host ('CI FAIL {0}: {1:N2}s' -f $name, $step.Elapsed.TotalSeconds)
        throw
    }
}

# The same files are checked once: a merge, and the release pipeline after it, usually hold exactly what passed on the branch.
# After a day they are checked again, because the Cua Driver and Windows change without a commit.
$passed = $null
if ($env:CI_BUILDS_DIR -and !$Regression) {
    $tree = ([string](& git.exe rev-parse 'HEAD^{tree}')).Trim()
    if ($LASTEXITCODE -ne 0 -or $tree -notmatch '^[0-9a-f]{40,64}$') { throw 'Cannot read the identity of the checked files' }
    $store = Join-Path $env:CI_BUILDS_DIR '.nexus-passed'
    New-Item -ItemType Directory -Path $store -Force | Out-Null
    Remove-Unused $store '^[0-9a-f]{40,64}$' 1
    $passed = Join-Path $store $tree
    if (Test-Path -LiteralPath $passed) {
        $by = [IO.File]::ReadAllText($passed).Trim()
        [ordered]@{ schemaVersion = 1; type = 'branch-validation'; status = 'already-passed'; commit = $env:CI_COMMIT_SHA; tree = $tree; passedInJob = $by } |
            ConvertTo-Json | Set-Content -LiteralPath $summaryFile -Encoding UTF8
        Write-Host "CI RESULT status=already-passed: job $by checked exactly these files ($tree)."
        exit 0
    }
}

$runTemp = Open-RunTemp
try {
    Invoke-ValidationStep 'npm-restore' {
        Restore-NodeModules (Join-Path $root 'jev-use')
    }
    # These checks do not depend on each other. Each still reports its own result. The tests run on every push: without them main was broken unseen.
    Invoke-ValidationStep 'complexity-package-cua-and-tests' {
        & git fetch --no-tags origin $env:CI_DEFAULT_BRANCH
        if ($LASTEXITCODE -ne 0) { throw 'Cannot fetch complexity baseline' }
        $baseline = & git merge-base HEAD FETCH_HEAD
        if ($LASTEXITCODE -ne 0 -or -not $baseline) { throw 'Cannot resolve complexity baseline' }
        $packageArgs=@();if($Regression){$packageArgs+= '-Regression'}
        $files = @(Get-ChildItem (Join-Path $root 'jev-use\typescript\*.test.ts') | Where-Object { $_.Name -ne 'restart-application.test.ts' } | ForEach-Object { $_.FullName })
        if ($files.Count -lt 1) { throw 'No tests found' }
        $loader = 'file:///' + (Join-Path $root 'jev-use\node_modules\tsx\dist\loader.mjs').Replace('\', '/')
        Push-Location (Join-Path $root 'jev-use') # the tests read files relative to it
        try { Wait-BuildStep @(
            Start-BuildStep 'Complexity audit' 'node.exe' @((Join-Path $root 'tools/complexity/audit.mjs'), '--ref', 'HEAD', '--base', $baseline, '--gate')
            Start-BuildStep 'Package check' (Join-Path $root 'Test-Package.ps1') $packageArgs
            Start-BuildStep 'Cua Driver contract' (Join-Path $root 'Test-Cua.ps1') @('-Root', $root, '-Restart') # this file's tests need a desktop, so the step below leaves them out
            Start-BuildStep 'Packed libraries' 'node.exe' @((Join-Path $root 'jev-use/pack-modules.mjs'))
            Start-BuildStep 'Compiled MCP server' 'node.exe' @((Join-Path $root 'jev-use/build-server.mjs')) # without it a release failed on code that had passed here
            Start-BuildStep 'Tests' 'node.exe' (@('--import', $loader, '--test', '--test-concurrency=6', '--test-reporter=junit', "--test-reporter-destination=$junitFile", '--test-reporter=dot', '--test-reporter-destination=stdout') + $files)
        ) } finally { Pop-Location }
    }
    Invoke-ValidationStep 'mcp-tool-call' {
        $requestFile = Join-Path $evidence 'mcp-smoke-input.json'
        [IO.File]::WriteAllText($requestFile, '{"session":"nexus_ci_missing_probe_2026"}', [Text.UTF8Encoding]::new($false))
        try {
            Push-Location (Join-Path $root 'jev-use')
            try {
                $raw = & node (Join-Path $root 'jev-use\cli.mjs') read_browser_tab ('@' + $requestFile)
                $exit = $LASTEXITCODE
            } finally { Pop-Location }
            if ($exit -ne 2) { throw 'MCP read-only smoke returned an unexpected exit code' }
            $result = $raw | ConvertFrom-Json
            if ($result.status -ne 'blocked' -or $result.reason -ne 'session_not_open') {
                throw 'MCP smoke did not return the expected missing-session result'
            }
        } finally { Remove-Item -LiteralPath $requestFile -Force -ErrorAction SilentlyContinue }
    }
    Invoke-ValidationStep 'nothing-left-behind' { Assert-NoLeftovers }
    $status = 'passed'
    if ($passed) { [IO.File]::WriteAllText($passed, [string]$env:CI_JOB_ID) }
} catch {
    Write-Host ('CI FAILED in phase {0}. Review job trace and JUnit report.' -f $failedPhase)
    throw
} finally {
    $clock.Stop()
    Close-RunTemp $runTemp
    if (Test-Path -LiteralPath $junitFile) {
        $xml = Get-Content -LiteralPath $junitFile -Raw
        $tests = [regex]::Matches($xml, '<testcase[\s>]').Count
        $failures = [regex]::Matches($xml, '<failure[\s>]').Count
    }
    $summary = [ordered]@{
        schemaVersion = 1
        type = 'branch-validation'
        status = $status
        failedPhase = $failedPhase
        commit = $env:CI_COMMIT_SHA
        pipelineId = $env:CI_PIPELINE_ID
        jobId = $env:CI_JOB_ID
        nodeVersion = (& node --version)
        startedAtUtc = $startUtc.ToString('o')
        totalSeconds = [Math]::Round($clock.Elapsed.TotalSeconds, 2)
        targetSeconds = 120
        targetExceeded = ($clock.Elapsed.TotalSeconds -gt 120)
        testCases = $tests
        failures = $failures
        phases = @($phases.ToArray())
    }
    $summary | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $summaryFile -Encoding UTF8
    Write-Host ('CI RESULT status={0} tests={1} failures={2} totalSeconds={3}' -f $status, $tests, $failures, $summary.totalSeconds)
    if ($summary.targetExceeded) { Write-Warning ('CI validation exceeded 120-second target: {0}s' -f $summary.totalSeconds) }
    Write-Host ('CI EVIDENCE {0}' -f $summaryFile)
}
