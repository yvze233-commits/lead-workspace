$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$data = if (!$env:DATA_DIR) { Join-Path $root 'data' } elseif ([IO.Path]::IsPathRooted($env:DATA_DIR)) { $env:DATA_DIR } else { Join-Path $root $env:DATA_DIR }
$pidFile = Join-Path $data 'supervisor.json'
$stoppedAny = $false
if (Test-Path -LiteralPath $pidFile) {
  $record = Get-Content -LiteralPath $pidFile -Raw
  try { $saved = $record | ConvertFrom-Json } catch { $saved = $null }
  $launcherId = 0
  if ($saved -and [int]::TryParse([string]$saved.pid, [ref]$launcherId) -and $launcherId -gt 0) {
    $process = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $launcherId)
    if ($process) {
      $expected = Join-Path $root 'src\supervisor.mjs'
      $absoluteCommand = $process.CommandLine -match [regex]::Escape($expected)
      $relativeCommand = $process.CommandLine -match '\s["'']?(src[\\/])?supervisor\.mjs["'']?\s*$'
      $sameStart = $saved.startedAt -and [math]::Abs(($process.CreationDate.ToUniversalTime() - ([datetimeoffset]$saved.startedAt).UtcDateTime).TotalSeconds) -lt 5
      if ($saved.root -eq $root -and ($absoluteCommand -or ($relativeCommand -and $sameStart)) -and (!$saved.startedAt -or $sameStart)) {
        & taskkill /PID $launcherId /T /F | Out-Null
        if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $launcherId -ErrorAction SilentlyContinue)) { throw 'Could not stop launcher tree.' }
        $stoppedAny = $true
      }
    }
    if ((Get-Content -LiteralPath $pidFile -Raw -ErrorAction SilentlyContinue) -eq $record) {
      Remove-Item -LiteralPath $pidFile -ErrorAction SilentlyContinue
    }
  }
}
# 安全清理属于本工作目录的孤儿 Node 进程（防止端口僵死导致重启失败）
$rootPattern = [regex]::Escape($root)
$orphans = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object {
  $_.CommandLine -and $_.CommandLine -match $rootPattern -and $_.CommandLine -match '(supervisor|server|hub)\.mjs'
}
foreach ($orphan in $orphans) {
  & taskkill /PID $orphan.ProcessId /T /F 2>$null | Out-Null
  $stoppedAny = $true
}
if ($stoppedAny) { Write-Output 'Workspace and its bundled browser service stopped.' }
else { Write-Output 'No managed launcher found.' }
