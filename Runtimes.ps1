# The programs Nexus ships beside its own code (Node, ripgrep, UFFS). The Cua driver is always the newest: see Cua-Driver.ps1. runtimes.json names the version, address and
# checksum of each; tools/dependencies.mjs keeps it on the newest releases. Dot-source it.
. (Join-Path $PSScriptRoot 'Build-Cache.ps1')
function Get-Runtime([string]$Root, [string]$Name) {
    $entry = (Get-Content -LiteralPath (Join-Path $Root 'runtimes.json') -Raw | ConvertFrom-Json).$Name
    $file = $entry.'win-x64'
    if ($entry.version -notmatch '^\d+(\.\d+){1,3}$' -or $file.sha256 -notmatch '^[a-f0-9]{64}$' -or $file.url -notmatch '^https://') { throw "runtimes.json has no valid entry for $Name." }
    return [pscustomobject]@{ name = $Name; version = [string]$entry.version; url = [string]$file.url; sha256 = [string]$file.sha256 }
}
# Downloads once per version, checks the checksum, and returns the folder that holds $Program.
function Install-Runtime($Runtime, [string]$Program) {
    $ProgressPreference = 'SilentlyContinue'
    # The Cua test runs as the signed-in user, who cannot read the profile of the CI service.
    $store = if ($env:CI) { 'C:\CI-Tools' } else { Join-Path $env:LOCALAPPDATA 'NexusBuildCache\runtimes' }
    $dir = Join-Path $store ("$($Runtime.name)-$($Runtime.version)-" + $Runtime.sha256.Substring(0, 8))
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $store -Force | Out-Null
        $part = "$dir.$([guid]::NewGuid().ToString('N')).partial"
        $zip = "$part.zip"
        try {
            Invoke-WebRequest $Runtime.url -UseBasicParsing -OutFile $zip
            if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $Runtime.sha256) { throw "$($Runtime.name) $($Runtime.version) checksum mismatch." }
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [IO.Compression.ZipFile]::ExtractToDirectory($zip, $part)
            if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $part -Recurse -Force } else { Rename-Item -LiteralPath $part -NewName (Split-Path $dir -Leaf) }
        } finally { Remove-Tree $zip; Remove-Tree $part }
    }
    Set-Used $dir
    Remove-Unused $store '^(cua|cua-driver|node|ripgrep|uffs)-\d[\d.]*(-[0-9a-f]{8}(\.[0-9a-f]{32}\.partial(\.zip)?)?)?$' 14
    $found = Get-ChildItem -LiteralPath $dir -Recurse -File -Filter $Program | Select-Object -First 1
    if (-not $found) { throw "$Program is missing from $($Runtime.name) $($Runtime.version)." }
    return $found.DirectoryName
}
