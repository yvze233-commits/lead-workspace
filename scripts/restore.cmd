@echo off
cd /d "%~dp0.."
set "WORKSPACE_NODE=%~dp0..\runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"
"%WORKSPACE_NODE%" "%~dp0..\src\admin-db.mjs" restore "%~1"
pause
