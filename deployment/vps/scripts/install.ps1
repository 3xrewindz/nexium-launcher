param(
  [switch]$TestMode
)

. (Join-Path $PSScriptRoot "common.ps1")

if ($TestMode) {
  Write-Host "[TEST MODE] Administrator check and scheduled-task registration are skipped." -ForegroundColor Yellow
} else {
  Assert-Administrator
}

function Stop-Install([string]$Message) {
  Write-Host ""
  Write-Host "[FAILED] $Message" -ForegroundColor Red
  exit 1
}

function Read-NexiumYesNo {
  param([string]$Prompt, [bool]$DefaultYes = $true)
  $suffix = if ($DefaultYes) { "[Y/n]" } else { "[y/N]" }
  $answer = Read-Host "$Prompt $suffix"
  if ([string]::IsNullOrWhiteSpace($answer)) { return $DefaultYes }
  return ($answer -notmatch "^(n|no)$")
}

function Test-DatabaseCandidate {
  param([string]$Candidate)
  $check = Test-NexiumDatabaseUrl $Candidate
  if (-not $check.Valid) {
    Write-Host "[FAILED] $($check.Reason)" -ForegroundColor Red
    return $null
  }

  Write-Host ("Testing database at {0}/{1}..." -f $check.Host, $check.Database)
  $result = Test-NexiumDatabaseConnection -Node $script:Node -TestScript $script:DatabaseTest -Url $check.Url
  if (-not $result.Ok) {
    Write-Host "[FAILED] The database connection test failed." -ForegroundColor Red
    if ($result.Output) { Write-Host $result.Output }
    return $null
  }
  if ($result.StdOut) { Write-Host $result.StdOut }
  if ($result.StdErr) {
    # Node.js warnings (for example pg SSL deprecation notices) go to stderr
    # but do not change the exit code. Surface them without failing the test.
    Write-Host "Node.js reported the following notice (not a failure):" -ForegroundColor DarkYellow
    Write-Host $result.StdErr
  }
  Write-Host "[OK] Database connection verified." -ForegroundColor Green
  return $check
}

Write-Host "============================================================"
Write-Host "  NexiumFN VPS installer"
Write-Host "  Root: $Root"
Write-Host "============================================================"

$Node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $Node) {
  Write-Host "Node.js was not found. Trying winget..."
  $winget = (Get-Command winget.exe -ErrorAction SilentlyContinue).Source
  if ($winget) {
    & $winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
    $Node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  }
}
if (-not $Node) {
  Stop-Install "Node.js 20+ is required. Install it from https://nodejs.org/ and run install.bat again."
}
$version = & $Node --version
$major = 0
if ($version -match "^v?(\d+)") { $major = [int]$matches[1] }
if ($major -lt 20) {
  Stop-Install "Node.js 20 or newer is required. Found $version."
}
Write-Host "Node.js: $version"

foreach ($path in @(
  (Join-Path $Backend "package.json"),
  (Join-Path $Backend "dist\index.js"),
  (Join-Path $Backend "dist\bot\standalone.js"),
  (Join-Path $Backend "dist\db\migrate.js"),
  (Join-Path $Backend "database\migrations\010_shop_admin.sql"),
  (Join-Path $Root "runtime\arena\package.json"),
  (Join-Path $Root ".env.example"),
  (Join-Path $Root ".env.bot.example"),
  (Join-Path $PSScriptRoot "test-db.js")
)) {
  if (-not (Test-Path -LiteralPath $path)) { Stop-Install "The package is incomplete: missing $path" }
}

New-Item -ItemType Directory -Path (Join-Path $Backend "config") -Force | Out-Null
New-Item -ItemType Directory -Path $Logs -Force | Out-Null

# Install runtime dependencies before asking for credentials. The connection
# test uses the packaged pg module and never writes secrets to a log.
Push-Location $Backend
try {
  Write-Host "Installing production dependencies..."
  & npm ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Stop-Install "npm ci failed with exit code $LASTEXITCODE" }
} finally {
  Pop-Location
}

$envTemplate = Join-Path $Root ".env.example"
$botTemplate = Join-Path $Root ".env.bot.example"
$envLines = @()
$botLines = @()
if (Test-Path -LiteralPath $EnvFile) {
  $envLines = @(Get-Content -LiteralPath $EnvFile)
} else {
  $envLines = @(Get-Content -LiteralPath $envTemplate)
}
if (Test-Path -LiteralPath $BotEnvFile) {
  $botLines = @(Get-Content -LiteralPath $BotEnvFile)
} else {
  $botLines = @(Get-Content -LiteralPath $botTemplate)
}

