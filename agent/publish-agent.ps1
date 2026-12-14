# Publishes agent.ps1 to S3, so every office PC picks it up (within an hour) by itself.
#
#   PC: agent.ps1  --scp-->  EC2: ~/prohori/  --deploy.sh-->  S3: agent/agent.ps1 + version.txt
#
# Run (normal PowerShell, no Administrator needed), from this folder:
#   powershell -ExecutionPolicy Bypass -File publish-agent.ps1
#
# If your key or server ever changes, pass them in:
#   ... -KeyPath "D:\All Downloads\reham.pem" -Server ubuntu@13.238.115.171

param(
  [string]$KeyPath = 'D:\All Downloads\reham.pem',
  [string]$Server  = 'ubuntu@13.238.115.171',
  [string]$Bucket  = 'prohori-agent',
  [string]$Region  = 'ap-southeast-2'
)

$ErrorActionPreference = 'Stop'
$agent  = Join-Path $PSScriptRoot 'agent.ps1'
$record = Join-Path $PSScriptRoot '.published.json'   # what this script published last time

function Fail($msg) { Write-Host ''; Write-Host $msg -ForegroundColor Red; Write-Host ''; exit 1 }

if (-not (Test-Path $agent))   { Fail "agent.ps1 not found next to this script ($agent)." }
if (-not (Test-Path $KeyPath)) { Fail "SSH key not found: $KeyPath`nPass the right path:  -KeyPath `"C:\path\to\reham.pem`"" }

# 1. check the script is valid PowerShell before it goes to every PC
$errs = $null
$null = [System.Management.Automation.Language.Parser]::ParseFile($agent, [ref]$null, [ref]$errs)
if ($errs) { Fail ("agent.ps1 has syntax errors - NOT publishing:`n  " + (($errs | ForEach-Object { $_.Message }) -join "`n  ")) }

# 2. keep the readable version honest.
# The hash always changes with the code, but the version people read does not - unless
# someone remembers. So: code changed and version did not -> raise the last number.
# Set $AgentVersion yourself for a real change (1.1.0 -> 1.2.0) and this leaves it alone.
$versionPattern = "(?m)^(\s*\`$AgentVersion\s*=\s*')([^']+)(')"
$text = [IO.File]::ReadAllText($agent)
if ($text -notmatch $versionPattern) { Fail "agent.ps1 has no `$AgentVersion = '...' line - add one near the top." }
$version = $Matches[2]

$last = if (Test-Path $record) { Get-Content $record -Raw | ConvertFrom-Json } else { $null }
$hashNow = (Get-FileHash $agent -Algorithm SHA256).Hash.ToLower()

if ($last -and $last.hash -ne $hashNow -and $last.version -eq $version) {
  $parts = $version -split '\.'
  if ($parts.Count -ge 2 -and ($parts[-1] -match '^\d+$')) {
    $parts[-1] = [string]([int]$parts[-1] + 1)
    $bumped = $parts -join '.'
    # Replace only the quoted value, so the rest of the file is byte-for-byte untouched.
    [IO.File]::WriteAllText($agent, [regex]::Replace($text, $versionPattern, "`${1}$bumped`${3}", 1))
    Write-Host "Version bumped automatically: $version -> $bumped  (code changed, version had not)" -ForegroundColor Yellow
    $version = $bumped
  } else {
    Write-Host "Could not bump '$version' automatically - publishing it unchanged." -ForegroundColor Yellow
  }
}

$localHash = (Get-FileHash $agent -Algorithm SHA256).Hash.ToLower()
Write-Host ''
Write-Host "Publishing agent.ps1   v$version   (sha256 $($localHash.Substring(0,12))...)" -ForegroundColor Cyan

# 2. copy to the server
Write-Host '1/3  Copying to the server...' -ForegroundColor Cyan
& ssh -i "$KeyPath" "$Server" "mkdir -p ~/prohori"
if ($LASTEXITCODE -ne 0) { Fail 'Could not reach the server over SSH. Is the IP right and SSH open from your IP?' }
& scp -i "$KeyPath" "$agent" "${Server}:~/prohori/agent.ps1"
if ($LASTEXITCODE -ne 0) { Fail 'scp failed.' }

# 3. upload to S3 from the server (deploy.sh uses the EC2 IAM role, no keys)
Write-Host '2/3  Uploading to S3...' -ForegroundColor Cyan
& ssh -i "$KeyPath" "$Server" "~/prohori/deploy.sh"
if ($LASTEXITCODE -ne 0) { Fail 'deploy.sh failed on the server (see the message above).' }

# 4. verify what is actually live
Write-Host '3/3  Verifying...' -ForegroundColor Cyan
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$url = "https://$Bucket.s3.$Region.amazonaws.com/agent/version.txt?t=$((Get-Date).Ticks)"
try {
  $published = (Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 20).Content.Trim().ToLower()
} catch {
  Fail ("Uploaded, but could not read version.txt: " + $_.Exception.Message)
}

Write-Host ''
if ($published -eq $localHash) {
  Write-Host "Published v$version. Every PC will update itself within an hour." -ForegroundColor Green
  Write-Host "To update one PC right now, run on that PC:  Start-ScheduledTask -TaskName 'OfficeMonitorUpdater'"
  # Remembered so the next run can tell whether the code moved without the version.
  @{ version = $version; hash = $localHash; publishedAt = (Get-Date).ToString('s') } |
    ConvertTo-Json | Set-Content $record -Encoding UTF8
} else {
  Write-Host 'Mismatch! S3 does not have the file you just sent.' -ForegroundColor Red
  Write-Host "  local: $localHash"
  Write-Host "  on S3: $published"
}
Write-Host ''
