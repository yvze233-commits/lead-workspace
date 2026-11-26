param([switch]$IncludeLegacyMcp)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$outBase = Join-Path $root 'release'
New-Item -ItemType Directory -Force -Path $outBase | Out-Null

$nodeExe = (Get-Command node -ErrorAction Stop).Source

function Build-Edition {
 param(
  [Parameter(Mandatory=$true)][string]$Role,
  [Parameter(Mandatory=$true)][string]$DirName,
  [Parameter(Mandatory=$true)][string]$ZipName
 )
 $stageRoot = Join-Path $outBase '_staging'
 $pkgDir = Join-Path $stageRoot $DirName
 $zipPath = Join-Path $outBase $ZipName
 Write-Host "`n=== 正在打包【$DirName】($Role) ===" -ForegroundColor Cyan
 if (Test-Path $pkgDir) { Remove-Item $pkgDir -Recurse -Force }
 if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
 New-Item -ItemType Directory -Force -Path $pkgDir | Out-Null

 $allowedRootFiles = @(
  'package.json','start.cmd','stop.cmd','启动抖音浏览器.cmd','启动小红书浏览器.cmd','README.md','THIRD-PARTY-NOTICES.md'
 )
 if ($Role -eq 'master') {
  $allowedRootFiles += @('启动总控台.cmd')
 }

 foreach ($f in $allowedRootFiles) {
  $srcPath = Join-Path $root $f
  if (Test-Path -LiteralPath $srcPath) { Copy-Item -LiteralPath $srcPath -Destination (Join-Path $pkgDir $f) -Force }
 }

 $srcDest = Join-Path $pkgDir 'src'
 New-Item -ItemType Directory -Force -Path $srcDest | Out-Null
 Get-ChildItem -Path (Join-Path $root 'src') -File -Filter '*.mjs' | Where-Object {
  $_.Name -notlike '*.test.mjs'
 } | ForEach-Object { Copy-Item $_.FullName (Join-Path $srcDest $_.Name) -Force }

 $allowedScripts = @(
  'start-visible.cmd','stop.ps1','check.cmd','diagnostics.cmd',
  'backup.cmd','restore.cmd','upgrade.cmd','upgrade.ps1','修复网络.cmd'
 )
 if ($Role -eq 'master') {
  $allowedScripts += @('admin-setup.cmd','admin-maintain.cmd')
 }
 $scriptsDest = Join-Path $pkgDir 'scripts'
 New-Item -ItemType Directory -Force -Path $scriptsDest | Out-Null
 foreach ($s in $allowedScripts) {
  $sp = Join-Path $root ('scripts\' + $s)
  if (Test-Path -LiteralPath $sp) { Copy-Item -LiteralPath $sp -Destination (Join-Path $scriptsDest $s) -Force }
 }

 Copy-Item (Join-Path $root 'public') (Join-Path $pkgDir 'public') -Recurse -Force

 # 严禁将本机 deployment/client.json、services.json 等凭据文件打进可分发便携包，并写入物理角色锁 role.json
 $deployDest = Join-Path $pkgDir 'deployment'
 New-Item -ItemType Directory -Force -Path $deployDest | Out-Null
 foreach ($tpl in @('admin.example.json', 'README.md')) {
  $srcTpl = Join-Path $root ('deployment\' + $tpl)
  if (Test-Path -LiteralPath $srcTpl) { Copy-Item -LiteralPath $srcTpl -Destination (Join-Path $deployDest $tpl) -Force }
 }
 $roleJson = if ($Role -eq 'master') { '{"role":"master"}' } else { '{"role":"client"}' }
 Set-Content -LiteralPath (Join-Path $deployDest 'role.json') -Value $roleJson -Encoding UTF8

 # 内置 Node.js 便携运行时
 $nodeDest = Join-Path $pkgDir 'runtime\node'
 New-Item -ItemType Directory -Force -Path $nodeDest | Out-Null
 Copy-Item $nodeExe (Join-Path $nodeDest 'node.exe') -Force

 if ($IncludeLegacyMcp) {
  $execSrc = Join-Path $root 'runtime\executor\xiaohongshu-mcp.exe'
  $cacheSrc = Join-Path $root 'runtime\browser-cache'
  if (!(Test-Path $execSrc)) { throw '缺少 runtime\executor\xiaohongshu-mcp.exe' }
  New-Item -ItemType Directory -Force -Path (Join-Path $pkgDir 'runtime\executor') | Out-Null
  Copy-Item $execSrc (Join-Path $pkgDir 'runtime\executor\xiaohongshu-mcp.exe') -Force
  if (Test-Path $cacheSrc) {
   robocopy $cacheSrc (Join-Path $pkgDir 'runtime\browser-cache') /E /MT:8 /NFL /NDL /NJH /NJS | Out-Null
   if ($LASTEXITCODE -ge 8) { throw "复制浏览器缓存失败，robocopy 退出码: $LASTEXITCODE" }
  }
 }

 if ($Role -eq 'master') {
  $guide = @"
线索站 · 客户运营工作台【管理员主控版】
========================================
⚠️ 本压缩包仅限【老板 / 管理员主控电脑】使用，请勿发给运营同事！
   运营同事请分发《lead-workspace-运营分机版.zip》。

1. 启动与停止
   - 双击【start.cmd】即可同时启动本机工作台（http://127.0.0.1:8770）与团队数据回收总控（8780）。
   - 双击【stop.cmd】安全关闭。

2. 让运营电脑快速接入（无需账号系统）
   - 打开左侧「团队与日志」页，即可看到【6 位接入配对码】（默认 24 小时有效，可一键切换 7 天 / 长期有效 / 关闭接入）。
   - 运营电脑在同一局域网打开【运营分机版】后，会自动发现本机并弹出输入框，输入 6 位配对码即可一键接入。
   - 后续即使换了 Wi-Fi 或路由器重新分配了 IP，已配对的运营分机也会在 3 秒内自动发现主控机新 IP 并无感重连，无需手动改配置。
   - 如需排查局域网内谁开了项目，点击「扫描局域网已开项目的电脑」即可一眼看到全部设备。

3. 首次使用建议
   - 小红书（持久化 Edge · 端口 9223）：点击「扫码」或双击【启动小红书浏览器.cmd】登录，重启不掉线。
   - 抖音（持久化 Edge · 端口 9222）：点击「扫码」或双击【启动抖音浏览器.cmd】登录，重启不掉线。
   - 如开启了代理软件（如 FlClash / Clash），请保持规则模式并将 xiaohongshu.com、xhscdn.com、douyin.com 与局域网段设为直连（DIRECT）。
"@
 } else {
  $guide = @"
线索站 · 客户运营工作台【运营分机版】
========================================
本版本专供运营同事日常找客、发评与客户跟进使用（已物理锁定分机角色，不含总控管理权限）。

1. 启动与停止
   - 双击【start.cmd】即可启动工作台并自动打开 http://127.0.0.1:8770 。
   - 双击【stop.cmd】安全关闭。

2. 首次连接团队主控机（仅需一次，无需账号）
   - 确保本机与管理员电脑连接在同一个 Wi-Fi / 局域网内。
   - 打开工作台顶部「接入团队主控机」卡片（系统会自动发现主控机地址），向管理员要一个 6 位数字配对码，填好本机设备名（如：小李运营机）点击「一键接入主控机」即可。
   - 配对成功后，后续换局域网或主控机 IP 变动，本机会在 3 秒内自动发现并无感重连，无需再配。

3. 首次使用建议
   - 小红书（持久化 Edge · 端口 9223）：在顶部状态栏点「扫码」或双击【启动小红书浏览器.cmd】扫码登录。
   - 抖音（持久化 Edge · 端口 9222）：在顶部状态栏点「扫码」或双击【启动抖音浏览器.cmd】扫码登录。
   - 如开启了代理软件（如 FlClash / Clash），请保持规则模式并将 xiaohongshu.com、xhscdn.com、douyin.com 与局域网段设为直连（DIRECT）。
"@
 }
 Set-Content -Path (Join-Path $pkgDir '使用说明.txt') -Value $guide -Encoding UTF8

 Get-ChildItem -LiteralPath (Join-Path $pkgDir 'runtime') -Recurse -File | ForEach-Object {
  [pscustomobject]@{ path=$_.FullName.Substring($pkgDir.Length+1); bytes=$_.Length; sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
 } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $pkgDir 'runtime-manifest.json') -Encoding utf8

 Compress-Archive -Path $pkgDir -DestinationPath $zipPath -CompressionLevel Optimal -Force
 $zipHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
 Set-Content -LiteralPath ($zipPath + '.sha256') -Value ($zipHash + '  ' + [IO.Path]::GetFileName($zipPath)) -Encoding utf8
 $sizeMB = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
 Remove-Item $pkgDir -Recurse -Force -ErrorAction SilentlyContinue
 Write-Host "打包完成：$zipPath ($sizeMB MB)" -ForegroundColor Green
}

Build-Edition -Role 'master' -DirName 'lead-workspace-主控版' -ZipName 'lead-workspace-主控版.zip'
Build-Edition -Role 'client' -DirName 'lead-workspace-运营分机版' -ZipName 'lead-workspace-运营分机版.zip'
