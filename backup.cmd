@echo off
cd /d "%~dp0"
"%~dp0runtime\node\node.exe" admin-db.mjs backup
pause
