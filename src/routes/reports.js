import { Router } from 'express';
import { getDb } from '../db.js';
import { requireAdmin, forgetAgentToken } from '../auth.js';
import { getClassifier } from '../ml/classifier.js';
import { emitChange } from '../realtime.js';
import { dayRange, isOffDay, localDateTime, rangeOf } from '../time.js';
import {
  addFact,
  agentHealth,
  appTotals,
  dailyTotals,
  emptyTotals,
  finish,
  hourlyTotals,
  isOnline,
  loadFacts,
  summaryRows,
  teamTotals,
  windowTotals,
} from '../reports/facts.js';
import { REPORTS, buildReport, sortRows, toCsv } from '../reports/export.js';
import { toXlsx } from '../reports/xlsx.js';

const router = Router();
router.use(requireAdmin);

const parseIds = (v) =>
  String(v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

async function getEmployees(ids) {
  const filter = ids?.length ? { _id: { $in: ids } } : {};
  return getDb().collection('employees').find(filter).sort({ name: 1 }).toArray();
}

// GET /api/employees
router.get('/employees', async (_req, res) => {
  const list = await getEmployees();
  res.json(list.map((e) => ({ ...e, online: isOnline(e) })));
});

// PATCH /api/employees/:id  { name }
router.patch('/employees/:id', async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 100);
  if (!name) return res.status(400).json({ error: 'Name is required' });
  await getDb().collection('employees').updateOne({ _id: req.params.id }, { $set: { name } });
  res.json({ ok: true });
  emitChange('employees');
});

// DELETE /api/employees/:id  -> remove the employee and ALL their data (activities + screenshots)
router.delete('/employees/:id', async (req, res) => {
  const id = req.params.id;
  const db = getDb();
  const emp = await db.collection('employees').findOne({ _id: id });
  if (!emp) return res.status(404).json({ error: 'Employee not found' });

  // Stop any invite-based agent for this PC first, so it does not re-create the employee on its next report.
  const invites = await db.collection('invites').find({ employeeId: id, revokedAt: null }).toArray();
  for (const inv of invites) forgetAgentToken(inv.agentToken);
  if (invites.length) await db.collection('invites').updateMany({ employeeId: id, revokedAt: null }, { $set: { revokedAt: new Date() } });

  const [activities, screenshots] = await Promise.all([
    db.collection('activities').deleteMany({ employeeId: id }),
    db.collection('screenshots').deleteMany({ employeeId: id }),
  ]);
  await db.collection('employees').deleteOne({ _id: id });

  res.json({ ok: true, activities: activities.deletedCount, screenshots: screenshots.deletedCount, invitesRevoked: invites.length });
  emitChange('employees');
  if (invites.length) emitChange('invites');
});

// GET /api/agents/health  -> which installed agents are reporting and which went silent
router.get('/agents/health', async (_req, res) => {
  const employees = await getEmployees();
  const agents = employees
    .map((e) => {
      const h = agentHealth(e);
      return { employeeId: e._id, name: e.name, hostname: e.hostname, status: h.status, sinceMs: h.sinceMs, lastSeen: h.lastSeen };
    })
    .sort((a, b) => (b.sinceMs ?? Infinity) - (a.sinceMs ?? Infinity));

  const summary = { total: agents.length, online: 0, recent: 0, silent: 0, offline: 0, never: 0 };
  for (const a of agents) summary[a.status] += 1;
  res.json({ summary, alerts: summary.silent + summary.never, agents });
});

// GET /api/reports/summary?from=YYYY-MM-DD&to=YYYY-MM-DD
router.get('/reports/summary', async (req, res) => {
  const range = rangeOf(req.query.from ?? req.query.date, req.query.to ?? req.query.date);
  const [employees, facts] = await Promise.all([getEmployees(), loadFacts(range)]);
  const rows = summaryRows(employees, facts).sort((a, b) => b.score - a.score);
  res.json({ from: range.from, to: range.to, days: range.days.length, team: teamTotals(rows), employees: rows });
});

// GET /api/reports/overview?from&to
router.get('/reports/overview', async (req, res) => {
  const range = rangeOf(req.query.from, req.query.to);
  const [employees, facts] = await Promise.all([getEmployees(), loadFacts(range)]);
  const rows = summaryRows(employees, facts);
  const withData = rows.filter((r) => r.trackedSec > 0);
  const names = new Map(employees.map((e) => [e._id, e.name]));

  // unproductive windows across the team (same window title merged across people)
  const distractions = new Map();
  for (const w of windowTotals(facts)) {
    if (w.label !== 'unproductive') continue;
    const key = `${w.app}|${w.title}`;
    const d = distractions.get(key) || { app: w.app, title: w.title, seconds: 0, people: new Set() };
    d.seconds += w.seconds;
    d.people.add(names.get(w.employeeId) || w.employeeId);
    distractions.set(key, d);
  }

  res.json({
    from: range.from,
    to: range.to,
    days: range.days.length,
    counts: {
      employees: employees.length,
      online: rows.filter((r) => r.online).length,
      active: withData.length,
    },
    team: teamTotals(rows),
    avgScore: withData.length ? Math.round(withData.reduce((s, r) => s + r.score, 0) / withData.length) : 0,
    daily: dailyTotals(facts, range.days),
    hourly: hourlyTotals(facts),
    ranking: withData.sort((a, b) => b.score - a.score),
    topApps: appTotals(facts).slice(0, 8),
    topDistractions: [...distractions.values()]
      .sort((a, b) => b.seconds - a.seconds)
      .slice(0, 8)
      .map((d) => ({ ...d, people: [...d.people] })),
  });
});

