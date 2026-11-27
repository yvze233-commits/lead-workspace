$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$release = Join-Path $root 'release'
$stage = Join-Path $release ('stage-' + [guid]::NewGuid().ToString('N'))
$zip = Join-Path $release ('lead-workspace-' + $version + '-windows-x64-full-internal.zip')
New-Item -ItemType Directory -Path $release -Force | Out-Null
New-Item -ItemType Directory -Path $stage | Out-Null
try {
  New-Item -ItemType Directory -Path (Join-Path $stage 'src'),(Join-Path $stage 'scripts'),(Join-Path $stage 'deployment') | Out-Null
  Get-ChildItem -LiteralPath (Join-Path $root 'src') -Filter '*.mjs' -File | Where-Object Name -ne 'live-read-check.mjs' | Copy-Item -Destination (Join-Path $stage 'src')
  foreach ($file in @('package.json','start.cmd','stop.cmd','启动抖音浏览器.cmd','启动小红书浏览器.cmd','启动总控台.cmd','README.md','THIRD-PARTY-NOTICES.md')) { Copy-Item -LiteralPath (Join-Path $root $file) -Destination $stage }
  foreach ($script in @('stop.ps1','admin-setup.cmd','check.cmd','start-visible.cmd','admin-maintain.cmd','diagnostics.cmd','backup.cmd','restore.cmd','upgrade.cmd','upgrade.ps1','修复网络.cmd')) { Copy-Item -LiteralPath (Join-Path $root ('scripts\' + $script)) -Destination (Join-Path $stage 'scripts') }
  foreach ($doc in @('AGENT-INSTALL.md','TEST-REPORT-2.0.2.md','TEST-REPORT-2.0.3.md','TEST-REPORT-2.0.4.md')) { Copy-Item -LiteralPath (Join-Path $root ('docs\' + $doc)) -Destination $stage }
  Copy-Item -LiteralPath (Join-Path $root 'public') -Destination $stage -Recurse
  foreach ($file in @('client.json','admin.example.json','README.md')) {
    $source = Join-Path $root ('deployment\' + $file)
    if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination (Join-Path $stage 'deployment') }
  }
  Push-Location -LiteralPath $root
  try {
    & (Join-Path $root 'runtime\node\node.exe') (Join-Path $root 'src\export-services.mjs') (Join-Path $stage 'deployment')
    if ($LASTEXITCODE -ne 0) { throw 'Service configuration export failed.' }
  } finally {
    Pop-Location
  }
  # Copy only vendor binaries, never runtime-generated cache, cookies or profiles.
  foreach ($folder in @('node','executor','licenses','browser-cache\xiaohongshu-mcp\browser\148.0.7778.215\browser')) {
    $source = Join-Path $root ('runtime\' + $folder)
    if (!(Test-Path -LiteralPath $source)) { continue }
    $target = Join-Path $stage ('runtime\' + $folder)
    New-Item -ItemType Directory -Path $target -Force | Out-Null
    Get-ChildItem -LiteralPath $source | Copy-Item -Destination $target -Recurse
  }
  foreach ($required in @('runtime\node\node.exe','runtime\executor\xiaohongshu-mcp.exe','runtime\browser-cache\xiaohongshu-mcp\browser\148.0.7778.215\browser\chrome.exe')) {
    if (!(Test-Path -LiteralPath (Join-Path $stage $required))) { throw ('Missing runtime: ' + $required) }
  }
  $runtimeFiles = @(Get-ChildItem -LiteralPath (Join-Path $stage 'runtime') -Recurse -File | ForEach-Object {
    [pscustomobject]@{ path=$_.FullName.Substring($stage.Length+1); bytes=$_.Length; sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
  })
  ConvertTo-Json -InputObject $runtimeFiles -Depth 3 | Set-Content -LiteralPath (Join-Path $stage 'runtime-manifest.json') -Encoding utf8
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force
  $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
  Set-Content -LiteralPath ($zip + '.sha256') -Value ($hash + '  ' + [IO.Path]::GetFileName($zip))
  Write-Output ('Internal package: ' + $zip)
} finally {
  if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($stage)) -eq $release) {
    Remove-Item -LiteralPath $stage -Recurse -Force
  }
}

