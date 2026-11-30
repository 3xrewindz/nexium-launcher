param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

. (Join-Path $PSScriptRoot "common.ps1")
Assert-Administrator
$Root = (Resolve-Path $Root).Path
$Logs = Join-Path $Root "logs"
New-Item -ItemType Directory -Path $Logs -Force | Out-Null

$backendScript = Join-Path $Root "scripts\run-backend.ps1"
$botScript = Join-Path $Root "scripts\run-bot.ps1"
foreach ($path in @($backendScript, $botScript)) {
  if (-not (Test-Path -LiteralPath $path)) { throw "Missing service runner: $path" }
}

function Register-NexiumTask {
  param([string]$Name, [string]$Runner, [string]$Description)

  $action = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Runner`"" `
    -WorkingDirectory $Root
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
    -Description $Description `
    -Force | Out-Null

  $registered = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
  if (-not $registered) { throw "Task registration verification failed: $Name was not found after registration." }
  if ([string]$registered.Principal.UserId -notmatch "SYSTEM") { throw "Task registration verification failed: $Name is not running as SYSTEM." }
  if ($registered.Settings.MultipleInstances -ne "IgnoreNew") { throw "Task registration verification failed: $Name does not prevent duplicate instances." }
  Write-Host "Registered and verified scheduled task: $Name"
}

Register-NexiumTask -Name $BackendTask -Runner $backendScript -Description "NexiumFN persistent Fortnite/XMPP/matchmaking backend"
Register-NexiumTask -Name $BotTask -Runner $botScript -Description "NexiumFN Discord bot (Gateway, comma-prefix commands)"

foreach ($name in @($BackendTask, $BotTask)) {
  if (-not (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue)) {
    throw "Required scheduled task is missing after installation: $name"
  }
}

Write-Host ""
Write-Host "NexiumFN services are installed. Start them with start.bat."
Write-Host "Tasks run as SYSTEM, start at boot, and restart after a crash."
Write-Host "Logs: $Logs"
