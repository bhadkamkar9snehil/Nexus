param([switch]$Regression)
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot 'jev-use')
try {
    & .\node_modules\.bin\tsc.cmd --noEmit --target es2022 --module nodenext --strict --skipLibCheck shared.ts
    if ($LASTEXITCODE -ne 0) { throw 'TypeScript validation failed.' }
    & node .\node_modules\typescript\bin\tsc -p (Join-Path $PSScriptRoot 'monitor-ui\tsconfig.json')
    if ($LASTEXITCODE -ne 0) { throw 'Monitor TypeScript validation failed.' }
    & node --check (Join-Path $PSScriptRoot 'monitor.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Monitor syntax check failed.' }
    foreach ($module in 'run-history.mjs','coordination-lock.mjs','peers-api.mjs','fleet.mjs','fleet-adapters.mjs','fleet-wire.mjs','fleet-jobs.mjs','fleet-workflows.mjs','fleet-workspaces.mjs','fleet-accounts.mjs','fleet-policy.mjs','fleet-triggers.mjs','fleet-factory.mjs','fleet-mentions.mjs','fleet-roles.mjs','fleet-knowledge.mjs','fleet-intelligence.mjs','fleet-handoff.mjs','fleet-ci-reader.mjs','fleet-sessions.mjs','fleet-chat.mjs','fleet-resources.mjs','fleet-policy-replay.mjs','fleet-timing.mjs','agent-responder.mjs','peer-message-store.mjs','peer-consumption.mjs','events.mjs','peers.mjs','webhook.mjs','relay-client.mjs') {
        & node --check (Join-Path $PSScriptRoot $module)
        if ($LASTEXITCODE -ne 0) { throw "Fleet/transport syntax check failed: $module" }
    }
    & node --check (Join-Path $PSScriptRoot 'jev-use\fleet-jev-worker.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Fleet semantic worker syntax check failed.' }
    & node --check (Join-Path $PSScriptRoot 'jev-use\terminal-worker.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Terminal worker syntax check failed.' }
    & node --check (Join-Path $PSScriptRoot 'jev-use\chatgpt-bridge.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'ChatGPT MCP bridge syntax check failed.' }
    # Add-Type's compiler resolves System.dll from the process working directory first, and an installed copy keeps a .NET Core System.dll in its root.
    [Environment]::CurrentDirectory = $env:TEMP
    Add-Type -Path (Join-Path $PSScriptRoot 'jev-use\process-identity.cs')
    & node --check (Join-Path $PSScriptRoot 'runtime-status.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Runtime observation syntax check failed.' }
    foreach ($script in 'Monitor.ps1','Runtime-Status.ps1','Install-Skills.ps1','Setup.ps1','Nexus-Takeover.ps1','Update-Nexus.ps1','jev-use\restart-supervisor.ps1') {
        $parseErrors=$null
        $tokens=$null
        $null=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$parseErrors)
        if ($parseErrors.Count) { throw "PowerShell parser failed for $script" }
    }
    if ($Regression) {
    $takeoverTests = Join-Path $PSScriptRoot 'installer\InstallerTakeover.Tests.ps1'
    if (Test-Path -LiteralPath $takeoverTests) {
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $takeoverTests
        if ($LASTEXITCODE -ne 0) { throw 'Nexus installer takeover safety tests failed.' }
    }
    & dotnet run --project (Join-Path $PSScriptRoot 'installer/Nexus.Setup.csproj') -- self-test
    if ($LASTEXITCODE -ne 0) { throw 'Native installer and updater regressions failed.' }
    & node --test (Join-Path $PSScriptRoot 'tests\DesktopAssets.test.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Desktop asset resolution check failed.' }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'tests\ReleaseMirror.Tests.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Release mirror safety checks failed.' }
    }
    & (Join-Path $PSScriptRoot 'Test-Runtime.ps1')
    'PASS: TypeScript, monitor syntax, and MCP tool discovery.'
} finally { Pop-Location }
