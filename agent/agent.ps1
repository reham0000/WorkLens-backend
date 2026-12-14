# Prohori Agent
# Every few seconds it records the active app, window title and idle state, and sends them to the server.
# It also takes a periodic screenshot. It does NOT record keystrokes.

param([string]$ConfigPath = (Join-Path $PSScriptRoot 'config.json'))

# A name for humans, shown on the Agent health page. Raise it yourself for a real change
# (1.1.0 -> 1.2.0); publish-agent.ps1 bumps the last number on its own if you forget.
# The auto-update still works off the file's SHA256, not this line.
$AgentVersion = '1.1.0'

$ErrorActionPreference = 'Continue'
$cfg = Get-Content $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json

$dataDir = Join-Path $env:LOCALAPPDATA 'OfficeMonitor'
New-Item -ItemType Directory -Force $dataDir | Out-Null
$queueFile = Join-Path $dataDir 'queue.json'
$logFile = Join-Path $dataDir 'agent.log'

# Only one agent per user session
$mutex = New-Object System.Threading.Mutex($false, "Local\OfficeMonitorAgent")
if (-not $mutex.WaitOne(0)) { exit }

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class OmWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static uint IdleMs() {
    LASTINPUTINFO l = new LASTINPUTINFO();
    l.cbSize = (uint)Marshal.SizeOf(l);
    if (!GetLastInputInfo(ref l)) return 0;
    return unchecked((uint)Environment.TickCount - l.dwTime);
  }
  public static string Title(IntPtr h) {
    StringBuilder sb = new StringBuilder(512);
    GetWindowText(h, sb, sb.Capacity);
    return sb.ToString();
  }
}
"@

# Capture the full screen even when display scaling (125% / 150%) is on
[void][OmWin]::SetProcessDPIAware()
Add-Type -AssemblyName System.Drawing, System.Windows.Forms

$employeeId = "$($env:COMPUTERNAME)-$($env:USERNAME)".ToLower()
$employeeName = if ($cfg.employeeName) { $cfg.employeeName } else { $env:USERNAME }

# --- Health, reported to the server so the Agent health page can show it ---
# version is the SHA256 of the script actually running, the same number deploy.sh publishes
# as version.txt, so the dashboard can tell at a glance which PCs are behind.
#
# The updater runs as SYSTEM and a normal user cannot even read its scheduled task
# ("Access is denied"), so its health is read from the files it leaves in ProgramData,
# which every user can see.
$agentStartedAt = (Get-Date).ToUniversalTime().ToString('o')
$agentHash = try { (Get-FileHash $PSCommandPath -Algorithm SHA256).Hash.ToLower() } catch { $null }
$updaterDir = 'C:\ProgramData\OfficeMonitor'
$updaterLastChecked = [datetime]::MinValue
$updaterInfo = $null
function Get-FileTimeIso($path) {
  try { if (Test-Path $path) { return (Get-Item $path).LastWriteTimeUtc.ToString('o') } } catch {}
  $null
}
function Get-UpdaterInfo {
  # Refresh at most every 15 minutes; nothing here changes faster than hourly.
  if (((Get-Date) - $script:updaterLastChecked).TotalMinutes -lt 15) { return $script:updaterInfo }
  $script:updaterLastChecked = Get-Date
  $script:updaterInfo = @{
    installed = (Test-Path (Join-Path $updaterDir 'prohori-updater.ps1'))
    # written on every check, so it proves the updater is still running even when there is
    # nothing new to install (older updaters do not write it - then it stays null)
    lastCheck = Get-FileTimeIso (Join-Path $updaterDir 'updater.last')
    # the moment the agent was last actually replaced
    lastUpdate = Get-FileTimeIso (Join-Path $updaterDir 'agent.version')
  }
  $script:updaterInfo
}

function Write-Log($msg) {
  try {
    if ((Test-Path $logFile) -and (Get-Item $logFile).Length -gt 1MB) { Remove-Item $logFile -Force }
    Add-Content -Path $logFile -Value "$(Get-Date -Format s) $msg" -Encoding UTF8
  } catch {}
}

