# Branch validation of the pinned Cua Driver, as its own step.
param([Parameter(Mandatory = $true)][string]$Root)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'Cua-Driver.ps1')
Assert-PinnedCuaWorks $Root
