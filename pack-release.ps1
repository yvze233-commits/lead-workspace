param([switch]$IncludeLegacyMcp)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$outBase = Join-Path $root 'release'
$pkgDir = Join-Path $outBase 'lead-workspace-portable'
$zipPath = Join-Path $outBase 'lead-workspace-portable.zip'

Write-Host '[1/5] 准备输出目录...' -ForegroundColor Cyan
if (Test-Path $pkgDir) { Remove-Item $pkgDir -Recurse -Force }
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
New-Item -ItemType Directory -Force -Path $pkgDir | Out-Null

Write-Host '[2/5] 复制前后端业务代码与启动脚本...' -ForegroundColor Cyan
Get-ChildItem -Path $root -File | Where-Object {
 ($_.Extension -eq '.mjs' -and $_.Name -notlike '*.test.mjs') -or
 $_.Name -in @('package.json','start.cmd','start-visible.cmd','stop.cmd','stop.ps1','check.cmd','diagnostics.cmd','backup.cmd','admin-setup.cmd','admin-maintain.cmd','restore.cmd','upgrade.cmd','upgrade.ps1','启动抖音浏览器.cmd','启动小红书浏览器.cmd','修复网络.cmd','启动总控台.cmd','README.md','THIRD-PARTY-NOTICES.md')
} | ForEach-Object { Copy-Item $_.FullName (Join-Path $pkgDir $_.Name) -Force }

Copy-Item (Join-Path $root 'public') (Join-Path $pkgDir 'public') -Recurse -Force
# 严禁将本机 deployment/client.json、services.json 等凭据文件打进可分发便携包，仅白名单复制示例模板
$deployDest = Join-Path $pkgDir 'deployment'
New-Item -ItemType Directory -Force -Path $deployDest | Out-Null
foreach ($tpl in @('admin.example.json', 'README.md')) {
 $srcTpl = Join-Path $root ('deployment\' + $tpl)
 if (Test-Path -LiteralPath $srcTpl) { Copy-Item -LiteralPath $srcTpl -Destination (Join-Path $deployDest $tpl) -Force }
}

Write-Host '[3/5] 内置 Node.js 便携运行时...' -ForegroundColor Cyan
$nodeExe = (Get-Command node -ErrorAction Stop).Source
$nodeDest = Join-Path $pkgDir 'runtime\node'
New-Item -ItemType Directory -Force -Path $nodeDest | Out-Null
Copy-Item $nodeExe (Join-Path $nodeDest 'node.exe') -Force

if ($IncludeLegacyMcp) {
 Write-Host '[4/5] 内置旧版小红书 MCP 执行器与浏览器缓存...' -ForegroundColor Cyan
 $execSrc = Join-Path $root 'runtime\executor\xiaohongshu-mcp.exe'
 $cacheSrc = Join-Path $root 'runtime\browser-cache'
 if (!(Test-Path $execSrc)) { throw '缺少 runtime\executor\xiaohongshu-mcp.exe，请先启动一次或放入执行器' }
 New-Item -ItemType Directory -Force -Path (Join-Path $pkgDir 'runtime\executor') | Out-Null
 Copy-Item $execSrc (Join-Path $pkgDir 'runtime\executor\xiaohongshu-mcp.exe') -Force
 if (Test-Path $cacheSrc) {
  robocopy $cacheSrc (Join-Path $pkgDir 'runtime\browser-cache') /E /MT:8 /NFL /NDL /NJH /NJS | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "复制浏览器缓存失败，robocopy 退出码: $LASTEXITCODE" }
 }
} else {
 Write-Host '[4/5] 小红书与抖音均已切换为本机持久化 Edge 引擎，跳过 180MB 旧版内置 Chromium...' -ForegroundColor Cyan
}

$guide = @"
线索站 · 客户运营工作台（绿色免安装版 · 轻量 Edge 双引擎）
========================================

1. 启动方式
   直接双击【start.cmd】即可启动。
   启动成功后会在浏览器中自动打开：
   http://127.0.0.1:8770

2. 停止方式
   双击【stop.cmd】即可安全关闭工作台。

3. 首次使用建议
   - 小红书（持久化 Edge · 端口 9223）：打开「底座与设置 → 账号与扫码」点击「获取小红书二维码」扫码登录，或双击本目录【启动小红书浏览器.cmd】在可见 Edge 窗口扫码登录；登录态持久保存于 data\xhs-profile，重启不掉线。
   - 抖音（持久化 Edge · 端口 9222）：点击「获取抖音登录二维码」直接扫码，或双击本目录【启动抖音浏览器.cmd】在可见 Edge 窗口扫码登录；登录态持久保存于 data\douyin-profile。
   - 无需购买 TikHub 也可直接选择「小红书 · 本机执行器采集」或「抖音 · 本机 Edge 采集」（均 0 数据费）跑通全流程。

4. 网络注意事项
   - 如果电脑开启了 VPN / 代理软件（如 FlClash / Clash 等），请保持规则模式并将
     xiaohongshu.com、xhscdn.com、douyin.com 设为直连（DIRECT）。
"@
Set-Content -Path (Join-Path $pkgDir '使用说明.txt') -Value $guide -Encoding UTF8

Write-Host '[5/5] 生成校验清单并压缩绿色发布包（可能需要 15–30 秒）...' -ForegroundColor Cyan
Get-ChildItem -LiteralPath (Join-Path $pkgDir 'runtime') -Recurse -File | ForEach-Object {
 [pscustomobject]@{ path=$_.FullName.Substring($pkgDir.Length+1); bytes=$_.Length; sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
} | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $pkgDir 'runtime-manifest.json') -Encoding utf8
Compress-Archive -Path $pkgDir -DestinationPath $zipPath -CompressionLevel Optimal -Force
$zipHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
Set-Content -LiteralPath ($zipPath + '.sha256') -Value ($zipHash + '  ' + [IO.Path]::GetFileName($zipPath)) -Encoding utf8

$sizeMB = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
Write-Host "打包完成：$zipPath ($sizeMB MB)" -ForegroundColor Green
