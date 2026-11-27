@echo off
setlocal
if "%~1"=="" (
  echo Usage: restore.cmd "C:\Backups\leads.db"
  if not "%LEAD_NON_INTERACTIVE%"=="1" pause
  exit /b 1
)
for %%I in ("%~1") do set "BACKUP_FILE=%%~fI"
cd /d "%~dp0.."
set "WORKSPACE_NODE=%~dp0..\runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"
"%WORKSPACE_NODE%" "%~dp0..\src\admin-db.mjs" restore "%BACKUP_FILE%"
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
  if not "%LEAD_NON_INTERACTIVE%"=="1" pause
)
exit /b %EXIT_CODE%
