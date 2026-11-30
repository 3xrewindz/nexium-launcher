param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [Parameter(Mandatory = $true)][string]$AppExe,
  [Parameter(Mandatory = $true)][int]$ParentPid
)

$ErrorActionPreference = "Stop"
$log = Join-Path $env:TEMP "nexium-updater.log"

function Write-Log([string]$Message) {
  $line = "$(Get-Date -Format o) $Message"
  Add-Content -Path $log -Value $line -Encoding utf8
}

try {
  Write-Log "updater started; waiting for launcher PID $ParentPid"
  Wait-Process -Id $ParentPid -Timeout 30 -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 700

  if (-not (Test-Path -LiteralPath $Installer)) {
    throw "downloaded installer not found"
  }
  if (-not (Test-Path -LiteralPath $AppExe)) {
    throw "launcher executable not found"
  }

  $appDir = Split-Path -Parent $AppExe
  $backupDir = Join-Path $env:TEMP ("Nexium-backup-" + [Guid]::NewGuid().ToString("N"))
  Write-Log "backing up current launcher to $backupDir"
  Copy-Item -LiteralPath $appDir -Destination $backupDir -Recurse -Force

  try {
    Write-Log "running installer"
    $install = Start-Process -FilePath $Installer -ArgumentList "/S" -PassThru -Wait
    if ($install.ExitCode -ne 0) {
      throw "installer exited with code $($install.ExitCode)"
    }
    Write-Log "installer finished"
  } catch {
    Write-Log "installer failed; restoring previous launcher"
    if (Test-Path -LiteralPath $backupDir) {
      robocopy $backupDir $appDir /MIR /R:2 /W:1 | Out-Null
    }
    throw
  } finally {
    if (Test-Path -LiteralPath $backupDir) {
      Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  Write-Log "starting updated launcher"
  Start-Process -FilePath $AppExe
  Write-Log "updater finished"
  exit 0
} catch {
  Write-Log "update failed: $($_.Exception.Message)"
  # Restore the backup before relaunching, so a partial installer can never
  # leave the player without a working launcher.
  if ($backupDir -and (Test-Path -LiteralPath $backupDir)) {
    robocopy $backupDir $appDir /MIR /R:2 /W:1 | Out-Null
    Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $AppExe) {
    Start-Process -FilePath $AppExe
  }
  exit 1
}