function Get-Snapshot {
  $h = [OmWin]::GetForegroundWindow()
  $app = 'unknown'; $title = ''
  if ($h -ne [IntPtr]::Zero) {
    $title = [OmWin]::Title($h)
    $procId = 0
    [OmWin]::GetWindowThreadProcessId($h, [ref]$procId) | Out-Null
    try { $app = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
  }
  if (-not $cfg.sendWindowTitles) { $title = '' }
  $idle = ([OmWin]::IdleMs() / 1000) -ge $cfg.idleThresholdSec
  [pscustomobject]@{ app = $app; title = $title; idle = $idle }
}

# Offline queue: data is kept if the network or server is down
$queue = New-Object System.Collections.ArrayList
if (Test-Path $queueFile) {
  try {
    $saved = ConvertFrom-Json (Get-Content $queueFile -Raw -Encoding UTF8)
    foreach ($s in $saved) { [void]$queue.Add($s) }
  } catch {}
}

function Send-Queue {
  if ($queue.Count -eq 0) { return }
  $batch = @($queue | Select-Object -First 1000)
  $body = @{
    employeeId = $employeeId
    name       = $employeeName
    hostname   = $env:COMPUTERNAME
    username   = $env:USERNAME
    segments   = $batch
    agent      = @{
      version   = $agentHash
      name      = $AgentVersion
      startedAt = $agentStartedAt
      updater   = (Get-UpdaterInfo)
    }
  } | ConvertTo-Json -Depth 5 -Compress
  try {
    $resp = Invoke-RestMethod -Uri "$($cfg.serverUrl.TrimEnd('/'))/api/agent/activity" -Method Post `
      -Headers @{ 'x-agent-token' = $cfg.agentToken } -ContentType 'application/json; charset=utf-8' `
      -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 8
    $queue.RemoveRange(0, $batch.Count)
    if ($resp) { Update-AgentConfig $resp.config }   # live screenshot settings from the server
  } catch {
    Write-Log "send failed: $($_.Exception.Message)"
    while ($queue.Count -gt 20000) { $queue.RemoveAt(0) }  # cap ~1 week offline
  }
  try {
    if ($queue.Count -gt 0) { ConvertTo-Json @($queue) -Depth 5 -Compress | Set-Content $queueFile -Encoding UTF8 }
    elseif (Test-Path $queueFile) { Remove-Item $queueFile -Force }
  } catch {}
}

function Iso($d) { $d.ToString('o') }

# ---------------- Screenshot ----------------
function Get-Cfg($name, $default) { if ($null -ne $cfg.$name) { $cfg.$name } else { $default } }
$shotEnabled  = [bool](Get-Cfg 'screenshots' $true)
$shotInterval = [int](Get-Cfg 'screenshotIntervalSec' 300)
$shotMaxWidth = [int](Get-Cfg 'screenshotMaxWidth' 1366)
$shotQuality  = [long](Get-Cfg 'screenshotQuality' 45)
$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }

# The server can change the screenshot interval / on-off live (sent back in the activity reply).
function Update-AgentConfig($c) {
  if ($null -eq $c) { return }
  if ($null -ne $c.screenshotIntervalSec) {
    $v = [int]$c.screenshotIntervalSec
    if ($v -ge 10 -and $v -le 7200 -and $v -ne $script:shotInterval) {
      $script:shotInterval = $v
      Write-Log "screenshot interval changed to $v sec"
    }
  }
  if ($null -ne $c.screenshots) { $script:shotEnabled = [bool]$c.screenshots }
}

function ConvertTo-JpegBase64($bmp, [int]$maxWidth, [long]$quality) {
  $scale = [Math]::Min(1.0, $maxWidth / $bmp.Width)
  $w = [int]($bmp.Width * $scale); $h = [int]($bmp.Height * $scale)
  $small = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($small)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($bmp, 0, 0, $w, $h)
  $g.Dispose()
  $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), $quality
  $ms = New-Object System.IO.MemoryStream
  $small.Save($ms, $jpegCodec, $ep)
  $small.Dispose()
  $b64 = [Convert]::ToBase64String($ms.ToArray())
  $ms.Dispose()
  @{ data = $b64; width = $w; height = $h }
}

