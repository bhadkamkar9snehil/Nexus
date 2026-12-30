# The calls Nexus makes against the newest Cua Driver, as a step of its own.
# -Required also fails when nobody is signed in, so that an untested new driver never ships.
# -Restart also closes and restarts real applications with it.
param([Parameter(Mandatory = $true)][string]$Root, [switch]$Required, [switch]$Restart)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'Cua-Driver.ps1')
$result = Test-CuaDriver $Root (Install-CuaDriver $Root) -Restart:$Restart
if ($result -eq 'failed') { throw 'This Cua Driver does not work with this Nexus version.' }
if ($Required -and $result -ne 'passed') { throw 'This Cua Driver could not be tested.' }
