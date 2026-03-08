$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pidFile = Join-Path $root '.run-pids.json'

if (-not (Test-Path $pidFile)) {
  Write-Host 'No PID file found. Nothing to stop.'
  exit 0
}

$entries = Get-Content $pidFile -Raw | ConvertFrom-Json
if ($entries -isnot [System.Array]) { $entries = @($entries) }

foreach ($entry in $entries) {
  $proc = Get-Process -Id $entry.pid -ErrorAction SilentlyContinue
  if ($proc) {
    Stop-Process -Id $entry.pid -Force
    Write-Host "Stopped $($entry.name) (PID $($entry.pid))"
  } else {
    Write-Host "$($entry.name) already stopped (PID $($entry.pid))"
  }
}

Remove-Item $pidFile -Force
Write-Host 'All done.'
