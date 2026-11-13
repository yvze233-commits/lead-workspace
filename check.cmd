@echo off
cd /d "%~dp0"
set "WORKSPACE_NODE=%~dp0runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"
"%WORKSPACE_NODE%" "%~dp0check-install.mjs"
pause
