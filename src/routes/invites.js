// Invite links: the admin creates a one-time link for an employee. The employee opens it,
// agrees, and runs a single PowerShell command that installs the agent with its own token.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { getDb } from '../db.js';
import { forgetAgentToken, requireAdmin } from '../auth.js';
import { emitChange } from '../realtime.js';
import { getAgentConfig } from '../agentConfig.js';

const router = Router();
const AGENT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'agent');
const invites = () => getDb().collection('invites');

const newCode = () => crypto.randomBytes(9).toString('base64url'); // 12 chars, impossible to guess
const newAgentToken = () => crypto.randomBytes(24).toString('hex'); // 48 chars

export function inviteStatus(inv) {
  if (inv.revokedAt) return 'revoked';
  if (inv.installedAt) return 'installed';
  if (inv.expiresAt < new Date()) return 'expired';
  if (inv.agreedAt) return 'agreed';
  return 'pending';
}

/** The address employee PCs use to reach this API (PUBLIC_SERVER_URL in .env). */
function serverUrl(req) {
  const fromEnv = process.env.PUBLIC_SERVER_URL;
  return (fromEnv || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

const installCommand = (req, code) => `irm ${serverUrl(req)}/api/install/${code} | iex`;

const publicView = (inv) => ({
  code: inv._id,
  name: inv.name,
  status: inviteStatus(inv),
  createdAt: inv.createdAt,
  expiresAt: inv.expiresAt,
  agreedAt: inv.agreedAt || null,
  installedAt: inv.installedAt || null,
  employeeId: inv.employeeId || null,
  hostname: inv.hostname || null,
  revokedAt: inv.revokedAt || null,
});

/* ---------------- admin ---------------- */

router.get('/invites', requireAdmin, async (_req, res) => {
  const list = await invites().find({}, { projection: { agentToken: 0 } }).sort({ createdAt: -1 }).limit(300).toArray();
  res.json({ dashboardUrl: process.env.PUBLIC_DASHBOARD_URL || null, invites: list.map(publicView) });
});

router.post('/invites', requireAdmin, async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  if (!name) return res.status(400).json({ error: 'Employee name is required' });
  const hours = Math.min(Math.max(Number(req.body?.hours) || 24, 1), 24 * 7);
  const now = new Date();
  const doc = {
    _id: newCode(),
    name,
    agentToken: newAgentToken(),
    createdAt: now,
    expiresAt: new Date(now.getTime() + hours * 3600_000),
  };
  await invites().insertOne(doc);
  res.json({ dashboardUrl: process.env.PUBLIC_DASHBOARD_URL || null, invite: publicView(doc) });
  emitChange('invites');
});

/** Cancel an invite (keeps the row for the record). If the agent is already installed, that PC stops being accepted. */
router.post('/invites/:code/cancel', requireAdmin, async (req, res) => {
  const inv = await invites().findOneAndUpdate(
    { _id: req.params.code, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!inv) return res.status(404).json({ error: 'Invite not found' });
  forgetAgentToken(inv.agentToken);
  res.json({ ok: true, invite: publicView(inv) });
  emitChange('invites');
});

/** Permanently remove an invite row from the list. Does not touch the employee or their reports. */
router.delete('/invites/:code', requireAdmin, async (req, res) => {
  const inv = await invites().findOne({ _id: req.params.code });
  if (!inv) return res.status(404).json({ error: 'Invite not found' });
  forgetAgentToken(inv.agentToken);
  await invites().deleteOne({ _id: req.params.code });
  res.json({ ok: true });
  emitChange('invites');
});

/* ---------------- public (employee) ---------------- */

const STATUS_MESSAGE = {
  revoked: 'This invite was cancelled. Ask your admin for a new link.',
  expired: 'This invite link has expired. Ask your admin for a new link.',
  installed: 'This invite was already used. Prohori is installed.',
};

async function monitoringInfo() {
  try {
    const cfg = JSON.parse(await fs.readFile(path.join(AGENT_DIR, 'config.json'), 'utf8'));
    // the admin can change the screenshot setting live from the dashboard -> show the current value
    const live = await getAgentConfig();
    return {
      windowTitles: cfg.sendWindowTitles !== false,
      screenshots: live.screenshots,
      screenshotMinutes: Math.round(live.screenshotIntervalSec / 60),
      idleMinutes: Math.round((cfg.idleThresholdSec || 120) / 60),
    };
  } catch {
    return { windowTitles: true, screenshots: true, screenshotMinutes: 5, idleMinutes: 2 };
  }
}

router.get('/join/:code', async (req, res) => {
  const inv = await invites().findOne({ _id: req.params.code });
  if (!inv) return res.status(404).json({ error: 'This invite link is not valid.' });
  const status = inviteStatus(inv);
  res.json({
    name: inv.name,
    status,
    expiresAt: inv.expiresAt,
    message: STATUS_MESSAGE[status] || null,
    monitoring: await monitoringInfo(),
    command: status === 'agreed' ? installCommand(req, inv._id) : null,
  });
});

router.post('/join/:code/agree', async (req, res) => {
  const inv = await invites().findOne({ _id: req.params.code });
  if (!inv) return res.status(404).json({ error: 'This invite link is not valid.' });
  const status = inviteStatus(inv);
  if (status !== 'pending' && status !== 'agreed') return res.status(410).json({ error: STATUS_MESSAGE[status] });
  if (status === 'pending') {
    await invites().updateOne(
      { _id: inv._id },
      { $set: { agreedAt: new Date(), agreedFrom: { ip: req.ip, userAgent: String(req.get('user-agent') || '').slice(0, 300) } } }
    );
    emitChange('invites');
  }
  res.json({ ok: true, command: installCommand(req, inv._id) });
});

/* ---------------- install script (run with: irm <url> | iex) ---------------- */

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const b64 = (buf) => Buffer.from(buf).toString('base64');
const encodedCommand = (cmd) => Buffer.from(cmd, 'utf16le').toString('base64');

function psMessage(text) {
  return `Write-Host ''\nWrite-Host ${psQuote(text)} -ForegroundColor Red\nWrite-Host ''\n`;
}

/* A double-click installer, for employees who never use PowerShell.
   It is a tiny .cmd that runs the same one-line command as below. */
router.get('/install/:code/download', async (req, res) => {
  const inv = await invites().findOne({ _id: req.params.code });
  const notice = (msg) => ['@echo off', 'title Prohori', 'echo.', `echo   ${msg}`, 'echo.', 'pause'];

  let lines;
  if (!inv) lines = notice('This invite link is not valid. Ask your admin for a new one.');
  else {
    const status = inviteStatus(inv);
    if (status === 'pending') lines = notice('Open the invite link in your browser and click "I agree" first.');
    else if (status !== 'agreed') lines = notice(STATUS_MESSAGE[status]);
    else {
      await invites().updateOne({ _id: inv._id }, { $set: { scriptServedAt: new Date() } });
      lines = [
        '@echo off',
        'title Install Prohori',
        'echo.',
        'echo   Installing Prohori on this PC...',
        'echo   If Windows asks for permission, click Yes.',
        'echo.',
        `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm '${serverUrl(req)}/api/install/${inv._id}' | iex"`,
        'echo.',
        'pause',
      ];
    }
  }

  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment; filename="Install Prohori.cmd"');
  res.send(`${lines.join('\r\n')}\r\n`); // .cmd files need CRLF
});

router.get('/install/:code', async (req, res) => {
  res.type('text/plain; charset=utf-8');
  const inv = await invites().findOne({ _id: req.params.code });
  if (!inv) return res.send(psMessage('This invite link is not valid.'));
  const status = inviteStatus(inv);
  if (status === 'pending') return res.send(psMessage('Open the invite link in your browser and click "I agree" first.'));
  if (status !== 'agreed') return res.send(psMessage(STATUS_MESSAGE[status]));

  const template = JSON.parse(await fs.readFile(path.join(AGENT_DIR, 'config.json'), 'utf8'));
  const config = { ...template, serverUrl: serverUrl(req), agentToken: inv.agentToken, employeeName: inv.name };
  const configBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(config, null, 2), 'utf8')]);
  const agentBytes = await fs.readFile(path.join(AGENT_DIR, 'agent.ps1'));
  const updaterBytes = await fs.readFile(path.join(AGENT_DIR, 'prohori-updater.ps1'));
  const selfUrl = `${serverUrl(req)}/api/install/${inv._id}`;

  await invites().updateOne({ _id: inv._id }, { $set: { scriptServedAt: new Date() } });

  res.send(`# Prohori installer for ${inv.name.replace(/[\r\n]/g, ' ')}
& {
  $ErrorActionPreference = 'Stop'
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) {
    Write-Host ''
    Write-Host 'Administrator permission is needed. Click "Yes" in the window that opens.' -ForegroundColor Yellow
    Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -NoExit -EncodedCommand ${encodedCommand(`irm ${psQuote(selfUrl)} | iex`)}'
    return
  }
  try {
    Write-Host ''
    Write-Host 'Installing Prohori...' -ForegroundColor Cyan
    $target = 'C:\\ProgramData\\OfficeMonitor'

    # stop an older copy if one is running
    Get-ScheduledTask -TaskName 'OfficeMonitorAgent' -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
      Where-Object { $_.CommandLine -like '*OfficeMonitor\\agent.ps1*' } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

    New-Item -ItemType Directory -Force $target | Out-Null
    [IO.File]::WriteAllBytes("$target\\agent.ps1", [Convert]::FromBase64String('${b64(agentBytes)}'))
    [IO.File]::WriteAllBytes("$target\\config.json", [Convert]::FromBase64String('${b64(configBytes)}'))
    icacls $target /inheritance:r /grant:r 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' 'Users:(OI)(CI)RX' | Out-Null

    # conhost --headless = no window at all. Plain -WindowStyle Hidden still opens a window when
    # Windows Terminal is the default terminal (Windows 11), and closing that window kills the agent.
    $agentArgs = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \`"$target\\agent.ps1\`""
    $action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe $agentArgs"
    $trigger = New-ScheduledTaskTrigger -AtLogOn
    $principal = New-ScheduledTaskPrincipal -GroupId 'BUILTIN\\Users' -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName 'OfficeMonitorAgent' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName 'OfficeMonitorAgent'

    # Auto-updater: from now on this PC fetches new agent versions by itself (hourly, SYSTEM).
    # It only installs agent.ps1 when the published SHA256 matches what it downloaded.
    [IO.File]::WriteAllBytes("$target\\prohori-updater.ps1", [Convert]::FromBase64String('${b64(updaterBytes)}'))
    (Get-FileHash "$target\\agent.ps1" -Algorithm SHA256).Hash.ToLower() | Out-File "$target\\agent.version" -Encoding ascii -NoNewline
    $uAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $target + '\\prohori-updater.ps1"')
    $uTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 1)
    $uPrincipal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $uSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName 'OfficeMonitorUpdater' -Action $uAction -Trigger $uTrigger -Principal $uPrincipal -Settings $uSettings -Force | Out-Null

    Start-Sleep -Seconds 4
    $running = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*OfficeMonitor\\agent.ps1*' }
    if (-not $running) {
      Write-Host ''
      Write-Host 'Installed, but the agent did not start yet. Sign out and sign in again (or restart the PC).' -ForegroundColor Yellow
      Write-Host ''
      return
    }

    Write-Host ''
    Write-Host ${psQuote(`Done! This PC is now connected as "${inv.name}".`)} -ForegroundColor Green
    Write-Host 'Auto-update is on: this PC keeps the agent up to date by itself.' -ForegroundColor Green
    Write-Host 'You can close this window.'
    Write-Host ''
  } catch {
    Write-Host ''
    Write-Host ('Install failed: ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host ''
  }
}
`);
});

export default router;
