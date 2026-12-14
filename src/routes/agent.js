// Endpoints used by the agent running on employee PCs
import { Router } from 'express';
import { getDb } from '../db.js';
import { requireAgent } from '../auth.js';
import { normalizeApp } from '../ml/tokenizer.js';
import { emitChange } from '../realtime.js';
import { getAgentConfig } from '../agentConfig.js';

const router = Router();
const MAX_SEGMENT_SEC = 15 * 60;

/** An invite token works on the one PC it was installed on, not on other PCs. */
function wrongPc(req, hostname) {
  const inv = req.invite;
  return Boolean(inv?.hostname && String(hostname || '').toLowerCase() !== inv.hostname);
}

const isoOrNull = (v) => {
  const d = new Date(v);
  return v && !Number.isNaN(d.getTime()) ? d : null;
};

/**
 * What the agent reports about itself, for the Agent health page. Older agents send nothing,
 * and then no field is written, so whatever was stored last time is kept.
 */
function agentHealthFields(agent) {
  if (!agent || typeof agent !== 'object') return {};
  const u = agent.updater ?? {};
  return {
    agentVersion: typeof agent.version === 'string' ? agent.version.toLowerCase().slice(0, 64) : null,
    // the readable name ($AgentVersion in agent.ps1), e.g. "1.1.0"
    agentVersionName: typeof agent.name === 'string' ? agent.name.slice(0, 20) : null,
    agentStartedAt: isoOrNull(agent.startedAt),
    updaterInstalled: Boolean(u.installed),
    updaterLastCheck: isoOrNull(u.lastCheck),
    updaterLastUpdate: isoOrNull(u.lastUpdate),
  };
}

/** First report from an invited PC: mark the invite as installed and remember the PC. */
async function claimInvite(req, employeeId, hostname) {
  const inv = req.invite;
  if (!inv || inv.employeeId) return false;
  const host = String(hostname || '').toLowerCase().slice(0, 100);
  const r = await getDb()
    .collection('invites')
    .updateOne({ _id: inv._id, employeeId: null }, { $set: { employeeId, hostname: host, installedAt: new Date() } });
  // the cached invite object is shared, so later requests see this right away
  Object.assign(inv, { employeeId, hostname: host, installedAt: new Date() });
  return r.modifiedCount === 1;
}

router.post('/activity', requireAgent, async (req, res) => {
  const { employeeId, name, hostname, username } = req.body || {};
  if (!employeeId || typeof employeeId !== 'string') return res.status(400).json({ error: 'employeeId required' });
  if (wrongPc(req, hostname)) return res.status(403).json({ error: 'This agent token belongs to another PC' });

  let segments = req.body.segments ?? [];
  if (!Array.isArray(segments)) segments = [segments];

  const now = Date.now();
  const docs = [];
  for (const s of segments.slice(0, 2000)) {
    const start = new Date(s.start);
    const end = new Date(s.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
    if (start.getTime() > now + 5 * 60000) continue; // future = PC clock wrong
    const duration = Math.round((end - start) / 1000);
    if (duration <= 0 || duration > MAX_SEGMENT_SEC) continue;
    docs.push({
      // Same segment, same id. If a send times out after the server already saved it, the agent
      // keeps it queued and sends it again - without this the time would be counted twice.
      _id: `${employeeId.slice(0, 100)}|${start.getTime()}|${end.getTime()}`,
      employeeId: employeeId.slice(0, 100),
      app: normalizeApp(s.app).slice(0, 100),
      title: String(s.title || '').slice(0, 300),
      idle: Boolean(s.idle),
      start,
      end,
      duration,
    });
  }

  const db = getDb();
  if (docs.length) {
    try {
      await db.collection('activities').insertMany(docs, { ordered: false });
    } catch (err) {
      // Re-sent segments collide on _id (code 11000) and are simply skipped; anything else is real.
      const writeErrors = err?.writeErrors ?? [];
      if (!writeErrors.length || writeErrors.some((e) => (e.err?.code ?? e.code) !== 11000)) throw err;
    }
  }
  // the name typed in the invite is used for the employee who installed it
  const firstInviteReport = await claimInvite(req, employeeId, hostname);
  const update = {
    $set: { hostname, username, lastSeen: new Date(), ...agentHealthFields(req.body.agent) },
    $setOnInsert: { name: name || employeeId, createdAt: new Date() },
  };
  if (firstInviteReport) {
    update.$set.name = req.invite.name;
    delete update.$setOnInsert.name;
  }
  const r = await db.collection('employees').updateOne({ _id: employeeId }, update, { upsert: true });
  // tell the agent the current screenshot settings so it can adjust live (no reinstall needed)
  const config = await getAgentConfig();
  res.json({ ok: true, saved: docs.length, config });

  // live update: tell the dashboard new data arrived
  emitChange('activity', { employeeId });
  if (r.upsertedCount || firstInviteReport) {
    emitChange('employees');
    emitChange('invites');
  }
});

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

function jpegFromBase64(b64) {
  if (typeof b64 !== 'string' || !b64) return null;
  const buf = Buffer.from(b64, 'base64');
  // must be a real JPEG (starts with FF D8)
  if (buf.length < 100 || buf.length > MAX_IMAGE_BYTES || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  return buf;
}

router.post('/screenshot', requireAgent, async (req, res) => {
  const { employeeId, takenAt, app, title, width, height } = req.body || {};
  if (!employeeId || typeof employeeId !== 'string') return res.status(400).json({ error: 'employeeId required' });
  if (wrongPc(req, req.body.hostname)) return res.status(403).json({ error: 'This agent token belongs to another PC' });
  const image = jpegFromBase64(req.body.image);
  const thumb = jpegFromBase64(req.body.thumb);
  if (!image || !thumb) return res.status(400).json({ error: 'image/thumb must be JPEG base64' });

  let when = new Date(takenAt);
  if (Number.isNaN(when.getTime()) || when.getTime() > Date.now() + 5 * 60000) when = new Date();

  await getDb().collection('screenshots').insertOne({
    employeeId: employeeId.slice(0, 100),
    takenAt: when,
    app: normalizeApp(app).slice(0, 100),
    title: String(title || '').slice(0, 300),
    width: Number(width) || null,
    height: Number(height) || null,
    size: image.length + thumb.length,
    image,
    thumb,
    createdAt: new Date(),
  });
  res.json({ ok: true });
  emitChange('screenshots', { employeeId });
});

export default router;
