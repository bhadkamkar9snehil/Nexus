# Puts the Node (with npm) and ripgrep versions that Nexus ships on PATH for CI jobs. Dot-source it.
# Windows PowerShell 5.1 draws a progress bar for downloads and unzips, which makes them many times slower.
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'Runtimes.ps1')
$env:PATH = (Install-Runtime (Get-Runtime $PSScriptRoot 'node') 'node.exe') + ';' + (Install-Runtime (Get-Runtime $PSScriptRoot 'ripgrep') 'rg.exe') + ";$env:PATH"
# GitLab API base reachable from this runner: the host the job cloned from (CI_API_V4_URL points at an address the runner cannot reach).
$ciRemote = [uri](git remote get-url origin)
$ciApi = if ($ciRemote.Host) { "$($ciRemote.Scheme)://$($ciRemote.Authority)/api/v4" } else { $env:CI_API_V4_URL }
# Keep the npm download cache between jobs so npm ci installs from disk.
$env:NPM_CONFIG_CACHE = Join-Path $env:LOCALAPPDATA 'NexusBuildCache\npm'
