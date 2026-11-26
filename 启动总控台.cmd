@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "WORKSPACE_NODE=%~dp0runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"

if not exist "%~dp0hub-data" mkdir "%~dp0hub-data"
if not exist "%~dp0hub-data\devices.json" (
  "%WORKSPACE_NODE%" -e "const fs=require('node:fs'),crypto=require('node:crypto');fs.writeFileSync('hub-data/devices.json',JSON.stringify({_deployment:crypto.randomBytes(24).toString('hex')},null,2));"
  echo [初始化] 已生成团队接收凭证 hub-data\devices.json
)

set "HUB_HOST=0.0.0.0"
set "HUB_PORT=8780"
"%WORKSPACE_NODE%" -e "const os=require('node:os'),fs=require('node:fs');const token=JSON.parse(fs.readFileSync('hub-data/devices.json','utf8'))._deployment||'请查看hub-data/devices.json';const ips=Object.values(os.networkInterfaces()).flat().filter(x=>x&&x.family==='IPv4'&&!x.internal).map(x=>x.address);console.log('============================================================');console.log('  线索工作台 · 团队数据与日志总控台');console.log('============================================================');console.log('本机查看数据看板: http://127.0.0.1:8780/');console.log('本机查看团队日志: http://127.0.0.1:8780/logs');if(ips.length){console.log('\n局域网/组网（Tailscale/ZeroTier）内其他电脑 deployment/client.json 可配置为:');console.log(JSON.stringify({url:'http://'+ips[0]+':8780/api/ingest',logUrl:'http://'+ips[0]+':8780/api/logs',token,coordinationEnabled:true},null,2));}console.log('============================================================\n');"
"%WORKSPACE_NODE%" "%~dp0src\hub.mjs"
pause
