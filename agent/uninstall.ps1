# Removes the agent (run as Administrator)
Unregister-ScheduledTask -TaskName 'OfficeMonitorAgent' -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.CommandLine -like '*OfficeMonitor\agent.ps1*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Remove-Item 'C:\ProgramData\OfficeMonitor' -Recurse -Force -ErrorAction SilentlyContinue
Write-Host 'Office Monitor agent removed.' -ForegroundColor Green
