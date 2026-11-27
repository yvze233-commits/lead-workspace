@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop.ps1"
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
  if not "%LEAD_NON_INTERACTIVE%"=="1" pause
)
exit /b %EXIT_CODE%