function Send-Screenshot($snap) {
  $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen   # all monitors together
  $bmp = New-Object System.Drawing.Bitmap $vs.Width, $vs.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($vs.Left, $vs.Top, 0, 0, $bmp.Size)   # throws when the PC is locked -> skipped
    $full = ConvertTo-JpegBase64 $bmp $shotMaxWidth $shotQuality
    $thumb = ConvertTo-JpegBase64 $bmp 320 60
  } finally {
    $g.Dispose(); $bmp.Dispose()
  }
  $body = @{
    employeeId = $employeeId
    hostname   = $env:COMPUTERNAME
    takenAt    = (Iso ([DateTime]::UtcNow))
    app        = $snap.app
    title      = $snap.title
    width      = $full.width
    height     = $full.height
    image      = $full.data
    thumb      = $thumb.data
  } | ConvertTo-Json -Compress
  Invoke-RestMethod -Uri "$($cfg.serverUrl.TrimEnd('/'))/api/agent/screenshot" -Method Post `
    -Headers @{ 'x-agent-token' = $cfg.agentToken } -ContentType 'application/json; charset=utf-8' `
    -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 25 | Out-Null
}

Write-Log 'agent started'
$current = $null
$lastSend = [DateTime]::UtcNow
# prothom screenshot agent chalu howar 1 minute por
$lastShot = [DateTime]::UtcNow.AddSeconds(60 - $shotInterval)

# A gap longer than this means the PC really slept/hibernated, so that time is not counted.
# It must stay well above the longest a loop pass can block on the network (send 8s + screenshot 25s),
# or a slow upload would be mistaken for sleep and its seconds would be thrown away.
$sleepGapSec = [Math]::Max(45, $cfg.sampleIntervalSec * 4)

while ($true) {
  try {
    $snap = Get-Snapshot
    $now = [DateTime]::UtcNow

    # After sleep/hibernate (a big gap) close the old segment and start a new one
    $gap = if ($current) { ($now - $current.endDt).TotalSeconds } else { 0 }

    if ($current -and $gap -lt $sleepGapSec -and $current.app -eq $snap.app -and $current.title -eq $snap.title -and $current.idle -eq $snap.idle) {
      $current.endDt = $now
    } else {
      if ($current) {
        if ($gap -lt $sleepGapSec) { $current.endDt = $now }
        if (($current.endDt - $current.startDt).TotalSeconds -ge 1) {
          [void]$queue.Add([pscustomobject]@{ app = $current.app; title = $current.title; idle = $current.idle; start = (Iso $current.startDt); end = (Iso $current.endDt) })
        }
      }
      $current = [pscustomobject]@{ app = $snap.app; title = $snap.title; idle = $snap.idle; startDt = $now; endDt = $now }
    }

    if (($now - $lastSend).TotalSeconds -ge $cfg.sendIntervalSec) {
      if ($current -and ($current.endDt - $current.startDt).TotalSeconds -ge 1) {
        [void]$queue.Add([pscustomobject]@{ app = $current.app; title = $current.title; idle = $current.idle; start = (Iso $current.startDt); end = (Iso $current.endDt) })
        $current.startDt = $current.endDt
      }
      Send-Queue
      $lastSend = $now
    }

    # No screenshot while idle (nothing is happening)
    if ($shotEnabled -and -not $snap.idle -and ($now - $lastShot).TotalSeconds -ge $shotInterval) {
      $lastShot = $now
      try { Send-Screenshot $snap } catch { Write-Log "screenshot failed: $($_.Exception.Message)" }
    }
  } catch {
    Write-Log "loop error: $($_.Exception.Message)"
  }
  Start-Sleep -Seconds $cfg.sampleIntervalSec
}
