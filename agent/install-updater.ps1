# Installs the Prohori auto-updater on THIS PC (run once per PC).
# Copies prohori-updater.ps1 (next to this file) into C:\ProgramData\OfficeMonitor and
# registers a scheduled task ('OfficeMonitorUpdater') that runs every hour, so the PC pulls
# the latest agent.ps1 from S3 by itself. Asks for Administrator. agent.ps1 is NOT modified.
#
# Run (normal PowerShell is fine, it elevates itself):
#   powershell -ExecutionPolicy Bypass -File install-updater.ps1

$ErrorActionPreference = 'Stop'
$dir       = 'C:\ProgramData\OfficeMonitor'
$source    = Join-Path $PSScriptRoot 'prohori-updater.ps1'
$target    = Join-Path $dir 'prohori-updater.ps1'
$taskName  = 'OfficeMonitorUpdater'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Host 'Asking for Administrator permission (click Yes)...' -ForegroundColor Yellow
  Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',"`"$PSCommandPath`""
  return
}

try {
  if (-not (Test-Path $source)) { throw "prohori-updater.ps1 not found next to this installer ($source)." }
  if (-not (Test-Path $dir))    { throw "Prohori agent is not installed on this PC ($dir missing). Install the agent first." }

  Write-Host 'Installing the updater script...' -ForegroundColor Cyan
  Copy-Item $source $target -Force

  Write-Host 'Registering the hourly update task...' -ForegroundColor Cyan
  $a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $target)
  $t = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 1)
  $p = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $taskName -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null

  Write-Host 'Running the updater once now...' -ForegroundColor Cyan
  Start-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue

  Write-Host ''
  Write-Host 'Done! Auto-updater installed.' -ForegroundColor Green
  Write-Host 'This PC will check S3 and update agent.ps1 every hour. Log: C:\ProgramData\OfficeMonitor\updater.log' -ForegroundColor Green
} catch {
  Write-Host ('Failed: ' + $_.Exception.Message) -ForegroundColor Red
}

Write-Host ''
