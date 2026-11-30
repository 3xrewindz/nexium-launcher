$ErrorActionPreference = "Stop"

$script:Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$script:Backend = Join-Path $Root "runtime\backend"
$script:Logs = Join-Path $Root "logs"
$script:EnvFile = Join-Path $Backend "config\.env"
$script:BotEnvFile = Join-Path $Backend "config\.env.bot"
$script:BackendTask = "Nexium Game Backend"
$script:BotTask = "Nexium Discord Bot"

function Read-NexiumEnv {
  param([string]$Path)
  $values = @{}
  if (-not (Test-Path -LiteralPath $Path)) { return $values }
  foreach ($line in Get-Content -LiteralPath $Path) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith("#")) { continue }
    $index = $trimmed.IndexOf("=")
    if ($index -lt 1) { continue }
    $key = $trimmed.Substring(0, $index).Trim()
    $value = $trimmed.Substring($index + 1).Trim()
    if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    $values[$key] = $value
  }
  return $values
}

function Test-NexiumPlaceholder {
  param([string]$Value)
  if ([string]::IsNullOrWhiteSpace($Value)) { return $true }
  return [bool]($Value -match "REPLACE_WITH|CHANGE_ME|YOUR_VPS_HOSTNAME|YOUR_VERCEL_DOMAIN|USER:PASSWORD|placeholder")
}

function Test-NexiumSecretValue {
  param([string]$Value, [int]$MinimumLength = 32)
  if (Test-NexiumPlaceholder $Value) { return $false }
  if ($Value.Length -lt $MinimumLength) { return $false }
  if ($Value -match "[\r\n]") { return $false }
  return $true
}

function Set-NexiumDatabaseUrlTls {
  param([string]$Value)
  $candidate = ([string]$Value).Trim()
  if ([string]::IsNullOrWhiteSpace($candidate)) { return $candidate }

  # Neon URLs commonly include sslmode=require, which pg treats as a
  # deprecated alias for verify-full and warns about on stderr. Rewrite the
  # mode explicitly so the stored URL and every Node process use verify-full.
  $fragment = ""
  $hashIndex = $candidate.IndexOf("#")
  if ($hashIndex -ge 0) {
    $fragment = $candidate.Substring($hashIndex)
    $candidate = $candidate.Substring(0, $hashIndex)
  }

  $base = $candidate
  $pairs = @()
  $queryIndex = $candidate.IndexOf("?")
  if ($queryIndex -ge 0) {
    $base = $candidate.Substring(0, $queryIndex)
    $query = $candidate.Substring($queryIndex + 1)
    foreach ($pair in $query.Split("&")) {
      if ([string]::IsNullOrWhiteSpace($pair)) { continue }
      $name = $pair.Split("=")[0]
      if ($name -match "^(?i)sslmode$") { continue }
      $pairs += $pair
    }
  }
  $pairs += "sslmode=verify-full"
  return ($base + "?" + ($pairs -join "&") + $fragment)
}

function Test-NexiumDatabaseUrl {
  param([string]$Value)
  $candidate = [string]$Value
  if ($null -eq $candidate) { $candidate = "" }
  $candidate = $candidate.Trim()
  if ($candidate.Length -ge 2) {
    $first = $candidate.Substring(0, 1)
    $last = $candidate.Substring($candidate.Length - 1, 1)
    if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
      $candidate = $candidate.Substring(1, $candidate.Length - 2).Trim()
    }
  }

  $result = [pscustomobject]@{
    Valid = $false
    Url = $candidate
    Host = ""
    Database = ""
    Reason = ""
  }

  if ([string]::IsNullOrWhiteSpace($candidate)) {
    $result.Reason = "The connection string is empty."
    return $result
  }
  if ($candidate -match "[\r\n]") {
    $result.Reason = "The connection string contains a line break."
    return $result
  }
  if ($candidate -match "(?i)[?&]sslmode=(disable|allow|prefer|no-verify)") {
    $result.Reason = "TLS verification cannot be disabled. Use sslmode=require or sslmode=verify-full."
    return $result
  }

  try {
    $uri = [Uri]$candidate
  } catch {
    $result.Reason = "The connection string is not a valid URL."
    return $result
  }

  $scheme = ([string]$uri.Scheme).ToLowerInvariant()
  if ($scheme -ne "postgres" -and $scheme -ne "postgresql") {
    $result.Reason = "The connection string must start with postgres:// or postgresql://."
    return $result
  }
  if ([string]::IsNullOrWhiteSpace($uri.Host)) {
    $result.Reason = "The connection string has no database host."
    return $result
  }
  if ([string]::IsNullOrWhiteSpace($uri.UserInfo)) {
    $result.Reason = "The connection string has no database username/password."
    return $result
  }

  $database = $uri.AbsolutePath.Trim("/")
  $result.Valid = $true
  $result.Url = Set-NexiumDatabaseUrlTls $candidate
  $result.Host = $uri.Host
  $result.Database = $database
  return $result
}

