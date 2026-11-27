@echo off
setlocal
set "LEAD_BROWSER_VISIBLE=1"
call "%~dp0..\start.cmd"
exit /b %errorlevel%
