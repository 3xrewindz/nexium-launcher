@echo off
setlocal
title NexiumFN VPS Installer
cd /d "%~dp0"
powershell.exe -NoProfile -Command "$p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); if (-not $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 1 }" >nul 2>&1
if errorlevel 1 (
  echo Requesting Administrator access...
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install.ps1"
set "NEXIUM_EXIT=%ERRORLEVEL%"
if not "%NEXIUM_NO_PAUSE%"=="" exit /b %NEXIUM_EXIT%
echo.
pause
exit /b %NEXIUM_EXIT%
