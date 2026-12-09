# Installs the agent on an employee PC (must be run as Administrator).
# The agent starts automatically in the background whenever any user logs in.

$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Please run this script with "Run as Administrator".' -ForegroundColor Red
  exit 1
}

$target = 'C:\ProgramData\OfficeMonitor'
New-Item -ItemType Directory -Force $target | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'agent.ps1') $target -Force
Copy-Item (Join-Path $PSScriptRoot 'config.json') $target -Force

# Agent files only admins can change
icacls $target /inheritance:r /grant:r 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' 'Users:(OI)(CI)RX' | Out-Null

# conhost --headless = no window at all. Plain -WindowStyle Hidden still opens a window when
# Windows Terminal is the default terminal (Windows 11), and closing that window kills the agent.
$action = New-ScheduledTaskAction -Execute 'conhost.exe' `
  -Argument "--headless powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$target\agent.ps1`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$principal = New-ScheduledTaskPrincipal -GroupId 'BUILTIN\Users' -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName 'OfficeMonitorAgent' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName 'OfficeMonitorAgent'

Write-Host 'Office Monitor agent installed and started.' -ForegroundColor Green
Write-Host "Log: %LOCALAPPDATA%\OfficeMonitor\agent.log"
