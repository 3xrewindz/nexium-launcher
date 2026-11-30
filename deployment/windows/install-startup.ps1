param(
  [string]$Root = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot))
)

# Run elevated. Registers two hidden startup tasks with restart-on-failure.
$ErrorActionPreference = "Stop"
$Root = (Resolve-Path $Root).Path
$Node = (Get-Command node.exe -ErrorAction Stop).Source
$Logs = Join-Path $Root "logs"
New-Item -ItemType Directory -Path $Logs -Force | Out-Null

function Register-NexiumTask {
  param(
    [string]$Name,
    [string]$Script,
    [string]$LogName
  )

  $argument = "/d /c `"`"$Node`" `"$Script`" >> `"$Logs\$LogName`" 2>&1`""
  $action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument $argument -WorkingDirectory (Join-Path $Root "backend")
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew

  Register-ScheduledTask `
    -TaskName $Name `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Description "Nexium persistent service ($Name)" `
    -Force | Out-Null

  Write-Host "Registered $Name"
}

Register-NexiumTask -Name "Nexium Discord Bot" -Script (Join-Path $Root "backend\dist\bot\standalone.js") -LogName "bot.log"
Register-NexiumTask -Name "Nexium Game Backend" -Script (Join-Path $Root "backend\dist\index.js") -LogName "backend.log"

Write-Host ""
Write-Host "Startup tasks registered. They run as SYSTEM and restart after failure."
Write-Host "Start them now with:"
Write-Host '  Start-ScheduledTask -TaskName "Nexium Discord Bot"'
Write-Host '  Start-ScheduledTask -TaskName "Nexium Game Backend"'
Write-Host "Logs: $Logs"
