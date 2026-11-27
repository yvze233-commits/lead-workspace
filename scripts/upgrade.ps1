param([string]$Package)
$ErrorActionPreference='Stop'
if (!$Package) { throw 'Usage: upgrade.ps1 -Package C:\Downloads\new-package.zip' }
$root=Split-Path -Parent $PSScriptRoot
$data = if (!$env:DATA_DIR) { Join-Path $root 'data' } elseif ([IO.Path]::IsPathRooted($env:DATA_DIR)) { $env:DATA_DIR } else { Join-Path $root $env:DATA_DIR }
$packagePath=(Resolve-Path -LiteralPath $Package).Path
$receipt=$packagePath+'.sha256'
if (!(Test-Path -LiteralPath $receipt)) { throw 'Place the supplied .sha256 file next to the ZIP before upgrading.' }
$expected=(Get-Content -LiteralPath $receipt -Raw).Trim().Split(' ')[0]
if ((Get-FileHash -LiteralPath $packagePath -Algorithm SHA256).Hash -ne $expected) { throw 'Package checksum mismatch.' }
$pidFile=Join-Path $data 'supervisor.json'
if (Test-Path -LiteralPath $pidFile) {
 try { $saved = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json } catch { $saved = $null }
 $launcherId = 0
 if ($saved.root -eq $root -and [int]::TryParse([string]$saved.pid, [ref]$launcherId) -and $launcherId -gt 0) {
  $launcher = Get-Process -Id $launcherId -ErrorAction SilentlyContinue
  if ($launcher -and (!$saved.startedAt -or [math]::Abs(($launcher.StartTime.ToUniversalTime() - ([datetimeoffset]$saved.startedAt).UtcDateTime).TotalSeconds) -lt 5)) {
   throw 'Run stop.cmd before upgrading.'
  }
 }
}
$port=if($env:PORT){$env:PORT}else{'8770'}
try{$online=Invoke-RestMethod ('http://127.0.0.1:'+ $port +'/api/health') -TimeoutSec 2}catch{$online=$null}
if($online.app -eq 'tikhub-leads'){throw 'A workspace is still listening. Stop it before upgrading.'}
$work=Join-Path $data ('upgrades\'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8))
$stage=Join-Path $work 'new'
$previous=Join-Path $work 'previous'
New-Item -ItemType Directory -Path $stage,$previous -Force|Out-Null
Expand-Archive -LiteralPath $packagePath -DestinationPath $stage
if (!(Test-Path -LiteralPath (Join-Path $stage 'package.json'))) {
 $subDirs = @(Get-ChildItem -LiteralPath $stage -Directory)
 if ($subDirs.Count -eq 1 -and (Test-Path -LiteralPath (Join-Path $subDirs[0].FullName 'package.json'))) {
  $stage = $subDirs[0].FullName
 }
}
if (!(Test-Path -LiteralPath (Join-Path $stage 'package.json'))) { throw 'Package is missing package.json.' }
$node = Join-Path $root 'runtime\node\node.exe'
if (!(Test-Path -LiteralPath $node)) { $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source }
# 使用 PowerShell 原生校验新包内的 runtime-manifest.json（避免耦合旧版 runtime-check.mjs 阻断跨版本升级）
$runtimeManifest = Join-Path $stage 'runtime-manifest.json'
if (Test-Path -LiteralPath $runtimeManifest) {
 $rawManifest = Get-Content -LiteralPath $runtimeManifest -Raw | ConvertFrom-Json
 $rows = @()
 if ($rawManifest -is [System.Array]) { $rows = $rawManifest }
 elseif ($null -ne $rawManifest -and $rawManifest.PSObject.Properties['path']) { $rows = @($rawManifest) }
 elseif ($null -ne $rawManifest -and $rawManifest.PSObject.Properties['files']) {
  foreach ($prop in $rawManifest.files.PSObject.Properties) { $rows += [pscustomobject]@{ path = $prop.Name; sha256 = [string]$prop.Value; bytes = $null } }
 }
 if (!$rows.Count) { throw 'New runtime integrity check failed: invalid runtime-manifest.json.' }
 $runtimeRoot = [IO.Path]::GetFullPath((Join-Path $stage 'runtime'))
 $runtimePrefix = $runtimeRoot.TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
 $verifiedFiles = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
 foreach ($row in $rows) {
  $rel = [string]$row.path
  if (!$rel) { throw 'New runtime integrity check failed: invalid runtime-manifest.json entry.' }
  $targetFile = [IO.Path]::GetFullPath((Join-Path $stage ($rel -replace '/','\')))
  if (!$targetFile.StartsWith($runtimePrefix, [System.StringComparison]::OrdinalIgnoreCase) -or !(Test-Path -LiteralPath $targetFile -PathType Leaf)) {
   throw ('New runtime integrity check failed: missing ' + $rel)
  }
  if ($null -ne $row.bytes -and (Get-Item -LiteralPath $targetFile).Length -ne [int64]$row.bytes) {
   throw ('New runtime integrity check failed: size mismatch for ' + $rel)
  }
  $actualHash = (Get-FileHash -LiteralPath $targetFile -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne ([string]$row.sha256).ToLowerInvariant()) { throw ('New runtime integrity check failed: checksum mismatch for ' + $rel) }
  [void]$verifiedFiles.Add($targetFile)
 }
 if (!$verifiedFiles.Contains((Join-Path $runtimeRoot 'node\node.exe'))) {
  throw 'New runtime integrity check failed: missing runtime/node/node.exe'
 }
} elseif (Test-Path -LiteralPath (Join-Path $stage 'runtime')) {
 throw 'New runtime integrity check failed: runtime directory is missing runtime-manifest.json.'
}
$adminDb = if (Test-Path -LiteralPath (Join-Path $root 'src\admin-db.mjs')) { Join-Path $root 'src\admin-db.mjs' } else { Join-Path $root 'admin-db.mjs' }
if (Test-Path -LiteralPath (Join-Path $data 'leads.db')) {
 Push-Location -LiteralPath $root
 try {
  & $node $adminDb backup
  if ($LASTEXITCODE -ne 0) { throw 'Database backup failed.' }
 } finally {
  Pop-Location
 }
}
$files=Get-ChildItem -LiteralPath $stage -File
foreach($f in $files){$old=Join-Path $root $f.Name;if(Test-Path -LiteralPath $old){Copy-Item -LiteralPath $old -Destination $previous}}
foreach($folder in @('src','scripts','public','runtime')){if(Test-Path -LiteralPath (Join-Path $root $folder)){Copy-Item -LiteralPath (Join-Path $root $folder) -Destination $previous -Recurse}}
try{
 foreach($f in $files){Copy-Item -LiteralPath $f.FullName -Destination (Join-Path $root $f.Name) -Force}
 foreach($folder in @('src','scripts','public','runtime')){if(Test-Path -LiteralPath (Join-Path $stage $folder)){New-Item -ItemType Directory -Path (Join-Path $root $folder) -Force|Out-Null;Copy-Item -Path (Join-Path $stage ($folder+'\*')) -Destination (Join-Path $root $folder) -Recurse -Force}}
}catch{
 Get-ChildItem -LiteralPath $previous -File|Copy-Item -Destination $root -Force
 foreach($folder in @('src','scripts','public','runtime')){if(Test-Path -LiteralPath (Join-Path $previous $folder)){Copy-Item -Path (Join-Path $previous ($folder+'\*')) -Destination (Join-Path $root $folder) -Recurse -Force}}
 throw 'Upgrade failed; previous program files were restored. Do not delete the upgrade backup.'
}
$services=Join-Path $stage 'deployment\services.json'
if(Test-Path -LiteralPath $services){New-Item -ItemType Directory -Path (Join-Path $root 'deployment') -Force|Out-Null;Copy-Item -LiteralPath $services -Destination (Join-Path $root 'deployment\services.json') -Force}
Write-Output ('Upgrade complete. Local data and deployment configuration retained. Previous files: '+$previous)


