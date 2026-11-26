$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pidFile = Join-Path $root 'data\supervisor.json'
if (!(Test-Path -LiteralPath $pidFile)) { Write-Output 'No managed launcher found.'; exit 0 }
$saved = Get-Content -LiteralPath $pidFile -Raw | ConvertFrom-Json
$process = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$saved.pid)
$expected = Join-Path $root 'src\supervisor.mjs'
$absoluteCommand = $process -and $process.CommandLine -match [regex]::Escape($expected)
$relativeCommand = $process -and $process.CommandLine -match '\s["'']?(src[\\/])?supervisor\.mjs["'']?\s*$'
$sameStart = $saved.startedAt -and $process -and [math]::Abs(($process.CreationDate.ToUniversalTime() - ([datetimeoffset]$saved.startedAt).UtcDateTime).TotalSeconds) -lt 5
if (!$process -or $saved.root -ne $root -or !($absoluteCommand -or ($relativeCommand -and $sameStart))) { throw 'Launcher identity does not match. No process was stopped.' }
& taskkill /PID ([string]$saved.pid) /T /F
if ($LASTEXITCODE -ne 0) { throw 'Could not stop launcher tree.' }
Remove-Item -LiteralPath $pidFile
Write-Output 'Workspace and its bundled browser service stopped.'
