// The month ahead: forecast and limits.
// Forecast for the pay period = spent so far + what usually goes out between this point and payday (the average of
// the same stretch of the last three pay periods, leaving out bills) + the bills still due before payday.
// Limits: on a category, a #tag, the whole period's spending, or the saving objective. Each has a state:
//   ok, warn (past its alert level, 80% by default, or the forecast passes it), over (spent more than it).
import crypto from 'node:crypto';
import * as S from './store.js';
import * as Pay from './payday.js';
import * as Bills from './bills.js';
import * as Plans from './plans.js';

const DAY = 864e5;
const d2t = d => Date.parse(d + 'T00:00:00Z');
const t2d = t => new Date(t).toISOString().slice(0, 10);
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

// Spending (money out minus refunds, home currency) between two dates, by category, leaving out bill merchants.
// tag: one tag, or several joined by + (a line carrying any of them, counted once).
function spendBy(from, to, { exclude = new Set(), tag = null } = {}) {
    const tags = tag ? String(tag).split('+').filter(Boolean) : [];
    const rows = S.all(`SELECT category, merchant, -SUM(amount_home) v FROM tx_cat WHERE kind = 'spend' AND booked >= ? AND booked <= ? ${tags.length ? `AND id IN (SELECT tx FROM tx_tags WHERE tag IN (${tags.map(() => '?').join(', ')}))` : ''} GROUP BY category, merchant`, from, to, ...tags);
    const m = new Map(); for (const r of rows) { if (exclude.has(r.merchant)) continue; m.set(r.category, (m.get(r.category) || 0) + r.v); } return m;
}
const total = m => [...m.values()].reduce((a, b) => a + b, 0);
export function previousPeriods(rule, per, n = 3) {
    const out = []; let p = per;
    for (let i = 0; i < n; i++) { p = Pay.period(rule, t2d(d2t(p.start) - DAY)); out.push(p); }
    return out;
}
// The forecast for the period containing `day`.
export function forecast(rule, day) {
    const per = Pay.period(rule, day);
    const billMerchants = new Set(S.all('SELECT merchant FROM bills WHERE hidden = 0').map(b => b.merchant));
    const elapsed = Math.round((d2t(day) - d2t(per.start)) / DAY);
    const prev = previousPeriods(rule, per).filter(p => S.get('SELECT 1 FROM tx WHERE booked <= ? LIMIT 1', p.start));   // only periods the ledger covers
    const rest = new Map(); // category → average still to come
    for (const p of prev) {
        const from = t2d(d2t(p.start) + (elapsed + 1) * DAY);
        if (from > p.end) continue;
        for (const [c, v] of spendBy(from, p.end, { exclude: billMerchants })) rest.set(c, (rest.get(c) || 0) + v / prev.length);
    }
    const spentNow = spendBy(per.start, day);
    const billsLeft = Bills.due(t2d(d2t(day) + DAY), per.end).filter(b => !b.paid);
    const billByCat = new Map(); for (const b of billsLeft) { const c = S.get('SELECT category FROM tx WHERE merchant = ? ORDER BY booked DESC LIMIT 1', b.merchant)?.category || 'bills'; billByCat.set(c, (billByCat.get(c) || 0) + b.amount); }
    const cats = new Set([...spentNow.keys(), ...rest.keys(), ...billByCat.keys()]);
    const byCat = [...cats].map(c => ({ category: c, spent: spentNow.get(c) || 0, toCome: Math.round(rest.get(c) || 0) + (billByCat.get(c) || 0) })).map(x => ({ ...x, forecast: x.spent + x.toCome }));
    // Budgets you confirmed for the rest of this period are spending to come (above what usually goes out).
    let planned = 0; for (const p of S.all(`SELECT * FROM plans WHERE kind = 'budget' AND status = 'active' AND COALESCE(end, start) >= ? AND start <= ?`, day, per.end)) planned += Math.max(0, Plans.view(p).left);
    return { planned, period: per, spent: total(spentNow), usual: Math.round(total(rest)), bills: billsLeft.reduce((a, b) => a + b.amount, 0), billsLeft, forecast: Math.round(total(spentNow) + total(rest)) + billsLeft.reduce((a, b) => a + b.amount, 0) + planned, byCat, history: prev.length };
}

