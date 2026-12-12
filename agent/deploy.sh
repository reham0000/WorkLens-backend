#!/bin/bash
# Prohori agent publisher (runs on the EC2 server).
# Uploads agent.ps1 to S3 and writes version.txt = its SHA256, so each PC's
# updater only re-installs when the hash actually changes.
#
# Setup once:  chmod +x deploy.sh
# Publish:     ./deploy.sh            (expects agent.ps1 next to this script)
#
# The server uses an EC2 IAM role (s3:PutObject on arn:aws:s3:::prohori-agent/agent/*).
# Do NOT put AWS keys on the server.

set -e
BUCKET=prohori-agent          # <-- your S3 bucket name
REGION=ap-southeast-2        # <-- your bucket region (Sydney)
DIR="$(cd "$(dirname "$0")" && pwd)"

if [ ! -f "$DIR/agent.ps1" ]; then
  echo "agent.ps1 not found next to deploy.sh ($DIR). scp it here first." >&2
  exit 1
fi

# version.txt = sha256 of agent.ps1 (lowercase, no newline)
sha256sum "$DIR/agent.ps1" | cut -d' ' -f1 | tr -d '\n' > /tmp/version.txt

aws s3 cp "$DIR/agent.ps1" "s3://$BUCKET/agent/agent.ps1" \
  --region "$REGION" --cache-control no-cache --content-type "text/plain; charset=utf-8"
aws s3 cp /tmp/version.txt "s3://$BUCKET/agent/version.txt" \
  --region "$REGION" --cache-control no-cache --content-type text/plain

echo "Published. version = $(cat /tmp/version.txt)"
echo "Check: https://$BUCKET.s3.$REGION.amazonaws.com/agent/version.txt"
