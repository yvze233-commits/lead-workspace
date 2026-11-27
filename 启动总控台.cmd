@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "WORKSPACE_NODE=%~dp0runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"
"%WORKSPACE_NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>nul
if errorlevel 1 (
 echo 需要 Node.js 24 或更新版本；请安装后重试，或使用含运行时的发布包。
 if not "%LEAD_NON_INTERACTIVE%"=="1" pause
 exit /b 1
)

set "HUB_HOST=0.0.0.0"
set "HUB_PORT=8780"
echo 总控数据看板：http://127.0.0.1:%HUB_PORT%/
echo 团队日志中心：http://127.0.0.1:%HUB_PORT%/logs
echo 分机接入请在主控工作台的「团队与日志」页查看地址、配对码和签名指纹。
"%WORKSPACE_NODE%" "%~dp0src\hub.mjs"
if not "%LEAD_NON_INTERACTIVE%"=="1" pause
