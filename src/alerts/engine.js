// Alert rule engine.
// Every minute it looks at today's activity and the agents' health and raises an alert when:
//   agent-offline  a PC that was active today stopped sending data (agent closed/crashed)
//   idle-afk       someone is still "online" but has not done anything for N minutes
//   distraction    someone spent more than X hours on distracting (unproductive) apps today
//
// Alerts are de-duplicated per employee + type + day, so an ongoing problem makes ONE alert,
// not a new one every minute. New alerts are pushed to the dashboard over Socket.IO ('alerts').
import { getDb } from '../db.js';
import { emitChange } from '../realtime.js';
import { dayRange, todayLocal } from '../time.js';
import { agentHealth, loadFacts } from '../reports/facts.js';

const EVAL_INTERVAL_MS = 60 * 1000; // re-check the rules once a minute

const SETTINGS_ID = 'alerts';

export const DEFAULT_SETTINGS = {
  idleAfk: true,
  idleMinutes: Number(process.env.ALERT_IDLE_MINUTES) || 15,
  distraction: true,
  distractionHours: Number(process.env.ALERT_DISTRACTION_HOURS) || 2,
  agentOffline: true,
};

const MIN = 60 * 1000;
let cache = null; // cached settings doc

/** Merge stored overrides onto the defaults and keep numbers sane. */
function clean(doc = {}) {
  const s = { ...DEFAULT_SETTINGS, ...doc };
  return {
    idleAfk: Boolean(s.idleAfk),
    idleMinutes: Math.min(480, Math.max(1, Math.round(Number(s.idleMinutes) || DEFAULT_SETTINGS.idleMinutes))),
    distraction: Boolean(s.distraction),
    distractionHours: Math.min(24, Math.max(0.25, Number(s.distractionHours) || DEFAULT_SETTINGS.distractionHours)),
    agentOffline: Boolean(s.agentOffline),
  };
}

export async function getAlertSettings() {
  if (cache) return cache;
  const doc = await getDb().collection('settings').findOne({ _id: SETTINGS_ID });
  cache = clean(doc || {});
  return cache;
}

export async function setAlertSettings(patch) {
  const next = clean({ ...(await getAlertSettings()), ...patch });
  await getDb().collection('settings').updateOne({ _id: SETTINGS_ID }, { $set: next }, { upsert: true });
  cache = next;
  return next;
}

function minsAgo(date) {
  return Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / MIN));
}

function hm(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

/** Create or refresh one alert. Returns true only the first time it is raised (so we notify once). */
async function raise(db, { type, employee, severity, message, value, date }) {
  const dedupeKey = `${type}:${employee._id}:${date}`;
  try {
    const r = await db.collection('alerts').updateOne(
      { dedupeKey },
      {
        $set: { name: employee.name || employee._id, hostname: employee.hostname || null, severity, message, value, updatedAt: new Date() },
        $setOnInsert: { type, employeeId: employee._id, date, dedupeKey, acknowledged: false, acknowledgedAt: null, createdAt: new Date() },
      },
      { upsert: true }
    );
    return r.upsertedCount === 1;
  } catch (err) {
    if (err.code === 11000) return false; // raced with another evaluation -> already exists
    throw err;
  }
}

let running = false;

/** Evaluate every rule once. Safe to call anytime; it never overlaps with itself. */
export async function evaluateNow() {
  if (running) return;
  running = true;
  try {
    const db = getDb();
    const settings = await getAlertSettings();
    const date = todayLocal();
    const { start, end } = dayRange(date);

    const [employees, facts] = await Promise.all([db.collection('employees').find({}).toArray(), loadFacts({ start, end })]);

    // per-employee totals for today
    const stats = new Map(); // id -> { unproductiveSec, lastActiveEnd }
    for (const f of facts) {
      let s = stats.get(f.employeeId);
      if (!s) stats.set(f.employeeId, (s = { unproductiveSec: 0, lastActiveEnd: null }));
      if (f.label === 'unproductive') s.unproductiveSec += f.seconds;
      if (f.label !== 'idle') {
        const last = new Date(f.last).getTime();
        if (!s.lastActiveEnd || last > s.lastActiveEnd) s.lastActiveEnd = last;
      }
    }

    let newCount = 0;
    const distractThreshold = settings.distractionHours * 3600;

    for (const emp of employees) {
      const s = stats.get(emp._id) || { unproductiveSec: 0, lastActiveEnd: null };
      const health = agentHealth(emp);

      // 1) agent went silent (was active today, stopped reporting)
      if (settings.agentOffline && health.status === 'silent') {
        const mins = minsAgo(emp.lastSeen);
        if (await raise(db, { type: 'agent-offline', employee: emp, severity: 'critical', value: mins, date, message: `${emp.name || emp._id}'s agent stopped reporting ${mins} min ago.` }))
          newCount++;
      }

      // 2) AFK: still online/recently seen, but no real activity for a while
      if (settings.idleAfk && (health.status === 'online' || health.status === 'recent') && s.lastActiveEnd) {
        const idleMin = Math.round((Date.now() - s.lastActiveEnd) / MIN);
        if (idleMin >= settings.idleMinutes) {
          const severity = idleMin >= settings.idleMinutes * 2 ? 'critical' : 'warning';
          if (await raise(db, { type: 'idle-afk', employee: emp, severity, value: idleMin, date, message: `${emp.name || emp._id} has been idle for ${idleMin} min (no activity).` }))
            newCount++;
        }
      }

      // 3) too much time on distracting apps today
      if (settings.distraction && s.unproductiveSec >= distractThreshold) {
        const severity = s.unproductiveSec >= distractThreshold * 2 ? 'critical' : 'warning';
        if (await raise(db, { type: 'distraction', employee: emp, severity, value: s.unproductiveSec, date, message: `${emp.name || emp._id} spent ${hm(s.unproductiveSec)} on distracting apps today.` }))
          newCount++;
      }
    }

    if (newCount) emitChange('alerts', { created: newCount });
    return newCount;
  } finally {
    running = false;
  }
}

/** Start the background loop. Returns a stop() function. */
export function startAlertsEngine() {
  const tick = () => evaluateNow().catch((e) => console.error('alerts engine:', e.message));
  const timer = setInterval(tick, EVAL_INTERVAL_MS);
  setTimeout(tick, 8000); // first run shortly after boot
  return () => clearInterval(timer);
}
