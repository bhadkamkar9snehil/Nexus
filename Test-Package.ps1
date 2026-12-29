param([switch]$Regression)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Build-Steps.ps1')
Push-Location (Join-Path $PSScriptRoot 'jev-use')
try {
    $tsc = Join-Path $PWD 'node_modules\typescript\bin\tsc'
    $modules = @('monitor.mjs','run-history.mjs','agent-advice.mjs','agent-review.mjs','peer-install.mjs','peer-tools.mjs','coordination-lock.mjs','database.mjs','changes.mjs','peers-api.mjs','fleet.mjs','fleet-adapters.mjs','fleet-wire.mjs','fleet-jobs.mjs','fleet-workflows.mjs','fleet-workspaces.mjs','fleet-accounts.mjs','fleet-policy.mjs','fleet-triggers.mjs','fleet-factory.mjs','fleet-mentions.mjs','fleet-roles.mjs','fleet-knowledge.mjs','fleet-intelligence.mjs','fleet-handoff.mjs','fleet-ci-reader.mjs','fleet-sessions.mjs','fleet-chat.mjs','fleet-resources.mjs','fleet-policy-replay.mjs','fleet-timing.mjs','agent-responder.mjs','peer-message-store.mjs','events.mjs','peers.mjs','webhook.mjs','relay-client.mjs','runtime-status.mjs' |
        ForEach-Object { Join-Path $PSScriptRoot $_ }) + @('fleet-jev-worker.mjs','terminal-worker.mjs','chatgpt-bridge.mjs','remote-host.mjs','start.mjs' | ForEach-Object { Join-Path $PWD $_ })
    $steps = @(
        Start-BuildStep 'TypeScript validation' 'node.exe' @($tsc, '--noEmit', '--target', 'es2022', '--module', 'nodenext', '--strict', '--skipLibCheck', '--types', 'node', '--ignoreConfig', 'shared.ts')
        Start-BuildStep 'Monitor TypeScript validation' 'node.exe' @($tsc, '-p', (Join-Path $PSScriptRoot 'monitor-ui\tsconfig.json'))
        Start-BuildStep 'Module syntax checks' 'node.exe' (@((Join-Path $PWD 'check-syntax.mjs')) + $modules)
    )
    # Add-Type's compiler resolves System.dll from the process working directory first, and an installed copy keeps a .NET Core System.dll in its root.
    [Environment]::CurrentDirectory = $env:TEMP
    Add-Type -Path (Join-Path $PSScriptRoot 'jev-use\process-identity.cs')
    Wait-BuildStep $steps
    if ($Regression) {
    & dotnet run --project (Join-Path $PSScriptRoot 'installer/Nexus.Setup.csproj') -- self-test
    if ($LASTEXITCODE -ne 0) { throw 'Native installer and updater regressions failed.' }
    & node --test (Join-Path $PSScriptRoot 'tests\DesktopAssets.test.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Desktop asset resolution check failed.' }
    foreach ($suite in 'ReleaseMirror', 'ReleaseDependencies') {
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "tests\$suite.Tests.ps1")
        if ($LASTEXITCODE -ne 0) { throw "$suite checks failed." }
    }
    }
    & (Join-Path $PSScriptRoot 'Test-Runtime.ps1')
    'PASS: TypeScript, monitor syntax, and MCP tool discovery.'
} finally { Pop-Location }
