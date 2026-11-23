@echo off
cd /d "%~dp0"
set "WORKSPACE_NODE=%~dp0runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"
"%WORKSPACE_NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 or newer is required. Install Node.js, then reopen this launcher.
  pause
  exit /b 1
)
:: 若本机 8770/8780 端口已被旧版工作台 node.exe 占用，自动关闭旧实例，避免覆盖升级后提示端口冲突
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c=Get-NetTCPConnection -LocalPort 8770,8780 -State Listen -ErrorAction SilentlyContinue; if($c){$c|Select-Object -ExpandProperty OwningProcess -Unique|ForEach-Object{$p=Get-Process -Id $_ -ErrorAction SilentlyContinue; if($p -and $p.ProcessName -eq 'node'){Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue}}; Start-Sleep -Milliseconds 400}" >nul 2>&1
if exist "%~dp0data\supervisor.json" del /f /q "%~dp0data\supervisor.json" >nul 2>&1
"%WORKSPACE_NODE%" "%~dp0supervisor.mjs"
pause
