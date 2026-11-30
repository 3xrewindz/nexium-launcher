@echo off
setlocal
title NexiumFN Status
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\status.ps1"
set "NEXIUM_EXIT=%ERRORLEVEL%"
if not "%NEXIUM_NO_PAUSE%"=="" exit /b %NEXIUM_EXIT%
echo.
pause
exit /b %NEXIUM_EXIT%
