// Local-time helpers. The office time zone is configured with TZ_OFFSET_MINUTES
// (Bangladesh = UTC+6 = 360). Bangladesh has no DST, so a fixed offset is safe.

export const offsetMin = () => Number(process.env.TZ_OFFSET_MINUTES ?? 360);

const DAY_MS = 24 * 3600 * 1000;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

/** "+06:00" style string for MongoDB date operators */
export function tzString() {
  const m = offsetMin();
  const abs = Math.abs(m);
  return `${m >= 0 ? '+' : '-'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** Date -> local 'YYYY-MM-DD' */
export function localDate(d) {
  return new Date(d.getTime() + offsetMin() * 60000).toISOString().slice(0, 10);
}

/** Date -> local 'YYYY-MM-DD HH:mm:ss' */
export function localDateTime(d) {
  if (!d) return '';
  return new Date(d.getTime() + offsetMin() * 60000).toISOString().slice(0, 19).replace('T', ' ');
}

export function todayLocal() {
  return localDate(new Date());
}

/** 'YYYY-MM-DD' (local) -> [start, end) in UTC */
export function dayRange(dateStr) {
  const date = isDate(dateStr) ? dateStr : todayLocal();
  const start = new Date(Date.parse(`${date}T00:00:00Z`) - offsetMin() * 60000);
  return { date, start, end: new Date(start.getTime() + DAY_MS) };
}

/** Inclusive local date range, capped at maxDays. */
export function rangeOf(fromStr, toStr, maxDays = 92) {
  const to = isDate(toStr) ? toStr : todayLocal();
  const from = isDate(fromStr) ? fromStr : to;
  let a = dayRange(from).start.getTime();
  let b = dayRange(to).start.getTime();
  if (a > b) [a, b] = [b, a];
  if ((b - a) / DAY_MS + 1 > maxDays) a = b - (maxDays - 1) * DAY_MS;

  const days = [];
  for (let t = a; t <= b; t += DAY_MS) days.push(localDate(new Date(t)));
  return { from: days[0], to: days[days.length - 1], start: new Date(a), end: new Date(b + DAY_MS), days };
}

export function localHour(d) {
  return new Date(d.getTime() + offsetMin() * 60000).getUTCHours();
}

// ---- weekly days off (excluded from reports) ----
// OFF_DAYS is a comma list of weekday numbers, Sun=0 .. Sat=6. Default: Friday (5).
export function offDays() {
  const raw = process.env.OFF_DAYS;
  if (raw == null || raw === '') return new Set([5]);
  const set = new Set(
    String(raw)
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
  );
  return set;
}

/** Weekday (Sun=0..Sat=6) for a local 'YYYY-MM-DD' string. */
export function weekdayOf(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

/** Is this local 'YYYY-MM-DD' a configured day off? */
export function isOffDay(dateStr) {
  return offDays().has(weekdayOf(dateStr));
}
