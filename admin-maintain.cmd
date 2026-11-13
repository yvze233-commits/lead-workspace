@echo off
cd /d "%~dp0"
set "WORKSPACE_NODE=%~dp0runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"
if "%~1"=="" (
  echo Usage: admin-maintain.cmd "C:\private\settings.json"
  pause
  exit /b 1
)
"%WORKSPACE_NODE%" "%~dp0admin-setup.mjs" "%~1" --maintain
pause
