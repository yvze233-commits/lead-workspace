$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$stage = Join-Path $root ('release\stage-' + $version + '-' + [guid]::NewGuid().ToString('N'))
$zip = Join-Path $root ('release\lead-workspace-' + $version + '-windows-x64-full-internal.zip')
New-Item -ItemType Directory -Path $stage | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stage 'src'),(Join-Path $stage 'scripts'),(Join-Path $stage 'public'),(Join-Path $stage 'deployment') | Out-Null
Get-ChildItem -LiteralPath (Join-Path $root 'src') -Filter '*.mjs' -File | Where-Object Name -ne 'live-read-check.mjs' | Copy-Item -Destination (Join-Path $stage 'src')
foreach ($file in @('package.json','start.cmd','stop.cmd','启动抖音浏览器.cmd','启动小红书浏览器.cmd','启动总控台.cmd','README.md','THIRD-PARTY-NOTICES.md')) { Copy-Item -LiteralPath (Join-Path $root $file) -Destination $stage }
foreach ($script in @('stop.ps1','admin-setup.cmd','check.cmd','start-visible.cmd','admin-maintain.cmd','diagnostics.cmd','backup.cmd','restore.cmd','upgrade.cmd','upgrade.ps1','修复网络.cmd')) { Copy-Item -LiteralPath (Join-Path $root ('scripts\' + $script)) -Destination (Join-Path $stage 'scripts') }
foreach ($doc in @('AGENT-INSTALL.md','TEST-REPORT-2.0.2.md','TEST-REPORT-2.0.3.md','TEST-REPORT-2.0.4.md')) { Copy-Item -LiteralPath (Join-Path $root ('docs\' + $doc)) -Destination $stage }
foreach ($file in @('app.js','index.html','style.css','campaign-view.js','insights.js','motion.js','hub.html','hub-logs.html')) { Copy-Item -LiteralPath (Join-Path $root ('public\' + $file)) -Destination (Join-Path $stage 'public') }
foreach ($file in @('client.json','admin.example.json','README.md')) { Copy-Item -LiteralPath (Join-Path $root ('deployment\' + $file)) -Destination (Join-Path $stage 'deployment') }
& (Join-Path $root 'runtime\node\node.exe') (Join-Path $root 'src\export-services.mjs') (Join-Path $stage 'deployment')
if ($LASTEXITCODE -ne 0) { throw 'Service configuration export failed.' }
# Copy only vendor binaries, never runtime-generated cache, cookies or profiles.
foreach ($folder in @('node','executor','licenses','browser-cache\xiaohongshu-mcp\browser\148.0.7778.215\browser')) {
  $target = Join-Path $stage ('runtime\' + $folder)
  New-Item -ItemType Directory -Path $target -Force | Out-Null
  Copy-Item -Path (Join-Path $root ('runtime\' + $folder + '\*')) -Destination $target -Recurse
}
foreach ($required in @('runtime\node\node.exe','runtime\executor\xiaohongshu-mcp.exe','runtime\browser-cache\xiaohongshu-mcp\browser\148.0.7778.215\browser\chrome.exe')) {
  if (!(Test-Path -LiteralPath (Join-Path $stage $required))) { throw ('Missing runtime: ' + $required) }
}
Get-ChildItem -LiteralPath (Join-Path $stage 'runtime') -Recurse -File | ForEach-Object {
  [pscustomobject]@{ path=$_.FullName.Substring($stage.Length+1); bytes=$_.Length; sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
} | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $stage 'runtime-manifest.json') -Encoding utf8
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
Set-Content -LiteralPath ($zip + '.sha256') -Value ($hash + '  ' + [IO.Path]::GetFileName($zip))
Write-Output ('Stage: ' + $stage)
Write-Output ('Internal package: ' + $zip)

