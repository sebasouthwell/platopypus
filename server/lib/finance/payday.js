// Payday rules and the pay period. A rule is chosen at setup:
//   { type: 'last-working' }                      the last working day of the month (UK bank holidays skipped)
//   { type: 'fixed', day: 25, shift: 'before' }   a date; on a weekend or holiday move 'before', 'after' or 'none'
//   { type: 'last-weekday', weekday: 5 }          the last Friday (0 Sunday … 6 Saturday) of the month
// Bank holidays come from the public gov.uk list (no personal data), cached in the Finance folder; without it,
// weekends only.
import fs from 'node:fs';

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y, m, d) => new Date(Date.UTC(y, m, d));
let holidays = new Set(); let holidaysFile = null; let fetched = 0;

export function loadHolidays(file) { holidaysFile = file; try { holidays = new Set(JSON.parse(fs.readFileSync(file, 'utf8')).dates || []); } catch { holidays = new Set(); } return holidays.size; }
// Refresh from gov.uk at most once a week; failures keep the cached list.
export async function refreshHolidays(region = 'england-and-wales') {
    if (!holidaysFile || Date.now() - fetched < 7 * 864e5) return holidays.size; fetched = Date.now();
    try {
        const r = await fetch('https://www.gov.uk/bank-holidays.json', { signal: AbortSignal.timeout(10_000) }); if (!r.ok) return holidays.size;
        const j = await r.json(); const dates = (j?.[region]?.events || []).map(e => e.date).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
        if (dates.length) { fs.writeFileSync(holidaysFile, JSON.stringify({ region, dates, at: Date.now() })); holidays = new Set(dates); }
    } catch { /* offline: weekends only */ }
    return holidays.size;
}
export const isWorkingDay = d => { const w = d.getUTCDay(); return w !== 0 && w !== 6 && !holidays.has(ymd(d)); };

// The payday in a given month (m 0-11), as YYYY-MM-DD.
export function paydayIn(rule, y, m) {
    const r = rule || { type: 'last-working' };
    if (r.type === 'fixed') {
        const last = utc(y, m + 1, 0).getUTCDate(); let d = utc(y, m, Math.min(Math.max(1, Number(r.day) || 1), last));
        if (r.shift !== 'none') { const step = r.shift === 'after' ? 1 : -1; let n = 0; while (!isWorkingDay(d) && n++ < 10) d = utc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + step); }
        return ymd(d);
    }
    if (r.type === 'last-weekday') { const wd = Number(r.weekday ?? 5); let d = utc(y, m + 1, 0); while (d.getUTCDay() !== wd) d = utc(y, m, d.getUTCDate() - 1); return ymd(d); }
    let d = utc(y, m + 1, 0); let n = 0; while (!isWorkingDay(d) && n++ < 10) d = utc(y, m, d.getUTCDate() - 1);
    return ymd(d);
}
// The pay period containing `today`: from the latest payday on or before it, up to the day before the next one.
export function period(rule, today = ymd(new Date())) {
    const [y, m] = today.split('-').map(Number); const mm = m - 1;
    const here = paydayIn(rule, y, mm);
    let start, next;
    if (today >= here) { start = here; const n = utc(y, mm + 1, 1); next = paydayIn(rule, n.getUTCFullYear(), n.getUTCMonth()); }
    else { const p = utc(y, mm - 1, 1); start = paydayIn(rule, p.getUTCFullYear(), p.getUTCMonth()); next = here; }
    const end = ymd(new Date(Date.parse(next + 'T00:00:00Z') - 864e5));
    const days = Math.round((Date.parse(next) - Date.parse(start)) / 864e5);
    const daysLeft = Math.max(0, Math.round((Date.parse(next) - Date.parse(today)) / 864e5));
    return { start, end, next, days, daysLeft, today };
}
export const RULE_TITLES = { 'last-working': 'Last working day of the month', fixed: 'A set date', 'last-weekday': 'The last given weekday of the month' };
