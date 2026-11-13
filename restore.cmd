@echo off
cd /d "%~dp0"
"%~dp0runtime\node\node.exe" admin-db.mjs restore "%~1"
pause
