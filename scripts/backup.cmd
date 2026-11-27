@echo off
setlocal
cd /d "%~dp0.."
set "WORKSPACE_NODE=%~dp0..\runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"
"%WORKSPACE_NODE%" "%~dp0..\src\admin-db.mjs" backup
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
  if not "%LEAD_NON_INTERACTIVE%"=="1" pause
)
exit /b %EXIT_CODE%
