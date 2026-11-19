@echo off
cd /d "%~dp0"
powershell -ExecutionPolicy Bypass -File "%~dp0pack-release.ps1"
pause
