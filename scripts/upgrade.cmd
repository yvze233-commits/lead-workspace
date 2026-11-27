@echo off
if "%~1"=="" (
  echo Usage: upgrade.cmd "C:\Downloads\new-package.zip"
  if not "%LEAD_NON_INTERACTIVE%"=="1" pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0upgrade.ps1" -Package "%~1"
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
  if not "%LEAD_NON_INTERACTIVE%"=="1" pause
)
exit /b %EXIT_CODE%