function Get-NexiumPublicHostname {
  param([string]$BaseUrl)
  if (Test-NexiumPlaceholder $BaseUrl) { return "" }
  try {
    $uri = [Uri]$BaseUrl
    if ([string]::IsNullOrWhiteSpace($uri.Host)) { return "" }
    return $uri.Host
  } catch {
    return ""
  }
}

function Test-NexiumPublicHostname {
  param([string]$Value)
  $candidate = ([string]$Value).Trim()
  if ([string]::IsNullOrWhiteSpace($candidate)) { return "" }
  if ($candidate -match "[\s/\\]") { return "" }
  if ($candidate -match "^[a-zA-Z][a-zA-Z0-9+.-]*://") {
    try {
      $uri = [Uri]$candidate
      $candidate = $uri.Host
    } catch {
      return ""
    }
  }
  if ($candidate -match ":") { return "" }
  if ($candidate -notmatch "^[A-Za-z0-9._-]+$") { return "" }
  return $candidate
}

function Test-NexiumDiscordBotToken {
  param([string]$Value)
  if (Test-NexiumPlaceholder $Value) { return $false }
  if ($Value.Length -lt 50 -or $Value -match "[\s\r\n]") { return $false }
  $parts = $Value.Split(".")
  return ($parts.Count -eq 3 -and $parts[0].Length -ge 20 -and $parts[1].Length -ge 5 -and $parts[2].Length -ge 20)
}

function Read-NexiumSecretText {
  param([string]$Prompt)
  $secure = Read-Host -Prompt $Prompt -AsSecureString
  if ($null -eq $secure) { return "" }
  $pointer = [IntPtr]::Zero
  try {
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    if ($pointer -eq [IntPtr]::Zero) { return "" }
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  } finally {
    if ($pointer -ne [IntPtr]::Zero) {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
  }
}

function New-NexiumRandomSecret {
  param([int]$ByteLength = 48)
  if ($ByteLength -lt 32) { throw "Secret length must be at least 32 bytes." }
  $bytes = New-Object byte[] $ByteLength
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }
  return [Convert]::ToBase64String($bytes).Replace("+", "-").Replace("/", "_").TrimEnd([char]"=")
}

function Set-NexiumEnvLine {
  param(
    [string[]]$Lines,
    [string]$Key,
    [string]$Value
  )
  $pattern = "^\s*" + [regex]::Escape($Key) + "\s*="
  $updated = New-Object System.Collections.Generic.List[string]
  $found = $false
  foreach ($line in $Lines) {
    if ($line -match $pattern) {
      $updated.Add("$Key=$Value")
      $found = $true
    } else {
      $updated.Add($line)
    }
  }
  if (-not $found) { $updated.Add("$Key=$Value") }
  return $updated.ToArray()
}

