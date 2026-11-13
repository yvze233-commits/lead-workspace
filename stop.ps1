$ErrorActionPreference = 'Stop'
$pidFile = Join-Path $PSScriptRoot 'data\supervisor.json'
if (!(Test-Path -LiteralPath $pidFile)) { Write-Output 'No managed launcher found.'; exit 0 }
$saved = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
$process = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$saved.pid)
$expected = Join-Path $PSScriptRoot 'supervisor.mjs'
if (!$process -or $process.CommandLine -notmatch [regex]::Escape($expected)) { throw 'Launcher identity does not match. No process was stopped.' }
& taskkill /PID ([string]$saved.pid) /T /F
if ($LASTEXITCODE -ne 0) { throw 'Could not stop launcher tree.' }
Remove-Item -LiteralPath $pidFile
Write-Output 'Workspace and its bundled browser service stopped.'
