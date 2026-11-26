param([Parameter(Mandatory=$true)][string]$Package)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$packagePath=(Resolve-Path -LiteralPath $Package).Path
$receipt=$packagePath+'.sha256'
if (!(Test-Path -LiteralPath $receipt)) { throw 'Place the supplied .sha256 file next to the ZIP before upgrading.' }
$expected=(Get-Content -LiteralPath $receipt -Raw).Trim().Split(' ')[0]
if ((Get-FileHash -LiteralPath $packagePath -Algorithm SHA256).Hash -ne $expected) { throw 'Package checksum mismatch.' }
$pidFile=Join-Path $root 'data\supervisor.json'
if(Test-Path -LiteralPath $pidFile){$saved=Get-Content -LiteralPath $pidFile -Raw|ConvertFrom-Json;if(Get-Process -Id ([int]$saved.pid) -ErrorAction SilentlyContinue){throw 'Run stop.cmd before upgrading.'}}
$port=if($env:PORT){$env:PORT}else{'8770'}
try{$online=Invoke-RestMethod ('http://127.0.0.1:'+ $port +'/api/health') -TimeoutSec 2}catch{$online=$null}
if($online){throw 'A workspace is still listening. Stop it before upgrading.'}
$work=Join-Path $root ('data\upgrades\'+(Get-Date -Format 'yyyyMMdd-HHmmss'))
$stage=Join-Path $work 'new'
$previous=Join-Path $work 'previous'
New-Item -ItemType Directory -Path $stage,$previous -Force|Out-Null
Expand-Archive -LiteralPath $packagePath -DestinationPath $stage
if (!(Test-Path -LiteralPath (Join-Path $stage 'runtime\node\node.exe'))) {
 $subDirs = @(Get-ChildItem -LiteralPath $stage -Directory)
 if ($subDirs.Count -eq 1 -and (Test-Path -LiteralPath (Join-Path $subDirs[0].FullName 'runtime\node\node.exe'))) {
  $stage = $subDirs[0].FullName
 }
}
$verify=Join-Path $stage 'verify-upgrade.mjs'
$rcImport = if (Test-Path -LiteralPath (Join-Path $stage 'src\runtime-check.mjs')) { './src/runtime-check.mjs' } else { './runtime-check.mjs' }
Set-Content -LiteralPath $verify -Encoding utf8 -Value "import {verifyRuntime} from '$rcImport';import {fileURLToPath} from 'node:url';verifyRuntime(fileURLToPath(new URL('.',import.meta.url)));"
& (Join-Path $stage 'runtime\node\node.exe') $verify
if($LASTEXITCODE -ne 0){throw 'New runtime integrity check failed. Current program was not replaced.'}
$adminDb = if (Test-Path -LiteralPath (Join-Path $root 'src\admin-db.mjs')) { Join-Path $root 'src\admin-db.mjs' } else { Join-Path $root 'admin-db.mjs' }
if(Test-Path -LiteralPath (Join-Path $root 'data\leads.db')){& (Join-Path $root 'runtime\node\node.exe') $adminDb backup;if($LASTEXITCODE -ne 0){throw 'Database backup failed.'}}
$files=Get-ChildItem -LiteralPath $stage -File|Where-Object Name -ne 'verify-upgrade.mjs'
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


