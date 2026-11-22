@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PROFILE=%~dp0data\xhs-profile"
if not exist "%PROFILE%" mkdir "%PROFILE%"

set "BROWSER="
if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" set "BROWSER=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "C:\Program Files\Microsoft\Edge\Application\msedge.exe" set "BROWSER=C:\Program Files\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" set "BROWSER=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" set "BROWSER=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if not defined BROWSER (
  echo 未找到 Edge 或 Chrome 浏览器，请确认已安装。
  pause
  exit /b 1
)

ipconfig /flushdns >nul 2>&1
echo 正在启动小红书专用浏览器窗口（调试端口 9223，持久化目录 data\xhs-profile，已绕过本机系统代理）...
echo 请在弹出的窗口中扫码登录小红书，登录后保持窗口开启，回到工作台点击「检查登录」。
start "" "%BROWSER%" --remote-debugging-port=9223 --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check --disable-blink-features=AutomationControlled --no-proxy-server --new-window --window-size=1180,820 "https://www.xiaohongshu.com/explore"
