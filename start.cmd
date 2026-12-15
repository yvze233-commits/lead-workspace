@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "LEAD_ALLOW_INSECURE_HTTP=1"
attrib -R "%~dp0*" /S /D >nul 2>&1
set "WORKSPACE_NODE=%~dp0runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"
"%WORKSPACE_NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 or newer is required. Install Node.js, then reopen this launcher.
  if not "%LEAD_NON_INTERACTIVE%"=="1" pause
  exit /b 1
)
"%WORKSPACE_NODE%" "%~dp0src\supervisor.mjs"
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo 工作台异常退出（退出码 %EXIT_CODE%），如提示端口占用请先双击 stop.cmd 后重试。
  if not "%LEAD_NON_INTERACTIVE%"=="1" pause
)
exit /b %EXIT_CODE%