function Write-NexiumEnvFile {
  param(
    [string]$Path,
    [string[]]$Lines
  )
  $directory = Split-Path -Parent $Path
  if ($directory) { New-Item -ItemType Directory -Path $directory -Force | Out-Null }
  $temporary = "$Path.tmp-$([Guid]::NewGuid().ToString("N"))"
  $encoding = New-Object System.Text.UTF8Encoding($false)
  try {
    [IO.File]::WriteAllLines($temporary, [string[]]$Lines, $encoding)
    Move-Item -LiteralPath $temporary -Destination $Path -Force
  } finally {
    if (Test-Path -LiteralPath $temporary) {
      Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    }
  }
}

function Protect-NexiumSecretFile {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { throw "Cannot protect missing secret file: $Path" }
  # Use well-known SIDs so the ACL is correct on localized Windows installs.
  & icacls.exe $Path /inheritance:r /grant "*S-1-5-18:F" /grant "*S-1-5-32-544:F" | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to apply restrictive ACLs to $Path."
  }
}

function Format-NexiumSafeError {
  param([string]$Message)
  if ($null -eq $Message) { return "Unknown error." }
  $safe = [string]$Message
  $safe = $safe -replace "(?i)postgres(ql)?://[^\s@]+@", "postgresql://***@"
  $safe = $safe -replace "(?i)(password|pwd)=([^&\s]+)", '$1=***'
  return $safe.Trim()
}

