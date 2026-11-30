param(
  [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
  [string]$Output = (Join-Path $PSScriptRoot "Nexium-VPS")
)

$ErrorActionPreference = "Stop"
$ProjectRoot = (Resolve-Path $ProjectRoot).Path
$backend = Join-Path $ProjectRoot "backend"
$arena = Join-Path $ProjectRoot "arena"
$source = $PSScriptRoot

foreach ($path in @(
  (Join-Path $backend "dist\index.js"),
  (Join-Path $backend "dist\bot\standalone.js"),
  (Join-Path $arena "dist")
)) {
  if (-not (Test-Path -LiteralPath $path)) { throw "Build output missing: $path. Run the backend and arena builds first." }
}

if (Test-Path -LiteralPath $Output) { Remove-Item -LiteralPath $Output -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $Output "scripts") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Output "runtime\backend") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Output "runtime\backend\database") -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Output "runtime\arena") -Force | Out-Null

foreach ($file in @("install.bat", "start.bat", "stop.bat", "restart.bat", "status.bat", ".env.example", ".env.bot.example", "README.md")) {
  Copy-Item -LiteralPath (Join-Path $source $file) -Destination (Join-Path $Output $file)
}
Copy-Item -Path (Join-Path $source "scripts\*") -Destination (Join-Path $Output "scripts") -Recurse
Copy-Item -LiteralPath (Join-Path $backend "dist") -Destination (Join-Path $Output "runtime\backend\dist") -Recurse
Copy-Item -LiteralPath (Join-Path $backend "package.json") -Destination (Join-Path $Output "runtime\backend\package.json")
Copy-Item -LiteralPath (Join-Path $backend "package-lock.json") -Destination (Join-Path $Output "runtime\backend\package-lock.json")
Copy-Item -LiteralPath (Join-Path $ProjectRoot "website\database\migrations") -Destination (Join-Path $Output "runtime\backend\database\migrations") -Recurse
Copy-Item -LiteralPath (Join-Path $arena "dist") -Destination (Join-Path $Output "runtime\arena\dist") -Recurse
Copy-Item -LiteralPath (Join-Path $arena "package.json") -Destination (Join-Path $Output "runtime\arena\package.json")

# Never ship local secrets, source maps, databases or logs.
Get-ChildItem -LiteralPath $Output -Recurse -File |
  Where-Object { $_.Name -match '^\.env($|\.)' -and $_.Name -notmatch '\.example$' } |
  Remove-Item -Force
Get-ChildItem -LiteralPath $Output -Recurse -File -Filter '*.map' | Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem -LiteralPath $Output -Recurse -File -Filter '*.test.*' | Remove-Item -Force -ErrorAction SilentlyContinue

Write-Host "Prepared: $Output"
Write-Host "Do not add secrets to this folder before uploading."