// ---------- limits ----------
const SCOPES = ['category', 'tag', 'month', 'saving'];
export function addLimit(b = {}) {
    const scope = String(b.scope || ''); if (!SCOPES.includes(scope)) throw httpError(400, 'A limit is on a category, a tag, the whole month, or the saving objective.');
    // A tag limit is on one tag or several together (stored joined by +, e.g. coffee+lunch-out).
    const target = scope === 'category' ? String(b.target || '').toLowerCase().slice(0, 40) : scope === 'tag' ? Plans.cleanTags(Array.isArray(b.tags) && b.tags.length ? b.tags : b.target).sort().join('+') : null;
    if ((scope === 'category' || scope === 'tag') && !target) throw httpError(400, 'Pick what the limit is on.');
    const amount = Math.round(Number(b.amount)); if (!(amount > 0)) throw httpError(400, 'A limit is an amount above zero.');
    const alertAt = Math.min(100, Math.max(10, Math.round(Number(b.alertAt) || 80)));
    if (S.get('SELECT 1 FROM limits WHERE scope = ? AND COALESCE(target, \'\') = ?', scope, target || '')) throw httpError(409, 'There is already a limit on that; change it instead.');
    const id = `l${crypto.randomBytes(4).toString('hex')}`;
    S.run('INSERT INTO limits (id, scope, target, amount, alert_at, created) VALUES (?, ?, ?, ?, ?, ?)', id, scope, target, amount, alertAt, Date.now());
    return S.get('SELECT * FROM limits WHERE id = ?', id);
}
export function updateLimit(id, b = {}) {
    const l = S.get('SELECT * FROM limits WHERE id = ?', String(id || '')); if (!l) throw httpError(404, 'No such limit.');
    if (b.amount !== undefined) { const n = Math.round(Number(b.amount)); if (!(n > 0)) throw httpError(400, 'A limit is an amount above zero.'); S.run('UPDATE limits SET amount = ? WHERE id = ?', n, l.id); }
    if (b.alertAt !== undefined) S.run('UPDATE limits SET alert_at = ? WHERE id = ?', Math.min(100, Math.max(10, Math.round(Number(b.alertAt) || 80))), l.id);
    return S.get('SELECT * FROM limits WHERE id = ?', l.id);
}
export function removeLimit(id) { if (!S.run('DELETE FROM limits WHERE id = ?', String(id || '')).changes) throw httpError(404, 'No such limit.'); return { ok: true }; }
// Every limit with where it stands now and where the forecast says it lands.
export function limitStates(rule, day, { saved = 0, objective = 0 } = {}) {
    const fc = forecast(rule, day); const per = fc.period;
    const out = [];
    for (const l of S.all('SELECT * FROM limits ORDER BY created')) {
        let spent = 0, proj = 0;
        if (l.scope === 'month') { spent = fc.spent; proj = fc.forecast; }
        else if (l.scope === 'category') { const c = fc.byCat.find(x => x.category === l.target); spent = c?.spent || 0; proj = c?.forecast || 0; }
        else if (l.scope === 'tag') { spent = total(spendBy(per.start, day, { tag: l.target })); const share = fc.spent ? spent / Math.max(1, fc.spent) : 0; proj = Math.round(spent + fc.usual * share); }
        else if (l.scope === 'saving') { spent = saved; proj = Math.max(saved, l.amount); }
        const pct = Math.round((spent / l.amount) * 100);
        const state = l.scope === 'saving' ? (saved >= l.amount || per.daysLeft > 5 ? 'ok' : 'warn') : spent > l.amount ? 'over' : (pct >= l.alert_at || proj > l.amount) ? 'warn' : 'ok';
        out.push({ id: l.id, scope: l.scope, target: l.target, amount: l.amount, alertAt: l.alert_at, spent, forecast: proj, pct, state });
    }
    if (objective && !out.some(x => x.scope === 'saving')) out.unshift({ id: null, scope: 'saving', target: null, amount: objective, alertAt: 100, spent: saved, forecast: Math.max(saved, objective), pct: Math.round((saved / objective) * 100), state: saved >= objective || per.daysLeft > 5 ? 'ok' : 'warn', fromSettings: true });
    return { period: per, limits: out, forecast: fc };
}
