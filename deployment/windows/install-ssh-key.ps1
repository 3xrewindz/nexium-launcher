param(
  [Parameter(Mandatory = $true)][string]$TrustedIp
)

# Run this in an elevated PowerShell window on the Windows Server VPS.
# The private key stays on the operator's computer; only this public key is
# installed here.

$ErrorActionPreference = "Stop"
$PublicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKTn13atdILJtv8WvHiifZcT1+Tm0qLRY/mUkQj8909m nexium-vps-2026"

$capability = Get-WindowsCapability -Online -Name "OpenSSH.Server*" | Select-Object -First 1
if ($capability.State -ne "Installed") {
  Write-Host "Installing OpenSSH Server..."
  Add-WindowsCapability -Online -Name $capability.Name | Out-Null
}

Set-Service -Name sshd -StartupType Automatic
Start-Service sshd

$keyDir = Join-Path $env:ProgramData "ssh"
$keyFile = Join-Path $keyDir "administrators_authorized_keys"
New-Item -ItemType Directory -Path $keyDir -Force | Out-Null
if (-not (Test-Path -LiteralPath $keyFile)) {
  New-Item -ItemType File -Path $keyFile | Out-Null
}
if (-not (Select-String -LiteralPath $keyFile -SimpleMatch $PublicKey -Quiet)) {
  Add-Content -LiteralPath $keyFile -Value $PublicKey -Encoding ascii
}

# OpenSSH on Windows refuses administrator keys with inherited permissions.
icacls $keyFile /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F" | Out-Null

# Keep port 22 closed to the public internet. Use the operator's current public
# IPv4 address (or a VPN/office range) in -TrustedIp.
$ruleName = "Nexium SSH"
Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule `
  -Name $ruleName `
  -DisplayName "Nexium SSH (trusted source only)" `
  -Enabled True `
  -Direction Inbound `
  -Action Allow `
  -Protocol TCP `
  -LocalPort 22 `
  -RemoteAddress $TrustedIp | Out-Null

# PowerShell is the interactive shell for the operator session.
$openSshKey = "HKLM:\SOFTWARE\OpenSSH"
New-Item -Path $openSshKey -Force | Out-Null
New-ItemProperty -Path $openSshKey -Name DefaultShell `
  -Value "C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -PropertyType String -Force | Out-Null

Write-Host ""
Write-Host "OpenSSH is configured."
Write-Host "Service status:"
Get-Service sshd | Format-Table Name, Status, StartType
Write-Host "SSH is allowed only from: $TrustedIp"
Write-Host "Verify from the operator PC with:"
Write-Host '  ssh -i "$env:USERPROFILE\.ssh\nexium_vps_ed25519" -o IdentitiesOnly=yes Administrator@<VPS-HOST>'
