// Bills, predicted from repeat payments: the same merchant taking money at a steady rhythm (monthly, four-weekly,
// weekly, yearly) with steady amounts. Monthly bills learn the months they skip (council tax: ten instalments, none
// in the last two months of the tax year), so those months are not predicted. Amounts that vary (energy) get a range.
// Nothing is stored about a bill that the payments don't show; the person can hide a bill or fix its amount.
import crypto from 'node:crypto';
import * as S from './store.js';

const DAY = 864e5;
const d2t = d => Date.parse(d + 'T00:00:00Z');
const t2d = t => new Date(t).toISOString().slice(0, 10);
const addMonths = (d, n, day) => { const t = new Date(d2t(d)); const y = t.getUTCFullYear(), m = t.getUTCMonth() + n; const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); return t2d(Date.UTC(y, m, Math.min(day, last))); };
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// Look at the last 18 months of money out (spend and saving kinds, not transfers) and find the rhythms.
export function detect(today = t2d(Date.now())) {
    const from = t2d(d2t(today) - 548 * DAY);
    const rows = S.all(`SELECT merchant, account, booked, amount_home, raw, category FROM tx WHERE amount < 0 AND kind IN ('spend','saving') AND booked >= ? AND merchant IS NOT NULL ORDER BY merchant, booked`, from);
    const by = new Map(); for (const r of rows) { if (!by.has(r.merchant)) by.set(r.merchant, []); by.get(r.merchant).push(r); }
    const found = [];
    for (const [merchant, list] of by) {
        // One payment per day at most (split payments on the same day are added together).
        const days = new Map(); for (const r of list) { const x = days.get(r.booked) || { ...r, amount_home: 0 }; x.amount_home += r.amount_home; days.set(r.booked, x); }
        const pays = [...days.values()].sort((a, b) => (a.booked < b.booked ? -1 : 1));
        if (pays.length < 3) continue;
        const gaps = pays.slice(1).map((p, i) => (d2t(p.booked) - d2t(pays[i].booked)) / DAY);
        const g = median(gaps);
        let cadence = null;
        if (g >= 26 && g <= 35) cadence = 'monthly'; else if (g >= 6 && g <= 8) cadence = 'weekly'; else if (g >= 13 && g <= 15) cadence = 'fortnightly'; else if (g >= 355 && g <= 375) cadence = 'yearly'; else if (g >= 27 && g <= 29) cadence = 'four-weekly';
        if (!cadence) continue;
        const steady = gaps.filter(x => Math.abs(x - g) <= (cadence === 'monthly' ? 5 : cadence === 'yearly' ? 12 : 2)).length / gaps.length;
        if (steady < 0.6) continue;
        const lastPay = pays[pays.length - 1];
        const amounts = pays.slice(-6).map(p => -p.amount_home); const lo = Math.min(...amounts), hi = Math.max(...amounts);
        // A shop visited often is not a bill: everyday spending (and any weekly or fortnightly rhythm) only counts when
        // the amount barely changes (a subscription); monthly and yearly bills may vary (energy).
        // Their own saving (covered by the saving objective) and pay-later instalments (tracked by plans, which know when
        // they end) are not bills.
        if (['saving', 'transfer', 'pay-later'].includes(lastPay.category)) continue;
        const everyday = ['groceries', 'eating-out', 'nights-out', 'transport', 'shopping', 'entertainment', 'cash', 'personal', 'travel'].includes(lastPay.category);
        const fixed = hi - lo <= Math.max(50, hi * 0.05);
        if ((everyday || cadence === 'weekly' || cadence === 'fortnightly') && !fixed) continue;
        if (hi > lo * 3) continue;
        // Months skipped in the past year by a monthly bill (only when there is a year of history to say so).
        let skip = [];
        if (cadence === 'monthly' && d2t(lastPay.booked) - d2t(pays[0].booked) > 330 * DAY) {
            const seen = new Set(pays.filter(p => d2t(p.booked) > d2t(lastPay.booked) - 365 * DAY).map(p => Number(p.booked.slice(5, 7))));
            skip = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].filter(m => !seen.has(m));
            if (skip.length > 4) skip = [];   // too patchy to be a rule
        }
        const day = Math.round(median(pays.slice(-4).map(p => Number(p.booked.slice(8, 10)))));
        if (d2t(today) - d2t(lastPay.booked) > (cadence === 'yearly' ? 400 : cadence === 'monthly' ? 75 : 30) * DAY) continue;   // stopped
        found.push({ merchant, account: lastPay.account, cadence, day, skip, amountMin: lo, amountMax: hi, last: lastPay.booked, name: lastPay.raw, category: lastPay.category });
    }
    return found;
}
export function nextDue(b, after) {
    const skip = new Set(b.skip || []);
    let d = b.last; let n = 0;
    const step = x => (b.cadence === 'monthly' ? addMonths(x, 1, b.day || Number(x.slice(8, 10))) : b.cadence === 'yearly' ? addMonths(x, 12, Number(x.slice(8, 10))) : t2d(d2t(x) + (b.cadence === 'weekly' ? 7 : b.cadence === 'fortnightly' ? 14 : 28) * DAY));
    do { d = step(d); n++; } while ((d <= after || skip.has(Number(d.slice(5, 7)))) && n < 60);
    return d;
}
// Refresh the bills table from the payments; keeps what the person hid and the names they gave.
export function refresh(nameOf, today = t2d(Date.now())) {
    const found = detect(today); const keep = new Map(S.all('SELECT * FROM bills').map(b => [b.merchant, b]));
    S.tx(() => {
        for (const f of found) {
            const old = keep.get(f.merchant); keep.delete(f.merchant);
            if (old?.dates) continue;   // a bill notice (exact dates) wins over what the payments suggest
            const next = nextDue({ ...f }, f.last);
            if (old) S.run('UPDATE bills SET account = ?, cadence = ?, day = ?, skip_months = ?, amount_min = ?, amount_max = ?, last = ?, next = ?, updated = ? WHERE id = ?', f.account, f.cadence, f.day, JSON.stringify(f.skip), f.amountMin, f.amountMax, f.last, next, Date.now(), old.id);
            else S.run('INSERT INTO bills (id, merchant, name, account, cadence, day, skip_months, amount_min, amount_max, last, next, source, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', `b${crypto.randomBytes(4).toString('hex')}`, f.merchant, nameOf(f.merchant), f.account, f.cadence, f.day, JSON.stringify(f.skip), f.amountMin, f.amountMax, f.last, next, 'repeat', Date.now());
        }
        for (const b of keep.values()) if (b.source === 'repeat' && !b.hidden && !b.dates) S.run('DELETE FROM bills WHERE id = ?', b.id);   // no longer repeating
    });
    return found.length;
}
// Bills due between two dates (inclusive), each occurrence once, with the expected amount (the top of the range,
// so the warning errs on the safe side) and whether a payment already covered it.
// Other dated payments that behave like bills (pay-later instalments from plans), added by finance/index.js.
let extraDue = null;
export function setExtraDue(fn) { extraDue = fn; }
export function due(from, to) {
    const out = [...(extraDue ? extraDue(from, to) : [])];
    for (const b of S.all('SELECT * FROM bills WHERE hidden = 0')) {
        const bill = { ...b, skip: b.skip_months ? JSON.parse(b.skip_months) : [] };
        // A bill from a notice (email) has its exact dates and amounts.
        if (b.dates) { for (const x of JSON.parse(b.dates)) if (x.date >= from && x.date <= to) { const paid = S.get(`SELECT id FROM tx WHERE merchant = ? AND amount < 0 AND ABS(julianday(booked) - julianday(?)) <= 4 LIMIT 1`, b.merchant, x.date); out.push({ id: b.id, name: b.name, merchant: b.merchant, account: b.account, cadence: 'notice', date: x.date, amount: x.amount, min: x.amount, max: x.amount, varies: false, paid: !!paid, skip: [], fromNotice: true }); } continue; }
        let d = nextDue(bill, t2d(d2t(from) - DAY)); let n = 0;
        // The most recent payment may already be inside the window (paid early): count it as paid.
        while (d <= to && n++ < 60) {
            const paid = S.get(`SELECT id FROM tx WHERE merchant = ? AND amount < 0 AND ABS(julianday(booked) - julianday(?)) <= 4 LIMIT 1`, b.merchant, d);
            // A price change (the last two payments the same, the one before different): the next is the new price,
            // not the range. A bill that simply varies (energy) keeps its range.
            const recent = S.all(`SELECT -amount_home a FROM tx WHERE merchant = ? AND amount < 0 ORDER BY booked DESC LIMIT 3`, b.merchant);
            const changed = recent.length === 3 && !b.dates && Math.abs(recent[0].a - recent[1].a) <= 1 && Math.abs(recent[1].a - recent[2].a) > 50;
            out.push({ latest: changed ? recent[0].a : null, was: changed ? recent[2].a : null, id: b.id, name: b.name, merchant: b.merchant, account: b.account, cadence: b.cadence, date: d, amount: changed ? recent[0].a : b.amount_max, min: b.amount_min, max: b.amount_max, varies: b.amount_max - b.amount_min > Math.max(100, b.amount_max * 0.1), paid: !!paid, skip: bill.skip });
            d = nextDue({ ...bill, last: d }, d);
        }
    }
    return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}
