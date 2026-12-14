// Login protection: the secrets the server refuses to start without, a limit on
// how often a password may be guessed, and a record of every sign-in attempt.
import { getDb } from './db.js';

/* ============================ 1. Secrets ============================ */

const MIN_SECRET = 32;
const MIN_PASSWORD = 12;

/**
 * Checked once, before the server listens.
 *
 * AUTH_SECRET used to fall back to a fixed 'dev-secret' when the variable was
 * missing. That is worse than no login at all: anyone who knows the fallback can
 * sign their own admin token and walk straight in, and nothing in the logs looks
 * wrong. So a missing secret now stops the server instead of being papered over.
 *
 * Only the things that make the server UNSAFE are fatal. Things that merely make
 * it weaker are printed as warnings, so a running office is never locked out by
 * an upgrade.
 */
export function assertSecrets() {
  const fatal = [];
  const warn = [];

  const secret = process.env.AUTH_SECRET || '';
  if (!secret) {
    fatal.push([
      'AUTH_SECRET is not set.',
      'It signs the dashboard login token. Without it the server cannot tell a real',
      'admin from someone who typed a token by hand. Put a long random value in .env:',
      '',
      '  AUTH_SECRET=<paste the output of the command below>',
      '',
      '  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"',
    ].join('\n'));
  } else if (secret.length < MIN_SECRET) {
    fatal.push(`AUTH_SECRET is only ${secret.length} characters long. Use at least ${MIN_SECRET} random characters.`);
  }

  if (!process.env.ADMIN_PASSWORD) {
    fatal.push('ADMIN_PASSWORD is not set, so nobody can sign in to the dashboard. Add it to .env.');
  } else if (process.env.ADMIN_PASSWORD.length < MIN_PASSWORD) {
    warn.push(`ADMIN_PASSWORD is ${process.env.ADMIN_PASSWORD.length} characters. ${MIN_PASSWORD}+ is much harder to guess.`);
  }

  if (!process.env.AGENT_TOKEN) {
    warn.push('AGENT_TOKEN is not set. Agents installed from an invite link still work; hand-installed ones will not.');
  }

  for (const w of warn) console.warn(`\x1b[33m!  ${w}\x1b[0m`);

  if (fatal.length) {
    console.error('\n\x1b[31m================  SERVER NOT STARTED  ================\x1b[0m');
    for (const f of fatal) console.error(`\x1b[31m${f}\x1b[0m\n`);
    console.error('\x1b[31mFix .env and start again. Nothing was changed.\x1b[0m\n');
    process.exit(1);
  }
}

/* ======================= 2. Login rate limit ======================= */

const WINDOW_MS = 15 * 60_000; // how far back a wrong password counts
const MAX_FAILS = 5; // wrong passwords allowed inside that window
const LOCK_MS = 15 * 60_000; // how long the wait is once the limit is hit
const MAX_TRACKED = 10_000; // a cap, so a flood of addresses cannot eat memory

/** ip -> { fails: number[] (timestamps), lockedUntil: number } */
const gate = new Map();

function prune(now) {
  for (const [ip, g] of gate) {
    const fresh = g.fails.some((t) => now - t < WINDOW_MS);
    if (!fresh && g.lockedUntil < now) gate.delete(ip);
  }
}

function entry(ip, now) {
  let g = gate.get(ip);
  if (!g) {
    if (gate.size >= MAX_TRACKED) prune(now);
    g = { fails: [], lockedUntil: 0 };
    gate.set(ip, g);
  }
  g.fails = g.fails.filter((t) => now - t < WINDOW_MS); // sliding window
  return g;
}

/** Before checking the password: may this address try at all? */
export function loginAllowed(ip) {
  const now = Date.now();
  const g = entry(ip, now);
  if (g.lockedUntil > now) return { allowed: false, retryAfterSec: Math.ceil((g.lockedUntil - now) / 1000) };
  return { allowed: true, left: MAX_FAILS - g.fails.length };
}

/** A wrong password. Returns how many tries are left, and whether the wait just began. */
export function loginFailed(ip) {
  const now = Date.now();
  const g = entry(ip, now);
  g.fails.push(now);
  if (g.fails.length >= MAX_FAILS) {
    g.lockedUntil = now + LOCK_MS;
    g.fails = [];
    return { locked: true, left: 0, lockMinutes: LOCK_MS / 60_000 };
  }
  return { locked: false, left: MAX_FAILS - g.fails.length, lockMinutes: LOCK_MS / 60_000 };
}

/** The right password: forget this address's history. */
export function loginOk(ip) {
  gate.delete(ip);
}

/** Only for tests and for showing the current state. */
export function gateSize() {
  return gate.size;
}

/* ========================= 3. The record ========================= */

/** Strips ::ffff: from IPv4-in-IPv6, so the log reads like the network does. */
export function clientIp(req) {
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/**
 * Writes one line to the terminal and one row to the authLog collection. Logging
 * must never be the reason a login fails, so a database error is swallowed after
 * being printed - the terminal line has already been written by then.
 */
export async function logAuth(event, { ip, detail = '', agent = '' } = {}) {
  const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const colour = event === 'login-ok' ? '\x1b[32m' : event === 'login-blocked' ? '\x1b[31m' : '\x1b[33m';
  console.log(`${colour}[auth] ${stamp}  ${event.padEnd(13)} ip=${ip}${detail ? `  ${detail}` : ''}\x1b[0m`);
  try {
    await getDb()
      .collection('authLog')
      .insertOne({ event, ip, detail, agent: String(agent).slice(0, 200), at: new Date() });
  } catch (err) {
    console.error('[auth] could not store the attempt:', err.message);
  }
}

/**
 * Raises a dashboard alert when an address is locked out, so a run of wrong
 * passwords shows up where the alerts already are instead of only in a terminal
 * nobody is watching. Deduped per address per day.
 */
export async function alertLockout(ip, fails) {
  const date = new Date().toISOString().slice(0, 10);
  try {
    await getDb()
      .collection('alerts')
      .updateOne(
        { dedupeKey: `login-blocked:${ip}:${date}` },
        {
          $set: {
            name: 'Dashboard login',
            hostname: ip,
            severity: 'critical',
            message: `${fails} wrong dashboard passwords from ${ip}. That address is blocked for 15 minutes.`,
            value: fails,
            updatedAt: new Date(),
          },
          $setOnInsert: {
            type: 'login-blocked',
            employeeId: null,
            date,
            dedupeKey: `login-blocked:${ip}:${date}`,
            acknowledged: false,
            acknowledgedAt: null,
            createdAt: new Date(),
          },
        },
        { upsert: true }
      );
  } catch (err) {
    if (err.code !== 11000) console.error('[auth] could not raise the alert:', err.message);
  }
}
