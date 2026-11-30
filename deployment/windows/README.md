# Nexium Windows VPS setup

This package is ready to copy to the Windows Server VPS. The website and normal
website API remain on Vercel; the VPS runs only persistent game services and the
Discord bot.

## What is still required from the operator

1. VPS public hostname or IPv4 address.
2. Windows administrator username.
3. The public IPv4 address of the operator PC, so SSH can be restricted.
4. Confirmation of any existing Nexium/game service directory and service names.

Do not put the SSH private key, bot token, Discord client secret or database
password in GitHub or this chat.

## 1. SSH

Run `install-ssh-key.ps1` in an elevated PowerShell on the VPS:

```powershell
.\install-ssh-key.ps1 -TrustedIp 203.0.113.10
```

Use the operator PC's current public IPv4 address. The script installs the
public key for administrator logins, starts `sshd`, sets PowerShell as the
default shell and restricts TCP 22 to that address. It does not open SSH to the
whole internet.

From the operator PC:

```powershell
ssh -i "$env:USERPROFILE\.ssh\nexium_vps_ed25519" -o IdentitiesOnly=yes Administrator@<VPS-HOST>
```

The private key must remain on the operator PC.

## 2. Environment

Copy the built project to a dedicated directory on the VPS, for example
`C:\Nexium`. Copy `backend/config/.env.bot.example` to
`backend/config/.env.bot` and fill in the real bot token and Neon connection
string. Copy the existing game backend environment to `backend/config/.env`.

Restrict both files:

```powershell
icacls C:\Nexium\backend\config\.env.bot /inheritance:r /grant "SYSTEM:F" /grant "Administrators:F"
icacls C:\Nexium\backend\config\.env /inheritance:r /grant "SYSTEM:F" /grant "Administrators:F"
```

The bot uses `backend/config/.env.bot`; it does not receive the game database
credentials or website session secrets from a browser or the launcher.

## 3. Start manually

From `C:\Nexium`:

```bat
start-nexium.bat
```

This starts the Discord bot and the persistent game backend in separate windows
and writes `logs\bot.log` and `logs\backend.log`.

## 4. Automatic startup and crash restart

In an elevated PowerShell:

```powershell
.\deployment\windows\install-startup.ps1
```

This registers two hidden scheduled tasks that run as `SYSTEM`, start at boot,
and restart after failure. Verify them with:

```powershell
Get-ScheduledTask -TaskName "Nexium*"
Get-ScheduledTaskInfo -TaskName "Nexium Discord Bot"
Get-Content C:\Nexium\logs\bot.log -Tail 50
```

## 5. Firewall

Only expose the game ports that the existing game services require. Do not
expose PostgreSQL, the Discord bot token, or the website backend to the public
internet. Keep the website API on Vercel.

## 6. Verification after a reboot

After restarting the VPS, check:

```powershell
Get-Service sshd
Get-ScheduledTask -TaskName "Nexium*"
Get-Content C:\Nexium\logs\bot.log -Tail 50
Get-Content C:\Nexium\logs\backend.log -Tail 50
```

The bot should sign in and the game backend should report its listening ports.
No service is considered verified on the VPS until this is done with the real
host.
