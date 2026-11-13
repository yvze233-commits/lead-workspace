@echo off
if "%~1"=="" (
  echo Usage: upgrade.cmd "C:\Downloads\new-package.zip"
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0upgrade.ps1" -Package "%~1"
pause