// A bill from a notice (an email the agent read): exact dates and amounts, e.g. council tax's ten instalments.
export function fromNotice({ merchant, name, dates, account = null }) {
    const list = (dates || []).filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x.date) && Number(x.amount) > 0).map(x => ({ date: x.date, amount: Math.round(Number(x.amount)) })).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!list.length) { const e = new Error('A bill notice needs dates and amounts.'); e.status = 400; throw e; }
    const old = S.get('SELECT * FROM bills WHERE merchant = ?', merchant);
    const lo = Math.min(...list.map(x => x.amount)), hi = Math.max(...list.map(x => x.amount));
    if (old) S.run('UPDATE bills SET name = ?, dates = ?, amount_min = ?, amount_max = ?, next = ?, source = ?, hidden = 0, updated = ? WHERE id = ?', name || old.name, JSON.stringify(list), lo, hi, list[0].date, 'email', Date.now(), old.id);
    else S.run('INSERT INTO bills (id, merchant, name, account, cadence, day, skip_months, amount_min, amount_max, last, next, source, dates, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', `b${crypto.randomBytes(4).toString('hex')}`, merchant, name || merchant, account, 'notice', null, '[]', lo, hi, null, list[0].date, 'email', JSON.stringify(list), Date.now());
    return S.get('SELECT * FROM bills WHERE merchant = ?', merchant);
}
export function list() { return S.all('SELECT * FROM bills ORDER BY hidden, next'); }
export function update(id, b = {}) {
    const x = S.get('SELECT * FROM bills WHERE id = ?', String(id || '')); if (!x) { const e = new Error('No such bill.'); e.status = 404; throw e; }
    // hidden: 1 = not a bill (never shown), 2 = it has ended (kept in the record, not expected any more).
    if (b.hidden !== undefined) S.run('UPDATE bills SET hidden = ? WHERE id = ?', b.hidden === 2 ? 2 : b.hidden ? 1 : 0, x.id);
    if (b.name !== undefined) S.run('UPDATE bills SET name = ? WHERE id = ?', String(b.name).slice(0, 60) || x.name, x.id);
    if (b.amount !== undefined) { const n = Math.round(Number(b.amount)); if (n > 0) S.run('UPDATE bills SET amount_min = ?, amount_max = ?, source = ? WHERE id = ?', n, n, 'person', x.id); }
    return S.get('SELECT * FROM bills WHERE id = ?', x.id);
}
