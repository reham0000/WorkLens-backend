// Downloadable reports. Every report is { columns, rows } and can be sent as JSON (preview) or CSV.
import { getDb } from '../db.js';
import { getClassifier } from '../ml/classifier.js';
import { isOffDay, localDate, localDateTime } from '../time.js';
import { appTotals, emptyTotals, addFact, finish, summaryRows, windowTotals } from './facts.js';

const H = (key, label) => ({ key, label, type: 'hours' });

export const REPORTS = {
  summary: {
    title: 'Employee summary',
    columns: [
      { key: 'name', label: 'Employee', type: 'text' },
      { key: 'hostname', label: 'Computer', type: 'text' },
      { key: 'daysActive', label: 'Days active', type: 'num' },
      H('activeSec', 'Active (h)'),
      H('idleSec', 'Idle (h)'),
      H('productiveSec', 'Productive (h)'),
      H('neutralSec', 'Neutral (h)'),
      H('unproductiveSec', 'Unproductive (h)'),
      { key: 'productivePct', label: 'Productive %', type: 'pct' },
      { key: 'score', label: 'Score', type: 'num' },
      { key: 'firstSeen', label: 'First seen', type: 'datetime' },
      { key: 'lastSeen', label: 'Last seen', type: 'datetime' },
    ],
    defaultSort: ['score', 'desc'],
  },
  daily: {
    title: 'Daily breakdown',
    columns: [
      { key: 'date', label: 'Date', type: 'text' },
      { key: 'name', label: 'Employee', type: 'text' },
      H('activeSec', 'Active (h)'),
      H('idleSec', 'Idle (h)'),
      H('productiveSec', 'Productive (h)'),
      H('neutralSec', 'Neutral (h)'),
      H('unproductiveSec', 'Unproductive (h)'),
      { key: 'productivePct', label: 'Productive %', type: 'pct' },
      { key: 'score', label: 'Score', type: 'num' },
      { key: 'firstSeen', label: 'First seen', type: 'datetime' },
      { key: 'lastSeen', label: 'Last seen', type: 'datetime' },
    ],
    defaultSort: ['date', 'asc'],
  },
  apps: {
    title: 'App usage',
    columns: [
      { key: 'name', label: 'Employee', type: 'text' },
      { key: 'app', label: 'App', type: 'text' },
      H('seconds', 'Total (h)'),
      H('productiveSec', 'Productive (h)'),
      H('neutralSec', 'Neutral (h)'),
      H('unproductiveSec', 'Unproductive (h)'),
      { key: 'share', label: 'Share of active time %', type: 'pct' },
    ],
    defaultSort: ['seconds', 'desc'],
  },
  windows: {
    title: 'Websites & windows',
    columns: [
      { key: 'name', label: 'Employee', type: 'text' },
      { key: 'app', label: 'App', type: 'text' },
      { key: 'title', label: 'Window title', type: 'text' },
      { key: 'label', label: 'Category', type: 'text' },
      H('seconds', 'Time (h)'),
    ],
    defaultSort: ['seconds', 'desc'],
  },
  activities: {
    title: 'Raw activity log',
    columns: [
      { key: 'name', label: 'Employee', type: 'text' },
      { key: 'start', label: 'Start', type: 'datetime' },
      { key: 'end', label: 'End', type: 'datetime' },
      { key: 'minutes', label: 'Duration (min)', type: 'num' },
      { key: 'app', label: 'App', type: 'text' },
      { key: 'title', label: 'Window title', type: 'text' },
      { key: 'label', label: 'Category', type: 'text' },
    ],
    defaultSort: ['start', 'asc'],
  },
};

const MAX_RAW_ROWS = 50000;

export async function buildReport(kind, { facts, employees, range, employeeIds, excludeOffDays = false }) {
  const def = REPORTS[kind];
  if (!def) throw Object.assign(new Error(`Unknown report: ${kind}`), { status: 400 });
  const names = new Map(employees.map((e) => [e._id, e.name]));
  const nameOf = (id) => names.get(id) || id;
  let rows;

  if (kind === 'summary') {
    rows = summaryRows(employees, facts);
  } else if (kind === 'daily') {
    const map = new Map();
    for (const f of facts) {
      const key = `${f.date}|${f.employeeId}`;
      let r = map.get(key);
      if (!r) {
        r = { date: f.date, employeeId: f.employeeId, totals: emptyTotals(), firstSeen: f.first, lastSeen: f.last };
        map.set(key, r);
      }
      addFact(r.totals, f);
      if (f.first < r.firstSeen) r.firstSeen = f.first;
      if (f.last > r.lastSeen) r.lastSeen = f.last;
    }
    rows = [...map.values()].map((r) => ({
      date: r.date,
      employeeId: r.employeeId,
      name: nameOf(r.employeeId),
      ...finish(r.totals),
      firstSeen: r.firstSeen,
      lastSeen: r.lastSeen,
    }));
  } else if (kind === 'apps') {
    rows = [];
    const byEmp = new Map();
    for (const f of facts) {
      if (!byEmp.has(f.employeeId)) byEmp.set(f.employeeId, []);
      byEmp.get(f.employeeId).push(f);
    }
    for (const [id, list] of byEmp) {
      const active = list.reduce((s, f) => s + (f.label === 'idle' ? 0 : f.seconds), 0);
      for (const a of appTotals(list)) {
        rows.push({
          employeeId: id,
          name: nameOf(id),
          app: a.app,
          seconds: a.seconds,
          productiveSec: a.productiveSec,
          neutralSec: a.neutralSec,
          unproductiveSec: a.unproductiveSec,
          share: active ? Math.round((a.seconds / active) * 100) : 0,
        });
      }
    }
  } else if (kind === 'windows') {
    rows = windowTotals(facts).map((w) => ({ ...w, name: nameOf(w.employeeId) }));
  } else if (kind === 'activities') {
    const match = { start: { $gte: range.start, $lt: range.end } };
    if (employeeIds?.length) match.employeeId = { $in: employeeIds };
    const [docs, classify] = await Promise.all([
      getDb().collection('activities').find(match).sort({ start: 1 }).limit(MAX_RAW_ROWS).toArray(),
      getClassifier(),
    ]);
    rows = docs
      .filter((d) => !excludeOffDays || !isOffDay(localDate(d.start)))
      .map((d) => ({
      employeeId: d.employeeId,
      name: nameOf(d.employeeId),
      start: d.start,
      end: d.end,
      minutes: Math.round((d.duration / 60) * 10) / 10,
      app: d.app,
      title: d.title,
      label: d.idle ? 'idle' : classify(d.app, d.title).label,
    }));
  }

  return { kind, title: def.title, columns: def.columns, rows };
}

export function sortRows(rows, key, dir) {
  const m = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    if (x instanceof Date || y instanceof Date) return (new Date(x) - new Date(y)) * m;
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * m;
    return String(x).localeCompare(String(y)) * m;
  });
}

function cell(value, type) {
  if (value == null) return '';
  if (type === 'hours') return (value / 3600).toFixed(2);
  if (type === 'datetime') return localDateTime(new Date(value));
  return String(value);
}

function csvEscape(s) {
  let v = String(s);
  // Stop spreadsheet formula injection from window titles like "=HYPERLINK(...)"
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv({ columns, rows }) {
  const lines = [columns.map((c) => csvEscape(c.label)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvEscape(cell(r[c.key], c.type))).join(','));
  // BOM so Excel opens UTF-8 (Bangla titles) correctly
  return `﻿${lines.join('\r\n')}\r\n`;
}
