@echo off
cd /d "%~dp0"
set "LEAD_LAN=1"
set "WORKSPACE_NODE=%~dp0runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"
"%WORKSPACE_NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 or newer is required. Install Node.js, then reopen this launcher.
  pause
  exit /b 1
)
"%WORKSPACE_NODE%" "%~dp0supervisor.mjs"
pause
