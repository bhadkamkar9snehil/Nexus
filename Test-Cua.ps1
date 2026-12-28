# The calls Nexus makes against the Cua Driver named in runtimes.json, as a step of its own.
# -Required also fails when nobody is signed in, so that an untested new driver never ships.
param([Parameter(Mandatory = $true)][string]$Root, [switch]$Required)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'Cua-Driver.ps1')
$result = Test-CuaDriver $Root (Install-CuaDriver $Root)
if ($result -eq 'failed') { throw 'This Cua Driver does not work with this Nexus version.' }
if ($Required -and $result -ne 'passed') { throw 'This Cua Driver could not be tested.' }
