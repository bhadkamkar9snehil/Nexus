# Whether Nexus works with the dependency versions now in its files. tools/dependencies.mjs runs it for each set it tries.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
. (Join-Path $root 'Use-CITools.ps1')
. (Join-Path $root 'Node-Modules.ps1')
. (Join-Path $root 'Build-Steps.ps1')
$package = Join-Path $root 'jev-use'
$payload = Join-Path $env:TEMP ('nexus-dependency-payload-' + [guid]::NewGuid())
Restore-NodeModules $package
$tests = @(Get-ChildItem (Join-Path $package 'typescript\*.test.ts') | Where-Object { $_.Name -ne 'restart-application.test.ts' } | ForEach-Object { $_.FullName })
$loader = 'file:///' + (Join-Path $package 'node_modules\tsx\dist\loader.mjs').Replace('\', '/')
Push-Location $package # the tests read files relative to it
try {
    Wait-BuildStep @(
        Start-BuildStep 'Package check' (Join-Path $root 'Test-Package.ps1') @('-Regression')
        Start-BuildStep 'Tests' 'node.exe' (@('--import', $loader, '--test', '--test-concurrency=4', '--test-reporter=dot') + $tests)
        Start-BuildStep 'Packed libraries' 'node.exe' @((Join-Path $package 'pack-modules.mjs'))
        Start-BuildStep 'Compiled MCP server' 'node.exe' @((Join-Path $package 'build-server.mjs'))
        Start-BuildStep 'Desktop app' (Join-Path $root 'Publish-Desktop.ps1') @('-PayloadDir', $payload)
        Start-BuildStep 'Cua Driver contract' (Join-Path $root 'Test-Cua.ps1') @('-Root', $root, '-Required', '-Restart')
    )
} finally { Pop-Location; Remove-Item -LiteralPath $payload -Recurse -Force -ErrorAction SilentlyContinue }