$existingEnv = Read-NexiumEnv $EnvFile
$existingBot = Read-NexiumEnv $BotEnvFile
$existingDb = Test-NexiumDatabaseUrl ([string]$existingEnv["DATABASE_URL"])
$existingTokenValid = Test-NexiumDiscordBotToken ([string]$existingBot["DISCORD_BOT_TOKEN"])
$hasExistingCredentials = (Test-Path -LiteralPath $EnvFile) -and
  (Test-Path -LiteralPath $BotEnvFile) -and
  $existingDb.Valid -and
  $existingTokenValid -and
  (Test-NexiumSecretValue ([string]$existingEnv["CLIENT_SECRET"]) 32) -and
  (Test-NexiumSecretValue ([string]$existingEnv["PLATFORM_JWT_SECRET"]) 32) -and
  (Test-NexiumSecretValue ([string]$existingEnv["GAME_SERVER_API_KEY"]) 48)

$reuse = $false
if ($hasExistingCredentials) {
  Write-Host ""
  Write-Host "Existing Nexium configuration was found."
  Write-Host "Existing valid secrets and the Discord bot token will be preserved unless you choose to replace them."
  $reuse = Read-NexiumYesNo -Prompt "Reuse the existing configuration?" -DefaultYes $true
  if (-not $reuse) {
    $confirmation = Read-Host "Type YES to replace the existing configuration and generate new secrets"
    if ($confirmation -ne "YES") {
      Stop-Install "Installation cancelled. The existing configuration was not changed."
    }
  }
}

$dbUrl = ""
$botToken = ""
$publicHost = ""
$clientSecret = ""
$jwtSecret = ""
$gameServerApiKey = ""

# Preserve every valid existing value. A complete working configuration is only
# replaced after the explicit YES confirmation above. An incomplete
# configuration is filled in without silently replacing secrets that still
# pass validation.
$replaceExisting = $hasExistingCredentials -and -not $reuse
if (-not $replaceExisting) {
  $dbUrl = [string]$existingEnv["DATABASE_URL"]
  $botToken = [string]$existingBot["DISCORD_BOT_TOKEN"]
  $publicHost = Get-NexiumPublicHostname ([string]$existingEnv["PUBLIC_BASE_URL"])
  $clientSecret = [string]$existingEnv["CLIENT_SECRET"]
  $jwtSecret = [string]$existingEnv["PLATFORM_JWT_SECRET"]
  $gameServerApiKey = [string]$existingEnv["GAME_SERVER_API_KEY"]
}

$script:Node = $Node
$script:DatabaseTest = Join-Path $PSScriptRoot "test-db.js"

Write-Host ""
Write-Host "Database configuration"
if ($dbUrl) {
  $dbCheck = Test-DatabaseCandidate $dbUrl
  if (-not $dbCheck) {
    Write-Host "The saved database connection could not be verified. Enter a working connection string." -ForegroundColor Yellow
    $dbUrl = ""
  } else {
    $dbUrl = $dbCheck.Url
  }
}

while (-not $dbUrl) {
  $candidate = Read-NexiumSecretText "Neon PostgreSQL connection string (input hidden)"
  if ([string]::IsNullOrWhiteSpace($candidate)) {
    Write-Host "A connection string is required." -ForegroundColor Yellow
    continue
  }
  $dbCheck = Test-DatabaseCandidate $candidate
  if ($dbCheck) { $dbUrl = $dbCheck.Url }
  else { Write-Host "Try again with the complete Neon connection string." -ForegroundColor Yellow }
}

Write-Host ""
Write-Host "Public game endpoint"
if (-not $publicHost) {
  while (-not $publicHost) {
    $rawHost = Read-Host "Public VPS hostname or IPv4 address (for example game.example.com)"
    $publicHost = Test-NexiumPublicHostname $rawHost
    if (-not $publicHost) {
      Write-Host "Enter only a hostname or IPv4 address, without http://, a path or spaces." -ForegroundColor Yellow
    }
  }
}

$generatedSecrets = $false
if (-not (Test-NexiumSecretValue $clientSecret 32)) {
  $clientSecret = New-NexiumRandomSecret -ByteLength 32
  $generatedSecrets = $true
}
if (-not (Test-NexiumSecretValue $jwtSecret 32)) {
  $jwtSecret = New-NexiumRandomSecret -ByteLength 32
  $generatedSecrets = $true
}
if ($jwtSecret -eq $clientSecret) {
  $jwtSecret = New-NexiumRandomSecret -ByteLength 32
  $generatedSecrets = $true
}
if (-not (Test-NexiumSecretValue $gameServerApiKey 48)) {
  $gameServerApiKey = New-NexiumRandomSecret -ByteLength 48
  $generatedSecrets = $true
}
if ($generatedSecrets) {
  Write-Host "Generated new CSPRNG secrets for CLIENT_SECRET, PLATFORM_JWT_SECRET and GAME_SERVER_API_KEY." -ForegroundColor Green
}

if (-not (Test-NexiumDiscordBotToken $botToken)) {
  Write-Host ""
  Write-Host "Discord bot configuration"
  while (-not (Test-NexiumDiscordBotToken $botToken)) {
    $botToken = Read-NexiumSecretText "Rotated Discord bot token (input hidden)"
    if (-not (Test-NexiumDiscordBotToken $botToken)) {
      Write-Host "That does not look like a Discord bot token. Paste the complete three-part token." -ForegroundColor Yellow
    }
  }
}

