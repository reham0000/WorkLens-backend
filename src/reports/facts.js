// Shared aggregation used by every report.
// "Facts" = activity seconds grouped by employee / app / window / day / hour, each with a category.
import { getDb } from '../db.js';
import { getClassifier } from '../ml/classifier.js';
import { tzString } from '../time.js';

export const ONLINE_MS = 3 * 60 * 1000;
export const CATEGORIES = ['productive', 'neutral', 'unproductive', 'idle'];

export function emptyTotals() {
  return { activeSec: 0, idleSec: 0, productiveSec: 0, neutralSec: 0, unproductiveSec: 0 };
}

export function addFact(t, f) {
  if (f.label === 'idle') {
    t.idleSec += f.seconds;
  } else {
    t.activeSec += f.seconds;
    t[`${f.label}Sec`] += f.seconds;
  }
  return t;
}

/** Adds derived fields: tracked time, productive %, score (0-100). */
export function finish(t) {
  const tracked = t.activeSec + t.idleSec;
  return {
    ...t,
    trackedSec: tracked,
    productivePct: t.activeSec ? Math.round((t.productiveSec / t.activeSec) * 100) : 0,
    // Productive time counts fully, neutral counts half, idle and unproductive count zero.
    score: tracked ? Math.round(((t.productiveSec + 0.5 * t.neutralSec) / tracked) * 100) : 0,
  };
}

export function isOnline(employee) {
  return Boolean(employee?.lastSeen && Date.now() - new Date(employee.lastSeen).getTime() < ONLINE_MS);
}

/**
 * Agent health: how long since this PC last reported.
 *  - online   (< 3 min)      the agent is sending data right now
 *  - recent   (< 20 min)     person just stepped away / screen locked; agent is fine
 *  - silent   (< 8 h)        was active today but stopped reporting -> likely the agent crashed/was closed (ALERT)
 *  - offline  (> 8 h)        PC off / outside working hours (not an alert)
 *  - never    (no data yet)  installed but never sent anything (ALERT)
 */
export const HEALTH = { recentMs: 20 * 60 * 1000, silentMs: 8 * 60 * 60 * 1000 };

export function agentHealth(employee) {
  const last = employee?.lastSeen ? new Date(employee.lastSeen).getTime() : 0;
  if (!last) return { status: 'never', sinceMs: null, lastSeen: null };
  const sinceMs = Date.now() - last;
  let status;
  if (sinceMs < ONLINE_MS) status = 'online';
  else if (sinceMs < HEALTH.recentMs) status = 'recent';
  else if (sinceMs < HEALTH.silentMs) status = 'silent';
  else status = 'offline';
  return { status, sinceMs, lastSeen: employee.lastSeen };
}

/** Statuses that mean the admin should check the PC. */
export const HEALTH_ALERT = new Set(['silent', 'never']);

/**
 * Load grouped activity facts for a time range.
 * @returns {Promise<Array<{employeeId,app,title,label,date,hour,seconds,first,last}>>}
 */
export async function loadFacts({ start, end, employeeIds }) {
  const match = { start: { $gte: start, $lt: end } };
  if (employeeIds?.length) match.employeeId = { $in: employeeIds };
  const timezone = tzString();

  const [rows, classify] = await Promise.all([
    getDb()
      .collection('activities')
      .aggregate(
        [
          { $match: match },
          {
            $group: {
              _id: {
                e: '$employeeId',
                a: '$app',
                t: '$title',
                i: '$idle',
                d: { $dateToString: { format: '%Y-%m-%d', date: '$start', timezone } },
                h: { $hour: { date: '$start', timezone } },
              },
              seconds: { $sum: '$duration' },
              first: { $min: '$start' },
              last: { $max: '$end' },
            },
          },
        ],
        { allowDiskUse: true }
      )
      .toArray(),
    getClassifier(),
  ]);

  // classify each unique window only once
  const cache = new Map();
  const labelOf = (app, title) => {
    const key = `${app}|${title}`;
    if (!cache.has(key)) cache.set(key, classify(app, title).label);
    return cache.get(key);
  };

  return rows.map((r) => ({
    employeeId: r._id.e,
    app: r._id.a,
    title: r._id.t,
    label: r._id.i ? 'idle' : labelOf(r._id.a, r._id.t),
    date: r._id.d,
    hour: r._id.h,
    seconds: r.seconds,
    first: r.first,
    last: r.last,
  }));
}

/** Per-employee totals for a set of facts. */
export function totalsByEmployee(facts) {
  const map = new Map();
  for (const f of facts) {
    let e = map.get(f.employeeId);
    if (!e) {
      e = { totals: emptyTotals(), first: f.first, last: f.last, days: new Set() };
      map.set(f.employeeId, e);
    }
    addFact(e.totals, f);
    e.days.add(f.date);
    if (f.first < e.first) e.first = f.first;
    if (f.last > e.last) e.last = f.last;
  }
  return map;
}

/** One summary row per employee (employees with no activity get zeros). */
export function summaryRows(employees, facts) {
  const byEmp = totalsByEmployee(facts);
  return employees.map((e) => {
    const s = byEmp.get(e._id);
    return {
      employeeId: e._id,
      name: e.name,
      hostname: e.hostname,
      username: e.username,
      online: isOnline(e),
      lastSeenEver: e.lastSeen ?? null,
      daysActive: s ? s.days.size : 0,
      ...finish(s ? s.totals : emptyTotals()),
      firstSeen: s?.first ?? null,
      lastSeen: s?.last ?? null,
    };
  });
}

export function teamTotals(rows) {
  const t = emptyTotals();
  for (const r of rows) for (const k of Object.keys(t)) t[k] += r[k];
  return finish(t);
}

/** Totals per day (all employees in the facts, or a single one if pre-filtered). */
export function dailyTotals(facts, days) {
  const map = new Map(days.map((d) => [d, { totals: emptyTotals(), people: new Set() }]));
  for (const f of facts) {
    const d = map.get(f.date);
    if (!d) continue;
    addFact(d.totals, f);
    d.people.add(f.employeeId);
  }
  return days.map((date) => ({ date, people: map.get(date).people.size, ...finish(map.get(date).totals) }));
}

export function hourlyTotals(facts) {
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, ...emptyTotals() }));
  for (const f of facts) addFact(hours[f.hour], f);
  return hours;
}

export function appTotals(facts) {
  const map = new Map();
  for (const f of facts) {
    if (f.label === 'idle') continue;
    let a = map.get(f.app);
    if (!a) {
      a = { app: f.app, seconds: 0, ...emptyTotals(), people: new Set() };
      map.set(f.app, a);
    }
    a.seconds += f.seconds;
    addFact(a, f);
    a.people.add(f.employeeId);
  }
  return [...map.values()]
    .map((a) => ({ ...a, people: a.people.size }))
    .sort((x, y) => y.seconds - x.seconds);
}

export function windowTotals(facts) {
  const map = new Map();
  for (const f of facts) {
    if (f.label === 'idle') continue;
    const key = `${f.employeeId}|${f.app}|${f.title}`;
    let w = map.get(key);
    if (!w) {
      w = { employeeId: f.employeeId, app: f.app, title: f.title, label: f.label, seconds: 0 };
      map.set(key, w);
    }
    w.seconds += f.seconds;
  }
  return [...map.values()].sort((a, b) => b.seconds - a.seconds);
}
