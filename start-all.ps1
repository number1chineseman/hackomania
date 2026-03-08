$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pidFile = Join-Path $root '.run-pids.json'

if (Test-Path $pidFile) {
  Write-Host "Existing PID file found. Run .\stop-all.ps1 first if services are already running."
}

$services = @(
  @{ Name = 'main-page'; Cmd = 'node'; Args = @('server.js'); Dir = Join-Path $root 'main-page'; Url = 'http://localhost:4172' },
  @{ Name = 'community-fund-api'; Cmd = 'node'; Args = @('--env-file=.env','server.js'); Dir = Join-Path $root 'community-fund-api'; Url = 'http://localhost:4175/health' },
  @{ Name = 'communityshield-admin'; Cmd = 'python'; Args = @('-m','http.server','4173'); Dir = Join-Path $root 'communityshield'; Url = 'http://localhost:4173' },
  @{ Name = 'user-portal'; Cmd = 'python'; Args = @('-m','http.server','4174'); Dir = Join-Path $root 'user-portal'; Url = 'http://localhost:4174' }
)

$started = @()
try {
  foreach ($svc in $services) {
    $p = Start-Process -FilePath $svc.Cmd -ArgumentList $svc.Args -WorkingDirectory $svc.Dir -PassThru
    $started += [PSCustomObject]@{ name = $svc.Name; pid = $p.Id; url = $svc.Url }
    Write-Host "Started $($svc.Name) (PID $($p.Id))"
  }

  $started | ConvertTo-Json | Set-Content -Path $pidFile -Encoding UTF8

  Start-Sleep -Seconds 2

  Write-Host ""
  Write-Host "Services are up:"
  Write-Host "Main page: http://localhost:4172"
  Write-Host "Admin portal: http://localhost:4173"
  Write-Host "User portal: http://localhost:4174"
  Write-Host "API health: http://localhost:4175/health"
  Write-Host ""
  Write-Host "Use .\stop-all.ps1 to stop all services."
}
catch {
  Write-Error $_
  foreach ($svc in $started) {
    if (Get-Process -Id $svc.pid -ErrorAction SilentlyContinue) {
      Stop-Process -Id $svc.pid -Force
    }
  }
  throw
}
