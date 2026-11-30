. (Join-Path $PSScriptRoot "common.ps1")
Assert-Administrator

# Task Scheduler can terminate the PowerShell wrapper without terminating its
# Node child. Capture only children of our own exact wrapper scripts before
# stopping the tasks, then verify the command line again before ending them.
$lingeringChildren = @()
try {
  $wrappers = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -and $_.CommandLine.Contains($Root) -and
      ($_.CommandLine.Contains("run-backend.ps1") -or $_.CommandLine.Contains("run-bot.ps1"))
    }
  foreach ($wrapper in $wrappers) {
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($wrapper.ProcessId)" -ErrorAction SilentlyContinue
    foreach ($child in $children) {
      if ($child.Name -eq "node.exe" -and $child.CommandLine -and
          ($child.CommandLine.Contains("dist\index.js") -or $child.CommandLine.Contains("dist\bot\standalone.js"))) {
        $lingeringChildren += [pscustomobject]@{ Id = [int]$child.ProcessId; CommandLine = [string]$child.CommandLine }
      }
    }
  }
} catch {
  Write-Host "[WARN] Could not inspect Nexium child processes; only scheduled tasks will be stopped." -ForegroundColor Yellow
}

Write-Host "Stopping NexiumFN scheduled tasks..."
$found = $false
foreach ($task in @($BackendTask, $BotTask)) {
  $state = Get-NexiumTaskState $task
  if ($state -eq "not installed") {
    Write-Host "  $task is not installed"
    continue
  }
  $found = $true
  if ($state -eq "Running") {
    Stop-ScheduledTask -TaskName $task
    Write-Host "  Stopped $task"
  } else {
    Write-Host "  $task is already $state"
  }
}

if (-not $found -and $lingeringChildren.Count -eq 0) {
  Write-Host "No Nexium scheduled tasks or Nexium child processes are running. Nothing was stopped."
  exit 0
}

Start-Sleep -Seconds 2
foreach ($child in ($lingeringChildren | Sort-Object Id -Unique)) {
  $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($child.Id)" -ErrorAction SilentlyContinue
  if ($process -and $process.Name -eq "node.exe" -and $process.CommandLine -eq $child.CommandLine) {
    Stop-Process -Id $child.Id -Force -ErrorAction SilentlyContinue
    Write-Host "  Stopped Nexium Node process $($child.Id)"
  }
}

$envValues = Read-NexiumEnv $EnvFile
$port = Get-NexiumPort $envValues "PORT" 5555
Start-Sleep -Seconds 2
if (Test-NexiumHealth -Port $port) {
  Write-Host "[WARN] Port $port still answers after stopping the task. It may be another process; this script does not kill unrelated processes." -ForegroundColor Yellow
} else {
  Write-Host "Backend is offline."
}
