. (Join-Path $PSScriptRoot "common.ps1")

New-Item -ItemType Directory -Path $Logs -Force | Out-Null
Set-Location $Backend
$log = Join-Path $Logs "bot.log"

while ($true) {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $node) {
    "[$(Get-Date -Format o)] node.exe was not found in PATH. Install Node.js 20+." | Out-File -LiteralPath $log -Append -Encoding utf8
    Start-Sleep -Seconds 30
    continue
  }
  if ((Test-Path -LiteralPath $log) -and ((Get-Item -LiteralPath $log).Length -gt 50MB)) {
    Move-Item -LiteralPath $log -Destination "$log.1" -Force
  }
  "[$(Get-Date -Format o)] Starting Nexium Discord bot" | Out-File -LiteralPath $log -Append -Encoding utf8
  & $node "dist\bot\standalone.js" *>> $log
  $code = $LASTEXITCODE
  "[$(Get-Date -Format o)] Nexium Discord bot exited with code $code; restarting in 10 seconds" | Out-File -LiteralPath $log -Append -Encoding utf8
  Start-Sleep -Seconds 10
}