// GET /api/reports/daily?from&to[&employeeId]
router.get('/reports/daily', async (req, res) => {
  const range = rangeOf(req.query.from, req.query.to);
  const employeeIds = req.query.employeeId ? [String(req.query.employeeId)] : undefined;
  const facts = await loadFacts({ ...range, employeeIds });
  res.json({ from: range.from, to: range.to, daily: dailyTotals(facts, range.days) });
});

// GET /api/reports/employee/:id?date=YYYY-MM-DD  (one day, full detail)
router.get('/reports/employee/:id', async (req, res) => {
  const id = req.params.id;
  const { date, start, end } = dayRange(req.query.date);
  const db = getDb();
  const employee = await db.collection('employees').findOne({ _id: id });
  if (!employee) return res.status(404).json({ error: 'Employee not found' });

  const [facts, segments, classify] = await Promise.all([
    loadFacts({ start, end, employeeIds: [id] }),
    db.collection('activities').find({ employeeId: id, start: { $gte: start, $lt: end } }).sort({ start: 1 }).toArray(),
    getClassifier(),
  ]);

  const totals = emptyTotals();
  for (const f of facts) addFact(totals, f);

  // merge consecutive segments of the same category into timeline blocks
  const timeline = [];
  for (const s of segments) {
    const label = s.idle ? 'idle' : classify(s.app, s.title).label;
    const last = timeline[timeline.length - 1];
    if (last && last.label === label && s.start - last.end < 60000) {
      last.end = s.end;
      last.seconds += s.duration;
    } else {
      timeline.push({ label, start: s.start, end: s.end, seconds: s.duration, app: s.app, title: s.title });
    }
  }

  const windows = windowTotals(facts)
    .slice(0, 50)
    .map((w) => ({ ...w, ...classify(w.app, w.title) }));

  res.json({
    date,
    employee: { ...employee, online: isOnline(employee) },
    totals: finish(totals),
    firstSeen: segments[0]?.start ?? null,
    lastSeen: segments[segments.length - 1]?.end ?? null,
    apps: appTotals(facts).slice(0, 15),
    windows,
    hourly: hourlyTotals(facts),
    timeline,
  });
});

// GET /api/reports/types -> report definitions for the report builder
router.get('/reports/types', (_req, res) => {
  res.json(Object.entries(REPORTS).map(([kind, d]) => ({ kind, title: d.title, columns: d.columns, defaultSort: d.defaultSort })));
});

// GET /api/reports/export?kind=summary&from&to&employeeIds=a,b&sort=score&dir=desc&format=csv|json
router.get('/reports/export', async (req, res) => {
  const kind = String(req.query.kind || 'summary');
  const def = REPORTS[kind];
  if (!def) return res.status(400).json({ error: `Unknown report type: ${kind}` });

  const range = rangeOf(req.query.from, req.query.to);
  const employeeIds = parseIds(req.query.employeeIds);
  const [employees, rawFacts] = await Promise.all([
    getEmployees(employeeIds),
    kind === 'activities' ? Promise.resolve([]) : loadFacts({ ...range, employeeIds }),
  ]);
  // Reports leave out weekly days off (e.g. Friday) so an off day never drags
  // down averages, scores or attendance. See OFF_DAYS in time.js.
  const facts = rawFacts.filter((f) => !isOffDay(f.date));
  const report = await buildReport(kind, { facts, employees, range, employeeIds, excludeOffDays: true });

  const sortKey = def.columns.some((c) => c.key === req.query.sort) ? req.query.sort : def.defaultSort[0];
  const dir = req.query.dir === 'asc' || req.query.dir === 'desc' ? req.query.dir : def.defaultSort[1];
  report.rows = sortRows(report.rows, sortKey, dir);

  if (req.query.format === 'json') {
    const limit = Math.min(Number(req.query.limit) || 200, 5000);
    return res.json({ ...report, from: range.from, to: range.to, total: report.rows.length, rows: report.rows.slice(0, limit), sort: sortKey, dir });
  }

  const name = range.from === range.to ? range.from : `${range.from}_to_${range.to}`;

  if (req.query.format === 'xlsx') {
    const scope = employeeIds.length ? `${employeeIds.length} selected` : `all (${employees.length})`;
    const meta = {
      rangeLabel: range.from === range.to ? range.from : `${range.from} to ${range.to}`,
      generatedAt: localDateTime(new Date()),
      scope,
      totalRows: report.rows.length,
    };
    const buffer = await toXlsx(report, meta);
    res.attachment(`${kind}-report_${name}.xlsx`);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  }

  res.attachment(`${kind}-report_${name}.csv`);
  res.type('text/csv; charset=utf-8');
  res.send(toCsv(report));
});

export default router;
