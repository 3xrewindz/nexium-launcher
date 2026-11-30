. (Join-Path $PSScriptRoot "common.ps1")

$envValues = Read-NexiumEnv $EnvFile
$port = Get-NexiumPort $envValues "PORT" 5555
$xmppPort = Get-NexiumPort $envValues "XMPP_PORT" 5434
$matchmakerPort = Get-NexiumPort $envValues "MATCHMAKER_PORT" 5135
$backendHealthy = Test-NexiumHealth -Port $port
$backendState = Get-NexiumTaskState $BackendTask
$botState = Get-NexiumTaskState $BotTask

Write-Host "============================================================"
Write-Host "  NexiumFN service status"
Write-Host "============================================================"
Write-Host ("  Backend task   {0}" -f $backendState)
Write-Host ("  Bot task       {0}" -f $botState)
Write-Host ("  HTTP health    {0} (port {1})" -f ($(if ($backendHealthy) { "OK" } else { "DOWN" }), $port))
Write-Host ("  XMPP port      {0} (port {1})" -f ($(if (Test-NexiumPort -Port $xmppPort) { "OK" } else { "DOWN" }), $xmppPort))
Write-Host ("  Matchmaker     {0} (port {1})" -f ($(if (Test-NexiumPort -Port $matchmakerPort) { "OK" } else { "DOWN" }), $matchmakerPort))
Write-Host ""

if ($backendState -ne "not installed") {
  try {
    $info = Get-ScheduledTaskInfo -TaskName $BackendTask
    Write-Host ("  Last backend run: {0}; result: {1}" -f $info.LastRunTime, $info.LastTaskResult)
  } catch { }
}
if ($botState -ne "not installed") {
  try {
    $info = Get-ScheduledTaskInfo -TaskName $BotTask
    Write-Host ("  Last bot run: {0}; result: {1}" -f $info.LastRunTime, $info.LastTaskResult)
  } catch { }
}
Show-LogTail "backend.log" 12
Show-LogTail "bot.log" 12

if (-not $backendHealthy -or $backendState -ne "Running") { exit 1 }
exit 0
