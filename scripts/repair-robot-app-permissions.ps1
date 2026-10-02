# Scoped recovery for apps/robot-app. No recursive ownership/ACL changes,
# no deletion/reinitialization, and no Everyone:FullControl grants.
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$Repair,
    [switch]$TakeOwnership
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$target = Join-Path $repoRoot 'apps\robot-app'
$icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
$takeown = Join-Path $env:SystemRoot 'System32\takeown.exe'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

$item = Get-Item -LiteralPath $target -Force
if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Refusing to change a non-directory or a reparse point.'
}

$originalAcl = $null
$readable = $false
try {
    $originalAcl = Get-Acl -LiteralPath $target
    $null = Get-ChildItem -LiteralPath $target -Force
    $readable = $true
} catch [UnauthorizedAccessException] {
    Write-Warning 'The directory ACL or contents cannot be read. Its contents are NOT assumed empty.'
}

Write-Output "Target: $target"
Write-Output "Identity: $($identity.Name); elevated: $isAdmin; readable: $readable"
if (-not $Repair) {
    Write-Output 'Check only. To recover: run an elevated PowerShell with -Repair.'
    Write-Output 'If ownership is also inaccessible, explicitly add -TakeOwnership.'
    return
}
# -WhatIf stays read-only and is useful even without administrator rights.
if (-not $PSCmdlet.ShouldProcess($target, 'Restore parent ACL inheritance on this directory only')) {
    return
}
if (-not $isAdmin) {
    throw 'Administrator privileges are required. No permissions have been changed.'
}
if ($null -eq $originalAcl -and -not $TakeOwnership) {
    throw 'Cannot back up the original ACL. Recovery requires explicit -TakeOwnership.'
}

$backupDir = Join-Path $repoRoot ('tmp\robot-app-permissions\' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
$null = New-Item -ItemType Directory -Path $backupDir -Force
$record = [ordered]@{
    Target = $target
    Identity = $identity.Name
    StartedAt = (Get-Date).ToString('o')
    OriginalAclAvailable = ($null -ne $originalAcl)
    OriginalOwner = if ($null -ne $originalAcl) { $originalAcl.Owner } else { $null }
    OriginalSddl = if ($null -ne $originalAcl) { $originalAcl.Sddl } else { $null }
    TakeOwnershipRequested = [bool]$TakeOwnership
    Scope = 'Directory only; descendants are not reset'
}
$record | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $backupDir 'before.json') -Encoding UTF8

if ($null -ne $originalAcl) {
    & $icacls $target /save (Join-Path $backupDir 'acl-before.txt')
    if ($LASTEXITCODE -ne 0) { throw 'ACL backup failed; recovery stopped.' }
} else {
    Write-Warning "Original ACL is inaccessible; before.json records that no recoverable snapshot exists. Evidence: $backupDir"
}

if ($TakeOwnership) {
    & $takeown /f $target
    if ($LASTEXITCODE -ne 0) { throw 'Ownership recovery failed.' }
}

# /reset is deliberately NOT /T: only the inaccessible directory is changed.
# The existing apps parent grants Modify to authenticated users and retains
# SYSTEM/Administrators rights. No global permissions are broadened.
& $icacls $target /reset
if ($LASTEXITCODE -ne 0) { throw 'Directory ACL reset failed.' }
& $icacls $target /inheritance:e
if ($LASTEXITCODE -ne 0) { throw 'Enabling ACL inheritance failed.' }

$after = Get-Acl -LiteralPath $target
$children = @(Get-ChildItem -LiteralPath $target -Force)
$after.Sddl | Set-Content -LiteralPath (Join-Path $backupDir 'after-sddl.txt') -Encoding UTF8
Write-Output "Recovered directory access. Top-level entries: $($children.Count). Evidence: $backupDir"
Write-Output 'If a child is still inaccessible, inspect that child separately; this script does not change descendants.'