function ConvertTo-NexiumCommandLineArgument {
  param([string]$Value)
  if ($null -eq $Value -or $Value.Length -eq 0) { return '""' }
  if ($Value -notmatch '[\s"]' -and -not $Value.EndsWith("\")) { return $Value }

  # Windows argv quoting: backslashes are only special before a quote or at
  # the end of the argument. This keeps paths such as "C:\Program Files\..."
  # intact when StartInfo.ArgumentList is unavailable (Windows PowerShell 5.1).
  $builder = New-Object System.Text.StringBuilder
  [void]$builder.Append('"')
  $backslashes = 0
  foreach ($character in $Value.ToCharArray()) {
    if ($character -eq [char]92) {
      $backslashes++
      continue
    }
    if ($character -eq [char]34) {
      [void]$builder.Append((("\" * ($backslashes * 2 + 1)) -join ""))
      [void]$builder.Append('"')
      $backslashes = 0
      continue
    }
    if ($backslashes -gt 0) {
      [void]$builder.Append((("\" * $backslashes) -join ""))
      $backslashes = 0
    }
    [void]$builder.Append($character)
  }
  if ($backslashes -gt 0) {
    [void]$builder.Append((("\" * ($backslashes * 2)) -join ""))
  }
  [void]$builder.Append('"')
  return $builder.ToString()
}

function Invoke-NexiumProcess {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [string[]]$Arguments = @(),
    [hashtable]$Environment = @{},
    [int]$TimeoutMs = 0,
    [string]$WorkingDirectory = ""
  )

  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $FilePath
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardInput = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $startInfo.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $startInfo.StandardErrorEncoding = New-Object System.Text.UTF8Encoding($false)
  if ($WorkingDirectory) { $startInfo.WorkingDirectory = $WorkingDirectory }
  if ($Arguments -and $Arguments.Count -gt 0) {
    $quoted = @()
    foreach ($argument in $Arguments) {
      $quoted += (ConvertTo-NexiumCommandLineArgument ([string]$argument))
    }
    $startInfo.Arguments = ($quoted -join " ")
  }
  foreach ($key in $Environment.Keys) {
    $name = [string]$key
    if ($null -eq $Environment[$key]) {
      if ($startInfo.EnvironmentVariables.ContainsKey($name)) {
        $startInfo.EnvironmentVariables.Remove($name)
      }
    } else {
      $startInfo.EnvironmentVariables[$name] = [string]$Environment[$key]
    }
  }

  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $startInfo
  $started = $false
  $timedOut = $false
  try {
    $started = $process.Start()
    if (-not $started) { throw "Failed to start $FilePath." }
    $process.StandardInput.Close()

    # Read both streams asynchronously so a chatty child process cannot fill a
    # pipe and deadlock. PowerShell's 2>&1 wraps stderr in ErrorRecords; with
    # $ErrorActionPreference=Stop that turns harmless warnings into a
    # terminating NativeCommandError, so never route native output that way.
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    if ($TimeoutMs -gt 0) {
      if (-not $process.WaitForExit($TimeoutMs)) {
        $timedOut = $true
        try { $process.Kill() } catch { }
        [void]$process.WaitForExit(5000)
      }
    } else {
      $process.WaitForExit()
    }

    $stdout = ""
    $stderr = ""
    if ($stdoutTask.Wait(10000)) {
      try { $stdout = [string]$stdoutTask.Result } catch { }
    }
    if ($stderrTask.Wait(10000)) {
      try { $stderr = [string]$stderrTask.Result } catch { }
    }

    $exitCode = -1
    if (-not $timedOut) {
      try { $exitCode = [int]$process.ExitCode } catch { $exitCode = -1 }
    }

    return [pscustomobject]@{
      Ok = (-not $timedOut -and $exitCode -eq 0)
      ExitCode = $exitCode
      TimedOut = $timedOut
      StdOut = $stdout.TrimEnd()
      StdErr = $stderr.TrimEnd()
    }
  } finally {
    if ($started) { $process.Dispose() }
  }
}

function Test-NexiumDatabaseConnection {
  param(
    [string]$Node,
    [string]$TestScript,
    [string]$Url,
    [int]$TimeoutMs = 60000
  )

  $result = [pscustomobject]@{
    Ok = $false
    ExitCode = -1
    TimedOut = $false
    StdOut = ""
    StdErr = ""
    Output = ""
  }

  try {
    $run = Invoke-NexiumProcess -FilePath $Node -Arguments @($TestScript) -Environment @{
      NEXIUM_TEST_DATABASE_URL = $Url
      PGSSLMODE = "verify-full"
    } -TimeoutMs $TimeoutMs
  } catch {
    $result.Output = Format-NexiumSafeError ("Could not run the Node.js database check: " + $_.Exception.Message)
    return $result
  }

  $stdoutLines = @()
  $stderrLines = @()
  foreach ($line in ([string]$run.StdOut -split "\r?\n")) {
    if (-not [string]::IsNullOrWhiteSpace($line)) {
      $stdoutLines += (Format-NexiumSafeError ($line.Trim()))
    }
  }
  foreach ($line in ([string]$run.StdErr -split "\r?\n")) {
    if (-not [string]::IsNullOrWhiteSpace($line)) {
      $stderrLines += (Format-NexiumSafeError ($line.Trim()))
    }
  }

  $result.Ok = [bool]$run.Ok
  $result.ExitCode = [int]$run.ExitCode
  $result.TimedOut = [bool]$run.TimedOut
  $result.StdOut = ($stdoutLines -join [Environment]::NewLine)
  $result.StdErr = ($stderrLines -join [Environment]::NewLine)
  $combined = @($stdoutLines + $stderrLines)
  if ($run.TimedOut) {
    $combined += "The database connection test did not finish within $([int]($TimeoutMs / 1000)) seconds."
  }
  $result.Output = ($combined -join [Environment]::NewLine)
  return $result
}

function Get-NexiumMissingConfig {
  param(
    [hashtable]$Environment,
    [hashtable]$Bot
  )
  $missing = New-Object System.Collections.Generic.List[string]
  foreach ($key in @("DATABASE_URL", "PGSSLMODE", "CLIENT_SECRET", "PLATFORM_JWT_SECRET", "PUBLIC_BASE_URL", "PUBLIC_XMPP_URL", "PUBLIC_MATCHMAKER_URL", "CORS_ORIGINS", "GAME_SERVER_API_KEY")) {
    if (-not $Environment.ContainsKey($key) -or (Test-NexiumPlaceholder $Environment[$key])) {
      $missing.Add($key)
    }
  }
  if ($Environment.ContainsKey("DATABASE_URL") -and -not (Test-NexiumDatabaseUrl $Environment["DATABASE_URL"]).Valid) {
    $missing.Add("DATABASE_URL (invalid)")
  }
  if ($Environment.ContainsKey("PGSSLMODE") -and $Environment["PGSSLMODE"] -notmatch "^(verify-full|require)$") {
    $missing.Add("PGSSLMODE (must be verify-full or require)")
  }
  if ($Environment.ContainsKey("CLIENT_SECRET") -and -not (Test-NexiumSecretValue $Environment["CLIENT_SECRET"] 32)) {
    $missing.Add("CLIENT_SECRET (too short)")
  }
  if ($Environment.ContainsKey("PLATFORM_JWT_SECRET") -and -not (Test-NexiumSecretValue $Environment["PLATFORM_JWT_SECRET"] 32)) {
    $missing.Add("PLATFORM_JWT_SECRET (too short)")
  }
  if ($Environment.ContainsKey("GAME_SERVER_API_KEY") -and -not (Test-NexiumSecretValue $Environment["GAME_SERVER_API_KEY"] 48)) {
    $missing.Add("GAME_SERVER_API_KEY (too short)")
  }
  foreach ($key in @("DISCORD_BOT_TOKEN", "DATABASE_URL")) {
    if (-not $Bot.ContainsKey($key) -or (Test-NexiumPlaceholder $Bot[$key])) {
      $missing.Add("BOT:$key")
    }
  }
  if ($Bot.ContainsKey("DISCORD_BOT_TOKEN") -and -not (Test-NexiumDiscordBotToken $Bot["DISCORD_BOT_TOKEN"])) {
    $missing.Add("DISCORD_BOT_TOKEN (invalid format)")
  }
  if (-not $Bot.ContainsKey("DISCORD_OWNER_IDS") -or $Bot["DISCORD_OWNER_IDS"] -notmatch "1348853985766801482" -or $Bot["DISCORD_OWNER_IDS"] -notmatch "1567265364558225609") {
    $missing.Add("DISCORD_OWNER_IDS")
  }
  return @($missing)
}

function Get-NexiumPort {
  param([hashtable]$Env, [string]$Key, [int]$Default)
  if ($Env.ContainsKey($Key) -and $Env[$Key] -match "^\d+$") { return [int]$Env[$Key] }
  return $Default
}

function Test-NexiumPort {
  param([string]$HostName = "127.0.0.1", [int]$Port, [int]$TimeoutMs = 1500)
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $task = $client.ConnectAsync($HostName, $Port)
    return ($task.Wait($TimeoutMs) -and $client.Connected)
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

function Test-NexiumHealth {
  param([int]$Port)
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/healthz" -TimeoutSec 4
    return ($response.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Wait-NexiumHealth {
  param([int]$Port, [int]$TimeoutSeconds = 90)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-NexiumHealth -Port $Port) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Wait-NexiumBotReady {
  param([int]$TimeoutSeconds = 30)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $log = Join-Path $Logs "bot.log"
  while ((Get-Date) -lt $deadline) {
    if ((Get-NexiumTaskState $BotTask) -eq "Running" -and (Test-Path -LiteralPath $log)) {
      $text = (Get-Content -LiteralPath $log -Tail 120) -join "`n"
      $started = $text.LastIndexOf("Starting Nexium Discord bot")
      $signedIn = $text.LastIndexOf("signed in as")
      if ($started -ge 0 -and $signedIn -gt $started) { return $true }
    }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Assert-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "This action must run as Administrator."
  }
}

function Test-NexiumTask {
  param([string]$Name)
  return [bool](Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue)
}

function Get-NexiumTaskState {
  param([string]$Name)
  $task = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
  if (-not $task) { return "not installed" }
  return [string]$task.State
}

function Show-LogTail {
  param([string]$Name, [int]$Lines = 20)
  $file = Join-Path $Logs $Name
  if (Test-Path -LiteralPath $file) {
    Write-Host "--- $Name (last $Lines lines) ---"
    Get-Content -LiteralPath $file -Tail $Lines
  }
}
