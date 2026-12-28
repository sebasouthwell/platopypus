// Patterns found in the ledger (read-only, computed on request; cheap: a few indexed queries).
//   nights    evenings out: a day with nights-out spending, plus late food and taxis that night (after 20:00, or
//             before 05:00, which belongs to the night before), grouped per night, with a running "tonight"
//   trips     runs of spending abroad (a foreign-currency account, or a card line abroad), with a per-day figure
//   repeats   subscriptions and other repeat payments, their monthly cost, and new ones
//   when      spending by weekday and time of day (lines with a time only)
import * as S from './store.js';

const DAY = 864e5;
const d2t = d => Date.parse(d + 'T00:00:00Z');
const t2d = t => new Date(t).toISOString().slice(0, 10);
const hourOf = t => (t ? Number(t.slice(0, 2)) : null);
const nowLondon = () => { const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(new Date()); const g = k => f.find(x => x.type === k)?.value; return { date: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')) % 24 }; };

// The night a line belongs to (a line after midnight and before 05:00 is part of the night before).
const nightOf = (date, time) => { const h = hourOf(time); return h !== null && h < 5 ? t2d(d2t(date) - DAY) : date; };
const LATE_CATS = new Set(['eating-out', 'transport', 'entertainment', null]);
let lastIds = new Map();
// The lines of one night (after nights() has run).
export const idsOfNight = date => lastIds.get(date) || [];
export function nights({ months = 6, today = nowLondon() } = {}) {
    const from = t2d(d2t(today.date) - months * 31 * DAY);
    const rows = S.all(`SELECT id, booked, time, amount_home, category, merchant FROM tx WHERE kind = 'spend' AND amount < 0 AND booked >= ? ORDER BY booked, time`, from);
    // Night dates: any nights-out line.
    const nightsSet = new Set(rows.filter(r => r.category === 'nights-out').map(r => nightOf(r.booked, r.time)));
    const byNight = new Map();
    for (const r of rows) {
        const n = nightOf(r.booked, r.time); if (!nightsSet.has(n)) continue;
        const h = hourOf(r.time);
        const late = h !== null && (h >= 20 || h < 5);
        if (r.category !== 'nights-out' && !(late && LATE_CATS.has(r.category))) continue;
        if (!byNight.has(n)) byNight.set(n, { date: n, total: 0, count: 0, places: new Set(), taxis: 0, first: null, last: null, ids: [] });
        const x = byNight.get(n); x.total += -r.amount_home; x.count++; x.ids.push(r.id);
        if (r.category === 'transport') x.taxis += -r.amount_home; else x.places.add(r.merchant);
        if (r.time) { if (!x.first || r.time < x.first) x.first = r.time; x.last = r.time; }
    }
    const list = [...byNight.values()].map(x => ({ date: x.date, total: x.total, count: x.count, places: x.places.size, taxis: x.taxis, first: x.first, last: x.last, ids: x.ids })).sort((a, b) => (a.date < b.date ? 1 : -1));
    const perMonth = new Map(); for (const n of list) { const m = n.date.slice(0, 7); const v = perMonth.get(m) || { month: m, total: 0, nights: 0 }; v.total += n.total; v.nights++; perMonth.set(m, v); }
    const months_ = []; for (let i = months - 1; i >= 0; i--) { const d = new Date(d2t(today.date)); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); const m = d.toISOString().slice(0, 7); months_.push(perMonth.get(m) || { month: m, total: 0, nights: 0 }); }
    const done = months_.slice(0, -1).filter(m => m.nights);
    const avgNight = list.length ? Math.round(list.reduce((a, b) => a + b.total, 0) / list.length) : 0;
    const perMonthAvg = done.length ? Math.round(done.reduce((a, b) => a + b.nights, 0) / done.length * 10) / 10 : 0;
    // Tonight: the night that is still going (from noon today, or last night before 05:00).
    const tonightDate = today.hour < 5 ? t2d(d2t(today.date) - DAY) : today.date;
    const tonight = list.find(n => n.date === tonightDate) || null;
    // Last hour of tonight, for the pace alert.
    lastIds = new Map(list.map(n => [n.date, n.ids]));
    return { nights: list.slice(0, 40).map(({ ids, ...n }) => n), months: months_, avgNight, perMonth: perMonthAvg, tonight: tonight ? (({ ids, ...n }) => n)(tonight) : null, tonightIds: tonight?.ids || [] };
}

// Trips abroad: runs of spending that shows they were there (gaps of at most two days are one trip). Only lines that
// point to being there count: charged in a local currency, or marked with another country for in-person spending
// (food, drink, transport, cash…). Not: subscriptions and online shops registered abroad (a pound line from a US
// company), booking sites (booked from home), or shops they also use at home in pounds (Uber billing in dollars).
// A trip needs at least three such lines, on two or more days, at two or more places.
const IN_PERSON = new Set(['eating-out', 'nights-out', 'groceries', 'transport', 'cash', 'entertainment', 'personal', 'health', 'travel']);
const NOT_THERE = new Set(['subscriptions', 'shopping', 'bills', 'fees', 'investing', 'saving', 'pay-later', 'housing', 'education']);
const ONLINE = /\b(www|com|co uk|online|booking|hostelworld|airbnb|expedia|hotels|skyscanner|trainline|ryanair|easyjet|jet2|wizz|amazon|amzn|apple|google|openai|anthropic|paypal|steam|netflix|spotify|patreon|microsoft|adobe|subscr)\b/;
export function trips({ home = 'GBP', years = 3 } = {}) {
    const from = t2d(Date.now() - years * 365 * DAY);
    const atHome = new Set(S.all(`SELECT DISTINCT merchant FROM tx WHERE currency = ? AND (country IS NULL OR country IN ('GB', 'UK', '')) AND booked >= ?`, home, from).map(r => r.merchant));
    const there = r => !NOT_THERE.has(r.category) && !ONLINE.test(r.merchant || '') && !atHome.has(r.merchant) && (r.currency !== home || IN_PERSON.has(r.category));
    const rows = S.all(`SELECT booked, currency, amount, amount_home, country, category, merchant FROM tx WHERE kind = 'spend' AND amount < 0 AND booked >= ? AND (currency != ? OR (country IS NOT NULL AND country NOT IN ('GB', 'UK', ''))) ORDER BY booked`, from, home).filter(there);
    const out = []; let cur = null;
    for (const r of rows) {
        if (!cur || d2t(r.booked) - d2t(cur.to) > 2 * DAY) { cur = { from: r.booked, to: r.booked, total: 0, foreign: 0, currencies: new Map(), countries: new Map(), cats: new Map(), lines: 0 }; out.push(cur); }
        cur.to = r.booked; cur.total += -r.amount_home; cur.lines++; (cur.days ||= new Set()).add(r.booked); (cur.places ||= new Set()).add(r.merchant);
        if (r.currency !== home) { cur.currencies.set(r.currency, (cur.currencies.get(r.currency) || 0) + -r.amount); }
        if (r.country) cur.countries.set(r.country, (cur.countries.get(r.country) || 0) + 1);
        cur.cats.set(r.category || 'other', (cur.cats.get(r.category || 'other') || 0) + -r.amount_home);
    }
    const trips_ = out.filter(t => t.lines >= 3 && t.days.size >= 2 && t.places.size >= 2).map(t => {
        const days = Math.round((d2t(t.to) - d2t(t.from)) / DAY) + 1;
        const ccy = [...t.currencies.entries()].sort((a, b) => b[1] - a[1])[0];
        const top = [...t.cats.entries()].sort((a, b) => b[1] - a[1])[0];
        return { from: t.from, to: t.to, days, total: t.total, perDay: Math.round(t.total / days), currency: ccy?.[0] || null, foreignTotal: ccy?.[1] || null, perDayForeign: ccy ? Math.round(ccy[1] / days) : null, country: [...t.countries.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null, topCategory: top?.[0] || null, topShare: top ? Math.round((top[1] / t.total) * 100) : 0 };
    }).reverse();
    const last3 = trips_.slice(0, 3);
    return { trips: trips_.slice(0, 20), perDay: last3.length ? Math.round(last3.reduce((a, b) => a + b.perDay, 0) / last3.length) : null, perDayForeign: last3.filter(t => t.perDayForeign).length ? Math.round(last3.filter(t => t.perDayForeign).reduce((a, b) => a + b.perDayForeign, 0) / last3.filter(t => t.perDayForeign).length) : null, currency: last3.find(t => t.currency)?.currency || null, basedOn: last3.length };
}

// Subscriptions and repeats: the bills table (repeat payments), monthly cost, and subscriptions first seen recently.
export function repeats() {
    const bills = S.all('SELECT * FROM bills WHERE hidden = 0');
    const monthly = b => (b.cadence === 'monthly' ? b.amount_max : b.cadence === 'yearly' ? Math.round(b.amount_max / 12) : b.cadence === 'weekly' ? Math.round(b.amount_max * 52 / 12) : b.cadence === 'fortnightly' ? Math.round(b.amount_max * 26 / 12) : Math.round(b.amount_max * 13 / 12));
    const subs = bills.filter(b => S.get('SELECT category FROM tx WHERE merchant = ? ORDER BY booked DESC LIMIT 1', b.merchant)?.category === 'subscriptions');
    const fresh = S.all(`SELECT merchant, MIN(booked) first, -MAX(amount_home) amount FROM tx WHERE category = 'subscriptions' AND kind = 'spend' GROUP BY merchant HAVING first >= ?`, t2d(Date.now() - 35 * DAY));
    return { subscriptions: subs.map(b => ({ name: b.name, merchant: b.merchant, monthly: monthly(b), cadence: b.cadence })), subscriptionsMonthly: subs.reduce((a, b) => a + monthly(b), 0), repeatsMonthly: bills.reduce((a, b) => a + monthly(b), 0), count: bills.length, newOnes: fresh.map(f => ({ merchant: f.merchant, first: f.first, amount: -f.amount })) };
}

// Spending by weekday (Mon..Sun) and two-hour slot from 06:00, last 90 days, lines with a time.
export function when({ days = 90 } = {}) {
    const rows = S.all(`SELECT booked, time, -amount_home v FROM tx WHERE kind = 'spend' AND amount < 0 AND time IS NOT NULL AND booked >= ? AND category NOT IN ('bills', 'housing', 'subscriptions')`, t2d(Date.now() - days * DAY));
    const grid = Array.from({ length: 7 }, () => Array(9).fill(0)); let total = 0;
    for (const r of rows) {
        const wd = (new Date(d2t(r.booked)).getUTCDay() + 6) % 7; const h = hourOf(r.time);
        const slot = h < 6 ? 8 : Math.min(8, Math.floor((h - 6) / 2));   // 06-08 … 20-22, 22-06 (late)
        grid[wd][slot] += r.v; total += r.v;
    }
    const lateWeekend = grid[4][7] + grid[4][8] + grid[5][7] + grid[5][8];
    return { slots: ['6', '8', '10', '12', '14', '16', '18', '20', '22+'], days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], grid, total, lateWeekendShare: total ? Math.round((lateWeekend / total) * 100) : 0, lines: rows.length };
}
