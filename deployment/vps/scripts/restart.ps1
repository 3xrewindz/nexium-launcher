. (Join-Path $PSScriptRoot "common.ps1")
Assert-Administrator

Write-Host "Restarting NexiumFN services..."
& (Join-Path $PSScriptRoot "stop.ps1")
Start-Sleep -Seconds 2
& (Join-Path $PSScriptRoot "start.ps1")
