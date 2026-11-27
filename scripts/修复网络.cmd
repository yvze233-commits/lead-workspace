@echo off
chcp 65001 >nul
cd /d "%~dp0.."
echo ============================================================
echo   线索工作台 · Clash / 代理残留与 DNS 污染一键修复工具
echo ============================================================
echo.
set "WORKSPACE_NODE=%~dp0..\runtime\node\node.exe"
if not exist "%WORKSPACE_NODE%" set "WORKSPACE_NODE=node"

echo [1/3] 正在检测并清理已失效的系统代理、PAC 与代理环境变量...
"%WORKSPACE_NODE%" -e "import('./src/network-doctor.mjs').then(async m=>{const r=await m.repairNetwork({root:process.cwd()});for(const a of r.actions)console.log('  - '+a.action+(a.ok?' [完成]':' [失败]'));console.log('  '+m.summarizeDiagnosis(r.report));})"

echo.
echo [2/3] 正在刷新 Windows DNS 缓存...
ipconfig /flushdns >nul 2>&1
echo   - DNS 缓存已刷新

echo.
echo [3/3] 检查物理网卡 DNS 是否被代理软件改写为 198.18.x.x / 127.0.0.1...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$isAdmin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); Get-DnsClientServerAddress -AddressFamily IPv4 | Where-Object { $_.ServerAddresses -and $_.InterfaceAlias -notmatch 'Meta|Clash|Mihomo|Wintun|sing-box|tun' } | ForEach-Object { $bad = $_.ServerAddresses | Where-Object { $_ -match '^(198\.18\.|198\.19\.|127\.|0\.0\.0\.0)' }; if ($bad) { Write-Host ('  ! 发现网卡 ['+$_.InterfaceAlias+'] DNS 被改为假地址: '+($_.ServerAddresses -join ',')); if ($isAdmin) { Set-DnsClientServerAddress -InterfaceIndex $_.InterfaceIndex -ResetServerAddresses; Write-Host ('  - 已恢复网卡 ['+$_.InterfaceAlias+'] 为自动获取 DNS (DHCP)') } else { Write-Host '  * 请右键本文件 -> 选择「以管理员身份运行」以重置网卡 DNS' } } }"
ipconfig /flushdns >nul 2>&1

echo.
echo 修复完成！如果 Clash 仍在运行，请将其切换为「规则模式」或退出后再扫码登录。
pause
