# Adds or removes a Windows Defender folder exclusion for JAM's own folder.
#
# This is the standard, documented, user-consented way to stop a legitimate
# program being quarantined (Add-MpPreference -ExclusionPath). It does NOT
# disable Defender, turn off real-time protection, or stop scanning anything
# outside the one folder the user chose. It only tells Defender to trust files
# in that folder. The user approves it, and it runs with their consent through
# the normal Windows elevation (UAC) prompt. "remove" undoes it.
param(
  [Parameter(Mandatory=$true)][ValidateSet('add','remove')] [string] $Action,
  [Parameter(Mandatory=$true)] [string] $Path
)
$ErrorActionPreference = 'Stop'
try {
  $full = [System.IO.Path]::GetFullPath($Path)
  if (-not (Test-Path $full)) { Write-Error "Folder not found: $full"; exit 2 }
  if ($Action -eq 'add') {
    Add-MpPreference -ExclusionPath $full
    Write-Output "Added Defender exclusion for $full"
  } else {
    Remove-MpPreference -ExclusionPath $full
    Write-Output "Removed Defender exclusion for $full"
  }
  exit 0
} catch {
  Write-Error $_.Exception.Message
  exit 1
}
