// Plans: things the person confirmed.
//   budget   an evening or event (or any dates): an amount, filled by the payments it links (by its #tag; payments in
//            its window in the usual going-out categories are tagged automatically). Or, given the person's own tags,
//            filled by lines in its dates carrying any of them (a line with two counts once); nothing is tagged for it.
//   goal     a savings goal: a target, a monthly amount, a date; filled by savings tagged to it (and amounts added by hand)
//   paylater a pay-later agreement: a total and instalments; each instalment is marked paid when a matching payment
//            to the provider shows up, and unpaid ones count as bills
//   record   a finished plan kept as a record (what it really cost), so the next one starts from it
// Every plan has a #tag (from its name), so its payments are a click away in Spending.
import crypto from 'node:crypto';
import * as S from './store.js';

const DAY = 864e5;
const d2t = d => Date.parse(d + 'T00:00:00Z');
const t2d = t => new Date(t).toISOString().slice(0, 10);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
export const KINDS = ['budget', 'goal', 'paylater', 'record'];
const GOING_OUT = ['nights-out', 'eating-out', 'entertainment', 'transport', 'gifts'];
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'plan';
const uniqueTag = base => { let t = base, n = 2; while (S.get('SELECT 1 FROM plans WHERE tag = ?', t)) t = `${base}-${n++}`; return t; };
const sched = p => (p.schedule ? JSON.parse(p.schedule) : null);
export const cleanTags = v => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\s,+]+/)).map(x => String(x).toLowerCase().replace(/['’]/g, '').replace(/^#/, '').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)).filter(Boolean))].slice(0, 10);
const tagsOf = p => { try { const t = p.tags ? JSON.parse(p.tags) : null; return Array.isArray(t) && t.length ? t : null; } catch { return null; } };

export function create(b = {}) {
    const kind = String(b.kind || ''); if (!KINDS.includes(kind) || kind === 'record') throw httpError(400, 'A plan is a budget, a savings goal or a pay-later agreement.');
    const name = clip(b.name, 60); if (!name) throw httpError(400, 'Give the plan a name.');
    const amount = Math.round(Number(b.amount)); if (!(amount > 0)) throw httpError(400, 'A plan needs an amount.');
    const start = ISO.test(b.start || '') ? b.start : t2d(Date.now());
    const end = ISO.test(b.end || '') ? b.end : kind === 'budget' ? start : null;
    if (end && end < start) throw httpError(400, 'The end is before the start.');
    let schedule = null, monthly = null, merchant = null;
    if (kind === 'goal') { monthly = Math.round(Number(b.monthly)) || null; schedule = JSON.stringify({ added: 0 }); }
    if (kind === 'paylater') {
        const n = Math.min(24, Math.max(1, Math.round(Number(b.instalments) || 3)));
        const every = ['week', 'fortnight', 'month'].includes(b.every) ? b.every : 'month';
        const first = ISO.test(b.first || '') ? b.first : start;
        const each = Math.floor(amount / n); const list = [];
        const given = Array.isArray(b.schedule) ? b.schedule.filter(x => ISO.test(x?.date || '') && Number(x.amount) > 0).map(x => ({ date: x.date, amount: Math.round(Number(x.amount)), paid: !!x.paid })) : [];
        if (given.length) list.push(...given.sort((x, y) => (x.date < y.date ? -1 : 1)));
        else for (let i = 0; i < n; i++) { const d = every === 'month' ? (() => { const t = new Date(d2t(first)); t.setUTCMonth(t.getUTCMonth() + i); return t2d(t); })() : t2d(d2t(first) + i * (every === 'week' ? 7 : 14) * DAY); list.push({ date: d, amount: i === n - 1 ? amount - each * (n - 1) : each, paid: false }); }
        schedule = JSON.stringify({ instalments: list, from: b.from || null }); merchant = clip(b.provider || 'klarna', 40).toLowerCase();
    }
    const category = kind === 'budget' && b.category ? String(b.category) : null;
    const own = kind === 'budget' ? cleanTags(b.tags) : [];
    const id = `p${crypto.randomBytes(4).toString('hex')}`; const tag = uniqueTag(slug(b.tag || name));
    S.run('INSERT INTO plans (id, kind, name, amount, start, end, tag, category, monthly, schedule, merchant, status, note, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, kind, name, amount, start, end, tag, category, monthly, schedule, merchant, 'active', clip(b.note, 300) || null, Date.now());
    if (own.length) S.run('UPDATE plans SET tags = ? WHERE id = ?', JSON.stringify(own), id);
    if (kind === 'budget') linkWindow(S.get('SELECT * FROM plans WHERE id = ?', id));
    if (kind === 'paylater') matchInstalments();
    return view(S.get('SELECT * FROM plans WHERE id = ?', id));
}
const plan = pid => { const p = S.get('SELECT * FROM plans WHERE id = ?', String(pid || '')); if (!p) throw httpError(404, 'No such plan.'); return p; };
export function update(pid, b = {}) {
    const p = plan(pid);
    if (b.name !== undefined) { const n = clip(b.name, 60); if (n) S.run('UPDATE plans SET name = ? WHERE id = ?', n, p.id); }
    if (b.amount !== undefined) { const n = Math.round(Number(b.amount)); if (n > 0) S.run('UPDATE plans SET amount = ? WHERE id = ?', n, p.id); }
    if (b.monthly !== undefined) S.run('UPDATE plans SET monthly = ? WHERE id = ?', Math.round(Number(b.monthly)) || null, p.id);
    if (b.end !== undefined && (b.end === null || ISO.test(b.end))) S.run('UPDATE plans SET end = ? WHERE id = ?', b.end, p.id);
    if (b.note !== undefined) S.run('UPDATE plans SET note = ? WHERE id = ?', clip(b.note, 300) || null, p.id);
    if (b.add !== undefined && p.kind === 'goal') { const s = sched(p) || { added: 0 }; s.added = (s.added || 0) + Math.round(Number(b.add) || 0); S.run('UPDATE plans SET schedule = ? WHERE id = ?', JSON.stringify(s), p.id); }
    if (b.paid !== undefined && p.kind === 'paylater') { const s = sched(p); const i = Number(b.paid); if (s?.instalments?.[i]) { s.instalments[i].paid = !s.instalments[i].paid; s.instalments[i].by = 'person'; S.run('UPDATE plans SET schedule = ? WHERE id = ?', JSON.stringify(s), p.id); } }
    if (b.status === 'done' || b.status === 'active') S.run('UPDATE plans SET status = ?, done = ? WHERE id = ?', b.status, b.status === 'done' ? Date.now() : null, p.id);
    return view(plan(p.id));
}
// A finished event kept as a record (from a check-in answer): what it cost and its #tag.
export function record({ name, start, end = null, tag, amount }) {
    const t = tag ? uniqueTag(slug(tag)) : uniqueTag(slug(name));
    const id = `p${crypto.randomBytes(4).toString('hex')}`;
    S.run('INSERT INTO plans (id, kind, name, amount, start, end, tag, status, created, done) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, 'record', clip(name, 60) || 'Night out', Math.max(0, Math.round(amount || 0)), start, end || start, t, 'done', Date.now(), Date.now());
    return S.get('SELECT * FROM plans WHERE id = ?', id);
}
export function remove(pid) { const p = plan(pid); S.run('DELETE FROM plans WHERE id = ?', p.id); return { ok: true }; }

// Tag going-out payments in a budget's window (its dates; a one-day budget runs from noon to 05:00 the next day).
function linkWindow(p, ids = null) {
    if (p.kind !== 'budget' || p.status !== 'active' || tagsOf(p)) return 0;
    const cats = p.category ? [p.category] : GOING_OUT;
    const rows = ids ? ids.map(i => S.get('SELECT * FROM tx WHERE id = ?', i)).filter(Boolean) : S.all(`SELECT * FROM tx WHERE kind = 'spend' AND booked >= ? AND booked <= ?`, p.start, t2d(d2t(p.end || p.start) + DAY));
    let n = 0;
    for (const t of rows) {
        if (t.kind !== 'spend' || !cats.includes(t.category)) continue;
        const h = t.time ? Number(t.time.slice(0, 2)) : 12;
        const inWindow = p.start === p.end ? ((t.booked === p.start && h >= 12) || (t.booked === t2d(d2t(p.start) + DAY) && h < 5)) : (t.booked >= p.start && t.booked <= p.end);
        if (!inWindow) continue;
        n += S.run('INSERT OR IGNORE INTO tx_tags (tx, tag) VALUES (?, ?)', t.id, p.tag).changes;
    }
    return n;
}
// New lines: tag them into any active budget whose window they fall in.
export function linkNew(ids) { let n = 0; for (const p of S.all('SELECT * FROM plans WHERE kind = \'budget\' AND status = \'active\'')) n += linkWindow(p, ids); return n; }
// Pay-later instalments: a payment to the provider for the instalment's amount (±1p) within 5 days marks it paid.
export function matchInstalments() {
    let n = 0;
    for (const p of S.all('SELECT * FROM plans WHERE kind = \'paylater\' AND status = \'active\'')) {
        const s = sched(p); if (!s?.instalments) continue; let changed = false;
        const used = new Set(s.instalments.map(i => i.tx).filter(Boolean));
        for (const i of s.instalments) {
            if (i.paid) continue;
            const t = S.all(`SELECT id FROM tx WHERE amount < 0 AND (merchant LIKE ? OR LOWER(raw) LIKE ?) AND ABS(-amount_home - ?) <= 1 AND ABS(julianday(booked) - julianday(?)) <= 5 ORDER BY ABS(julianday(booked) - julianday(?))`, `%${p.merchant}%`, `%${p.merchant}%`, i.amount, i.date, i.date).find(x => !used.has(x.id));
            if (t) { used.add(t.id); i.paid = true; i.tx = t.id; S.run('INSERT OR IGNORE INTO tx_tags (tx, tag) VALUES (?, ?)', t.id, p.tag); changed = true; n++; }
        }
        if (changed) { S.run('UPDATE plans SET schedule = ? WHERE id = ?', JSON.stringify(s), p.id); if (s.instalments.every(i => i.paid)) S.run('UPDATE plans SET status = \'done\', done = ? WHERE id = ?', Date.now(), p.id); }
    }
    return n;
}
// Budgets whose window has passed become done (records of what they cost).
export function closeFinished(today = t2d(Date.now())) {
    return S.run(`UPDATE plans SET status = 'done', done = ? WHERE kind = 'budget' AND status = 'active' AND COALESCE(end, start) < ?`, Date.now(), t2d(d2t(today) - DAY)).changes;
}
// Unpaid pay-later instalments between two dates, shaped like bills (for "left to spend", the forecast and shortfalls).
export function dueInstalments(from, to) {
    const out = [];
    for (const p of S.all('SELECT * FROM plans WHERE kind = \'paylater\' AND status = \'active\'')) for (const [n, i] of (sched(p)?.instalments || []).entries()) if (!i.paid && i.date >= from && i.date <= to) out.push({ id: p.id, name: `${p.name} (${n + 1} of ${sched(p).instalments.length})`, merchant: p.merchant, account: null, cadence: 'paylater', date: i.date, amount: i.amount, min: i.amount, max: i.amount, varies: false, paid: false, skip: [] });
    return out;
}
const spentOn = tag => -(S.get(`SELECT COALESCE(SUM(amount_home), 0) v FROM tx WHERE kind = 'spend' AND id IN (SELECT tx FROM tx_tags WHERE tag = ?)`, tag)?.v || 0);
const savedOn = tag => -(S.get(`SELECT COALESCE(SUM(amount_home), 0) v FROM tx WHERE kind = 'saving' AND id IN (SELECT tx FROM tx_tags WHERE tag = ?)`, tag)?.v || 0);
// A budget on the person's own tags: lines in its dates (to 05:00 after its last day) carrying any of them.
function ownSpent(p, tags) {
    const q = tags.map(() => '?').join(', '); const to = t2d(d2t(p.end || p.start) + DAY);
    const r = S.get(`SELECT COALESCE(SUM(amount_home), 0) v, COUNT(*) n FROM tx WHERE kind = 'spend' AND booked >= ? AND (booked < ? OR (booked = ? AND COALESCE(time, '00:00') < '05:00')) AND id IN (SELECT tx FROM tx_tags WHERE tag IN (${q}))`, p.start, to, to, ...tags);
    return { spent: -(r?.v || 0), n: r?.n || 0 };
}
export function view(p) {
    const tags = tagsOf(p);
    const base = { id: p.id, kind: p.kind, name: p.name, amount: p.amount, start: p.start, end: p.end, tag: p.tag, tags, category: p.category, status: p.status, note: p.note, created: p.created, done: p.done };
    if (p.kind === 'budget' && tags) { const { spent, n } = ownSpent(p, tags); return { ...base, spent, linked: n, left: p.amount - spent }; }
    if (p.kind === 'budget' || p.kind === 'record') { const spent = spentOn(p.tag); const n = S.get('SELECT COUNT(*) n FROM tx_tags WHERE tag = ?', p.tag).n; return { ...base, spent, linked: n, left: p.amount - spent }; }
    if (p.kind === 'goal') {
        const s = sched(p) || {}; const saved = savedOn(p.tag) + (s.added || 0); const left = Math.max(0, p.amount - saved);
        const eta = p.monthly && left ? t2d(Date.now() + Math.ceil(left / p.monthly) * 30.4 * DAY) : left ? null : t2d(Date.now());
        const needMonthly = p.end && left ? Math.ceil(left / Math.max(1, Math.round((d2t(p.end) - Date.now()) / (30.4 * DAY)))) : null;
        return { ...base, monthly: p.monthly, saved, left, eta, onTrack: p.end ? (eta ? eta <= p.end : !left) : null, needMonthly };
    }
    const s = sched(p) || { instalments: [] }; const paid = s.instalments.filter(i => i.paid).reduce((a, i) => a + i.amount, 0);
    const next = s.instalments.find(i => !i.paid) || null;
    return { ...base, provider: p.merchant, from: s.from || null, instalments: s.instalments, paid, left: p.amount - paid, next };
}
export function list({ status = null } = {}) { return S.all(`SELECT * FROM plans ${status ? 'WHERE status = ?' : ''} ORDER BY status, COALESCE(end, start) DESC, created DESC`, ...(status ? [status] : [])).map(view); }
// The plans that set money aside in this pay period (goals' monthly amounts), for the overview.
export function goalsMonthly() { return S.all('SELECT monthly FROM plans WHERE kind = \'goal\' AND status = \'active\' AND monthly > 0').reduce((a, p) => a + p.monthly, 0); }
