import crypto from 'node:crypto';
import { getDb } from './db.js';

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// No fallback secret on purpose. A fixed 'dev-secret' would let anyone sign their
// own admin token, so the server checks AUTH_SECRET at startup (assertSecrets in
// security.js) and refuses to run without it rather than quietly using a default.
function sign(payload) {
  return crypto.createHmac('sha256', process.env.AUTH_SECRET).update(payload).digest('base64url');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function checkPassword(password) {
  return Boolean(process.env.ADMIN_PASSWORD) && safeEqual(password ?? '', process.env.ADMIN_PASSWORD);
}

export function createToken() {
  const payload = Buffer.from(JSON.stringify({ role: 'admin', exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function verifyToken(token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig || !safeEqual(sig, sign(payload))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now();
  } catch {
    return false;
  }
}

/** Dashboard (admin) routes */
export function requireAdmin(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!verifyToken(token)) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

/** For the Socket.IO handshake: is this a valid admin token? */
export function verifyAdminToken(token) {
  return verifyToken(token);
}

/* Per-PC agent tokens come from invites. Cache lookups for a minute so every request is not a DB query. */
const inviteCache = new Map(); // token -> { invite, at }
const CACHE_MS = 60_000;

export function forgetAgentToken(token) {
  inviteCache.delete(token);
}

async function findInviteByToken(token) {
  const hit = inviteCache.get(token);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.invite;
  const invite = await getDb()
    .collection('invites')
    .findOne({ agentToken: token, revokedAt: null, scriptServedAt: { $ne: null } }, { projection: { name: 1, employeeId: 1, hostname: 1, installedAt: 1 } });
  if (invite) inviteCache.set(token, { invite, at: Date.now() });
  else inviteCache.delete(token);
  return invite;
}

/**
 * Agent (employee PC) routes. Accepts either the shared AGENT_TOKEN from .env (manual install)
 * or a per-PC token from an invite link (req.invite is set then).
 */
export async function requireAgent(req, res, next) {
  const token = String(req.headers['x-agent-token'] ?? '');
  if (process.env.AGENT_TOKEN && safeEqual(token, process.env.AGENT_TOKEN)) return next();
  if (/^[0-9a-f]{48}$/.test(token)) {
    const invite = await findInviteByToken(token);
    if (invite) {
      req.invite = invite;
      return next();
    }
  }
  return res.status(401).json({ error: 'Invalid agent token' });
}
