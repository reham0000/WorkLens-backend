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
$agent = Join-Path $PSScriptRoot 'agent.ps1'

function Fail($msg) { Write-Host ''; Write-Host $msg -ForegroundColor Red; Write-Host ''; exit 1 }

if (-not (Test-Path $agent))   { Fail "agent.ps1 not found next to this script ($agent)." }
if (-not (Test-Path $KeyPath)) { Fail "SSH key not found: $KeyPath`nPass the right path:  -KeyPath `"C:\path\to\reham.pem`"" }

# 1. check the script is valid PowerShell before it goes to every PC
$errs = $null
$null = [System.Management.Automation.Language.Parser]::ParseFile($agent, [ref]$null, [ref]$errs)
if ($errs) { Fail ("agent.ps1 has syntax errors - NOT publishing:`n  " + (($errs | ForEach-Object { $_.Message }) -join "`n  ")) }

$localHash = (Get-FileHash $agent -Algorithm SHA256).Hash.ToLower()
Write-Host ''
Write-Host "Publishing agent.ps1   (sha256 $($localHash.Substring(0,12))...)" -ForegroundColor Cyan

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
  Write-Host 'Published. Every PC will update itself within an hour.' -ForegroundColor Green
  Write-Host "To update one PC right now, run on that PC:  Start-ScheduledTask -TaskName 'OfficeMonitorUpdater'"
} else {
  Write-Host 'Mismatch! S3 does not have the file you just sent.' -ForegroundColor Red
  Write-Host "  local: $localHash"
  Write-Host "  on S3: $published"
}
Write-Host ''