$httpPort = Get-NexiumPort $existingEnv "PORT" 5555
$xmppPort = Get-NexiumPort $existingEnv "XMPP_PORT" 5434
$matchmakerPort = Get-NexiumPort $existingEnv "MATCHMAKER_PORT" 5135

$newEnv = @{
  "DATABASE_URL" = $dbUrl
  "PGSSLMODE" = "verify-full"
  "CLIENT_SECRET" = $clientSecret
  "PLATFORM_JWT_SECRET" = $jwtSecret
  "GAME_SERVER_API_KEY" = $gameServerApiKey
  "PUBLIC_BASE_URL" = "http://${publicHost}:$httpPort"
  "PUBLIC_XMPP_URL" = "ws://${publicHost}:$xmppPort"
  "PUBLIC_MATCHMAKER_URL" = "ws://${publicHost}:$matchmakerPort"
  "CORS_ORIGINS" = "https://nexiumfn.vercel.app"
}

foreach ($key in $newEnv.Keys) {
  $envLines = @(Set-NexiumEnvLine -Lines $envLines -Key $key -Value ([string]$newEnv[$key]))
}

$ownerIds = [string]$existingBot["DISCORD_OWNER_IDS"]
foreach ($owner in @("1348853985766801482", "1567265364558225609")) {
  if ($ownerIds -notmatch [regex]::Escape($owner)) {
    if ([string]::IsNullOrWhiteSpace($ownerIds)) { $ownerIds = $owner }
    else { $ownerIds = "$ownerIds,$owner" }
  }
}
if ($ownerIds -match "REPLACE_WITH|CHANGE_ME") {
  $ownerIds = "1348853985766801482,1567265364558225609"
}

$newBot = @{
  "DISCORD_BOT_TOKEN" = $botToken
  "DATABASE_URL" = $dbUrl
  "PGSSLMODE" = "verify-full"
  "DISCORD_OWNER_IDS" = $ownerIds
  "NEXIUM_RESTART_TASKS" = "Nexium Game Backend"
}
foreach ($key in $newBot.Keys) {
  $botLines = @(Set-NexiumEnvLine -Lines $botLines -Key $key -Value ([string]$newBot[$key]))
}

Write-NexiumEnvFile -Path $EnvFile -Lines $envLines
Write-NexiumEnvFile -Path $BotEnvFile -Lines $botLines
Write-Host ""
Write-Host "[OK] Wrote runtime\backend\config\.env and .env.bot." -ForegroundColor Green

if ($TestMode) {
  Write-Host "[TEST MODE] ACL hardening skipped for the temporary test package." -ForegroundColor Yellow
} else {
  Protect-NexiumSecretFile -Path $EnvFile
  Protect-NexiumSecretFile -Path $BotEnvFile
  Write-Host "[OK] Restricted both configuration files to SYSTEM and Administrators." -ForegroundColor Green
}

Write-Host ""
Write-Host "Applying database migrations..."
$migrationOutput = @()
try {
  $migration = Invoke-NexiumProcess -FilePath $Node -Arguments @("dist\db\migrate.js") -WorkingDirectory $Backend -Environment @{ NODE_ENV = "production" } -TimeoutMs 300000
  foreach ($text in @($migration.StdOut, $migration.StdErr)) {
    foreach ($line in ([string]$text -split "\r?\n")) {
      if (-not [string]::IsNullOrWhiteSpace($line)) {
        $migrationOutput += (Format-NexiumSafeError ($line.Trim()))
      }
    }
  }
  if ($migration.TimedOut) {
    Stop-Install "Database migrations did not finish within 5 minutes. The services were not registered; fix the database and run install.bat again."
  }
  if ($migration.ExitCode -ne 0) {
    foreach ($line in ($migrationOutput | Select-Object -Last 20)) { Write-Host $line }
    Stop-Install "Database migrations failed with exit code $($migration.ExitCode). The services were not registered; fix the database and run install.bat again."
  }
} catch {
  Stop-Install (Format-NexiumSafeError ("Database migrations could not be started: " + $_.Exception.Message))
}
Write-Host "[OK] Database schema is up to date." -ForegroundColor Green

if ($TestMode) {
  Write-Host "[TEST MODE] Scheduled-task registration skipped." -ForegroundColor Yellow
} else {
  Write-Host ""
  Write-Host "Registering scheduled tasks..."
  try {
    & (Join-Path $PSScriptRoot "install-startup.ps1") -Root $Root
  } catch {
    Stop-Install "Scheduled task registration failed: $($_.Exception.Message)"
  }
  foreach ($task in @($BackendTask, $BotTask)) {
    if (-not (Test-NexiumTask $task)) {
      Stop-Install "Scheduled task verification failed: $task is not registered."
    }
  }
  Write-Host "[OK] Both scheduled tasks are registered and set to run as SYSTEM with crash restart." -ForegroundColor Green
}

Write-Host ""
Write-Host "Installation complete." -ForegroundColor Green
Write-Host "Run start.bat as Administrator to start the backend and Discord bot."
Write-Host "Both configuration files contain real credentials. Never share or commit them."
