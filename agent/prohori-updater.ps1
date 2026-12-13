# Prohori agent auto-updater. Runs hourly as SYSTEM (scheduled task 'OfficeMonitorUpdater').
# Pulls the latest agent.ps1 from S3 and installs it ONLY when the published SHA256
# (version.txt) changes AND the downloaded file matches that hash (integrity check).
#
# This file is written to C:\ProgramData\OfficeMonitor by install-updater.ps1.
# It never touches its own code path, only agent.ps1.

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$base    = 'https://prohori-agent.s3.ap-southeast-2.amazonaws.com/agent'   # <-- bucket/region (Sydney). change here if different
$dir     = 'C:\ProgramData\OfficeMonitor'
$agent   = Join-Path $dir 'agent.ps1'
$verFile = Join-Path $dir 'agent.version'
$log     = Join-Path $dir 'updater.log'
# Touched on every run, including the quiet ones. The agent reads it and reports it, which is
# how the Agent health page can tell "checked, nothing new" apart from "updater has stopped".
$beat    = Join-Path $dir 'updater.last'
function Log($m) { try { Add-Content $log ("{0}  {1}" -f (Get-Date -Format s), $m) } catch {} }

try {
  if (-not (Test-Path $dir)) { exit 0 }   # agent not installed on this PC
  try { (Get-Date -Format s) | Out-File $beat -Encoding ascii -NoNewline } catch {}

  $bust   = (Get-Date).Ticks
  $remote = (Invoke-WebRequest "$base/version.txt?t=$bust" -UseBasicParsing -TimeoutSec 20).Content.Trim().ToLower()
  if ($remote.Length -ne 64) { Log "bad version.txt"; exit 1 }

  $local = if (Test-Path $verFile) { (Get-Content $verFile -Raw).Trim().ToLower() } else { '' }
  if ($remote -eq $local) { exit 0 }      # already up to date

  $tmp = Join-Path $env:TEMP 'prohori-agent.new.ps1'
  Invoke-WebRequest "$base/agent.ps1?t=$bust" -OutFile $tmp -UseBasicParsing -TimeoutSec 60
  $hash = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
  if ($hash -ne $remote) { Log "hash mismatch (got $hash, want $remote) - skipping"; exit 1 }

  Log "updating agent to $remote"
  Get-ScheduledTask 'OfficeMonitorAgent' -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -like '*OfficeMonitor\agent.ps1*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 600

  Copy-Item $tmp $agent -Force
  $remote | Out-File $verFile -Encoding ascii -NoNewline

  Start-ScheduledTask 'OfficeMonitorAgent' -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
  $running = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*OfficeMonitor\agent.ps1*' }
  if (-not $running) {
    Start-Process powershell.exe -ArgumentList '-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',"`"$agent`"" -WindowStyle Hidden
  }
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  Log "done"
} catch {
  Log ("error: " + $_.Exception.Message)
}
