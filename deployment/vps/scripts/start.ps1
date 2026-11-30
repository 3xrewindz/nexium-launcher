. (Join-Path $PSScriptRoot "common.ps1")

function Stop-WithMessage([string]$Message) {
  Write-Host ""
  Write-Host "[FAILED] $Message" -ForegroundColor Red
  exit 1
}

# Report missing configuration before the elevation check so a first-time user
# sees the actual remedy instead of an unrelated "run as Administrator" error.
if (-not (Test-Path -LiteralPath $EnvFile)) {
  Stop-WithMessage "Nexium has not been configured. Run install.bat as Administrator, then run start.bat."
}
if (-not (Test-Path -LiteralPath $BotEnvFile)) {
  Stop-WithMessage "Nexium bot configuration is missing. Run install.bat as Administrator, then run start.bat."
}

Assert-Administrator

Write-Host "============================================================"
Write-Host "  Starting NexiumFN services"
Write-Host "============================================================"
Write-Host ""

$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { Stop-WithMessage "Node.js 20+ was not found in PATH. Run install.bat first." }
if (-not (Test-Path -LiteralPath (Join-Path $Backend "node_modules"))) {
  Stop-WithMessage "Dependencies are missing. Run install.bat first."
}
if (-not (Test-Path -LiteralPath (Join-Path $Backend "dist\index.js"))) {
  Stop-WithMessage "The game backend build is missing: runtime\backend\dist\index.js"
}
if (-not (Test-Path -LiteralPath (Join-Path $Backend "dist\bot\standalone.js"))) {
  Stop-WithMessage "The bot build is missing: runtime\backend\dist\bot\standalone.js"
}
if (-not (Test-Path -LiteralPath (Join-Path $Backend "database\migrations\010_shop_admin.sql"))) {
  Stop-WithMessage "The database migrations are missing from runtime\backend\database\migrations."
}
$envValues = Read-NexiumEnv $EnvFile
$botValues = Read-NexiumEnv $BotEnvFile
$missing = @(Get-NexiumMissingConfig -Environment $envValues -Bot $botValues)
if ($missing.Count -gt 0) {
  Stop-WithMessage "Nexium configuration is incomplete or invalid: $($missing -join ', '). Run install.bat as Administrator to repair it."
}

$port = Get-NexiumPort $envValues "PORT" 5555
$xmppPort = Get-NexiumPort $envValues "XMPP_PORT" 5434
$matchmakerPort = Get-NexiumPort $envValues "MATCHMAKER_PORT" 5135

$alreadyHealthy = Test-NexiumHealth -Port $port
$backendState = Get-NexiumTaskState $BackendTask
if ($alreadyHealthy -and $backendState -eq "Running") {
  Write-Host "[OK] Nexium backend is already running on port $port; not starting a duplicate." -ForegroundColor Green
} else {
  if ($alreadyHealthy) {
    Stop-WithMessage "Port $port is already serving another process. Stop it before starting Nexium."
  }
  if ($backendState -eq "not installed" -or (Get-NexiumTaskState $BotTask) -eq "not installed") {
    Write-Host "Scheduled tasks are not installed; registering them..."
    & (Join-Path $PSScriptRoot "install-startup.ps1") -Root $Root
  }
}

Write-Host "Checking database connectivity..."
$dbCheck = Invoke-NexiumProcess -FilePath $node -Arguments @((Join-Path $PSScriptRoot "check-db.js")) -WorkingDirectory $Backend -Environment @{ PGSSLMODE = "verify-full" } -TimeoutMs 60000
if ($dbCheck.StdOut) { Write-Host $dbCheck.StdOut }
if ($dbCheck.StdErr) { Write-Host $dbCheck.StdErr }
if ($dbCheck.TimedOut) {
  Stop-WithMessage "The database connectivity check did not finish within 60 seconds. Check the Neon database and run install.bat as Administrator if the connection string needs to be replaced."
}
if ($dbCheck.ExitCode -ne 0) {
  Stop-WithMessage "Database connectivity failed. Check the Neon database and run install.bat as Administrator if the connection string needs to be replaced."
}

if (-not $alreadyHealthy) {
  Write-Host "Starting Nexium Game Backend task..."
  Start-ScheduledTask -TaskName $BackendTask
  if (-not (Wait-NexiumHealth -Port $port -TimeoutSeconds 90)) {
    Show-LogTail "backend.log" 40
    Stop-WithMessage "The backend did not become healthy on http://127.0.0.1:$port/healthz within 90 seconds."
  }
}

if ((Get-NexiumTaskState $BotTask) -eq "not installed") {
  Write-Host "Registering the missing Discord bot task..."
  & (Join-Path $PSScriptRoot "install-startup.ps1") -Root $Root
}
if ((Get-NexiumTaskState $BotTask) -ne "Running") {
  Write-Host "Starting Nexium Discord Bot task..."
  Start-ScheduledTask -TaskName $BotTask
}

Write-Host "Waiting for the Discord bot gateway connection..."
$botReady = Wait-NexiumBotReady -TimeoutSeconds 35

$xmppReady = $false
$matchmakerReady = $false
for ($i = 0; $i -lt 30; $i++) {
  $xmppReady = Test-NexiumPort -Port $xmppPort
  $matchmakerReady = Test-NexiumPort -Port $matchmakerPort
  if ($xmppReady -and $matchmakerReady) { break }
  Start-Sleep -Seconds 1
}

Write-Host ""
Write-Host "Service health:"
Write-Host ("  Backend      {0}  http://127.0.0.1:{1}/healthz" -f ($(if (Test-NexiumHealth -Port $port) { "OK" } else { "DOWN" }), $port))
Write-Host ("  XMPP         {0}  port {1}" -f ($(if ($xmppReady) { "OK" } else { "DOWN" }), $xmppPort))
Write-Host ("  Matchmaker   {0}  port {1}" -f ($(if ($matchmakerReady) { "OK" } else { "DOWN" }), $matchmakerPort))
Write-Host ("  Discord Bot  {0}" -f ($(if ($botReady) { "OK" } else { "STARTING" })))
Write-Host ""
Write-Host "Logs: $Logs"
Write-Host "Run status.bat at any time. stop.bat stops only these two tasks."

if (-not $botReady) {
  Show-LogTail "bot.log" 30
  Write-Host "[WARN] The bot task is running, but no fresh gateway sign-in was seen yet. Check bot.log above." -ForegroundColor Yellow
}
if (-not $xmppReady -or -not $matchmakerReady) {
  Show-LogTail "backend.log" 30
  Write-Host "[WARN] The backend is healthy but the XMPP/matchmaker listeners did not answer yet. Check the log above." -ForegroundColor Yellow
}
