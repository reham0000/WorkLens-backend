# Prohori agent auto-update (S3) — setup checklist

Goal: edit `agent.ps1` on your PC → publish once → every office PC pulls the new version within an hour, by itself.

```
Your PC            EC2 server            S3 (prohori-agent)          every office PC
agent.ps1  --scp--> deploy.sh --upload--> agent/agent.ps1   <--pull hourly-- OfficeMonitorUpdater task
                    (hash -> version.txt)  agent/version.txt           (verifies hash, replaces, restarts)
```

Files in this folder:
- `publish-agent.ps1` — **run this to publish** (PC → server → S3, then verifies).
- `deploy.sh` — runs on the server, uploads agent.ps1 + its SHA256 to S3.
- `prohori-updater.ps1` — the hourly updater that runs on each PC.
- `install-updater.ps1` — adds the updater to a PC that was set up before auto-update existed.
  (New installs get it automatically from `install.ps1` / the invite installer.)

Bucket used everywhere below: **prohori-agent**, region **ap-southeast-2**. If you use another name/region, change it in: `deploy.sh` (BUCKET/REGION), `prohori-updater.ps1` ($base), and the two JSON policies below.

---

## A. AWS — one-time setup (in the Console)

### A1. Create the bucket
S3 → Create bucket → name `prohori-agent`, region `ap-southeast-2 (Sydney)`.

### A2. Let PCs READ the `agent/` folder
The PCs download over plain HTTPS, so the `agent/` path must be readable.
- Bucket → **Permissions** → **Block public access** → turn OFF "Block public access through bucket policies" (keep the others on).
- Bucket → **Permissions** → **Bucket policy** → paste:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PublicReadAgent",
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::prohori-agent/agent/*"
    }
  ]
}
```
(Only the `agent/` folder becomes readable. Put NO secrets in agent.ps1 — tokens live in each PC's own config, not in the script.)

### A3. IAM role so the server can UPLOAD (no keys on the server)
- IAM → **Policies** → Create policy → JSON → name `ProhoriAgentUpload`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "UploadAgent",
      "Effect": "Allow",
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::prohori-agent/agent/*"
    }
  ]
}
```
- IAM → **Roles** → Create role → AWS service → **EC2** → attach `ProhoriAgentUpload` → name `ec2-prohori-upload`.
- EC2 → Instances → your server → **Actions → Security → Modify IAM role** → pick `ec2-prohori-upload` → Update.

---

## B. Server — one-time setup (SSH into the EC2 box)

### B1. Install AWS CLI
```bash
sudo apt install -y unzip
curl -s "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscliv2.zip
unzip -q /tmp/awscliv2.zip -d /tmp
sudo /tmp/aws/install
rm -rf /tmp/aws /tmp/awscliv2.zip
aws --version
df -h /          # check disk after install
```

### B2. Verify the role works (no keys needed)
```bash
aws sts get-caller-identity     # should print the role ARN (may take 1-2 min after attaching)
```

### B3. Put deploy.sh on the server
Copy `deploy.sh` from this folder into `~/prohori/` on the server (scp it, or paste it), then:
```bash
chmod +x ~/prohori/deploy.sh
```

---

## C. Each office PC — one-time setup (run once per PC)

**New PCs need nothing here.** The normal invite install (`irm <server>/api/install/<code> | iex`)
and `install.ps1` both install the updater and its hourly task themselves.

This section is only for a PC where the agent was installed **before** that change — the three
PCs set up in Dec 2026 (Mobin, sajid, Ibrahim) are already done.

Copy this whole `agent` folder to the PC (or at least `install-updater.ps1` + `prohori-updater.ps1`, side by side), then in a normal PowerShell:
```powershell
powershell -ExecutionPolicy Bypass -File install-updater.ps1
```
Click **Yes** on the UAC prompt. It installs the updater and an hourly task, and runs it once.
Do this on each PC (Mobin, sajid, Ibrahim). After this you never touch the PCs again.

---

## D. Publish an update (the routine you repeat)

Edit `agent.ps1`, then from this folder (normal PowerShell, no Administrator):
```powershell
powershell -ExecutionPolicy Bypass -File publish-agent.ps1
```
That one command checks the script for syntax errors, scp's it to the server, runs `deploy.sh`
there, and verifies that S3 really serves the file you just sent.

By hand it is the same three steps:
```
1) Edit agent.ps1 on your PC.
2) scp -i reham.pem agent.ps1 ubuntu@<server-ip>:~/prohori/agent.ps1
3) On the server:  ~/prohori/deploy.sh
```
Within ~1 hour every PC updates itself. To push to one PC immediately for testing:
`Start-ScheduledTask -TaskName 'OfficeMonitorUpdater'` (on that PC).

Check what was published:
```
curl https://prohori-agent.s3.ap-southeast-2.amazonaws.com/agent/version.txt   (64-char hash = ok)
```

**Rule:** S3 is now the source of truth. Always publish after changing `agent.ps1` — a PC installed
with a newer local copy will otherwise sync back down to whatever S3 still has.

---

## Security notes
- Server uploads via **IAM role**, not stored keys.
- Keep **SSH open only from your IP** (EC2 Security Group).
- The updater installs a new agent **only if its SHA256 matches** the published `version.txt` (tamper check).
- Risk to accept: if the server is compromised, a bad agent.ps1 could reach all PCs. Stronger protection = **sign agent.ps1** and verify the signature in the updater (ask to add this later).
- Never put tokens/passwords in agent.ps1 (the `agent/` folder is publicly readable).

## Troubleshooting
- `Unable to locate credentials` → IAM role not attached yet / wait 1-2 min / re-check Modify IAM role.
- `AccessDenied` → bucket name or policy Resource name mismatch (`prohori-agent`).
- `NoSuchBucket` → bucket is in a different region; fix REGION in deploy.sh.
- PC not updating → open `C:\ProgramData\OfficeMonitor\updater.log` on that PC.
