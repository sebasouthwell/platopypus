// Investments and strategy: what you hold (from read-only keys, or entered by hand), what it is worth against what
// you paid in, the mix, a value-over-time line (one snapshot a day), and checks against common rules of thumb.
// Information, not advice: nothing here says what to buy or sell. Capital is at risk; past changes don't predict.
import crypto from 'node:crypto';
import * as S from './store.js';

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const DAY = 864e5; const t2d = t => new Date(t).toISOString().slice(0, 10);
export const KINDS = ['fund', 'stock', 'crypto', 'cash', 'pension', 'property', 'other'];
export const WRAPPERS = ['isa', 'lisa', 'sipp', 'gia', 'none'];
export const ISA_ALLOWANCE = 2_000_000;   // £20,000 a tax year (check gov.uk for changes)

// Replace a source's holdings with what it reports now (keeps the wrapper and fee the person set).
export function putSource(source, list, { wrapper = null } = {}) {
    const keep = new Map(S.all('SELECT ref, wrapper, fee_bps FROM holdings WHERE source = ?', source).map(h => [h.ref, h]));
    S.tx(() => {
        S.run('DELETE FROM holdings WHERE source = ?', source);
        for (const h of list) { const k = keep.get(h.ref); S.run('INSERT INTO holdings (id, source, ref, name, ticker, kind, quantity, value, cost, currency, wrapper, fee_bps, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', `h${crypto.randomBytes(4).toString('hex')}`, source, h.ref, clip(h.name, 80), h.ticker || null, KINDS.includes(h.kind) ? h.kind : 'other', h.quantity ?? null, Math.round(h.value || 0), h.cost === null || h.cost === undefined ? null : Math.round(h.cost), h.currency || 'GBP', k?.wrapper || wrapper || 'none', k?.fee_bps ?? null, Date.now()); }
    });
}
// A fund or share identifier: an ISIN (GB00B0CNH163) or a ticker (VWRL, AAPL); kept upper case.
const refOf = v => { const s = clip(v, 20).toUpperCase().replace(/\s+/g, ''); return /^[A-Z0-9.:-]{1,20}$/.test(s) ? s : null; };
const unitsOf = v => { if (v === undefined || v === null || v === '') return null; const n = Number(String(v).replace(/,/g, '')); if (!(n > 0) || n > 1e12) throw httpError(400, 'Units: a positive number (decimals are fine).'); return n; };
const priceOf = v => { if (v === undefined || v === null || v === '') return null; const n = Number(v); if (!(n > 0) || n > 1e12) throw httpError(400, 'Price: per unit, in pence (decimals are fine).'); return n; };
// b: { name, kind, wrapper, cost, feeBps } and either { value } (a value you know) or { units, ref?, price? } (units of a
// fund or shares; price per unit in pence). Held by units with no price yet: worth £0 until a price is entered or found.
export function addManual(b = {}) {
    const name = clip(b.name, 80); if (!name) throw httpError(400, 'Give the holding a name.');
    const units = unitsOf(b.units); const price = priceOf(b.price); const ref = refOf(b.ref);
    const value = units ? Math.round(units * (price || 0)) : Math.round(Number(b.value)); if (!(value >= 0)) throw httpError(400, 'Its value now, in pence (or the units you hold).');
    const hid = `h${crypto.randomBytes(4).toString('hex')}`;
    S.run('INSERT INTO holdings (id, source, ref, name, ticker, kind, quantity, value, cost, currency, wrapper, fee_bps, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', hid, 'manual', `manual:${hid}`, name, null, KINDS.includes(b.kind) ? b.kind : 'fund', null, value, b.cost === undefined || b.cost === null || b.cost === '' ? null : Math.round(Number(b.cost)), 'GBP', WRAPPERS.includes(b.wrapper) ? b.wrapper : 'none', b.feeBps === undefined || b.feeBps === '' ? null : Math.round(Number(b.feeBps)), Date.now());
    if (units) {
        S.run('UPDATE holdings SET quantity = ?, ticker = ?, unit_price = ?, price_day = ?, price_src = ? WHERE id = ?', units, ref, price, price ? t2d(Date.now()) : null, price ? 'you' : null, hid);
        if (price && ref) savePrice({ ref, price, source: 'you' }, 'you');
    }
    return S.get('SELECT * FROM holdings WHERE id = ?', hid);
}
// A price per unit (pence, or minor units of its currency) for a fund or share: kept by day, and every holding held by
// units with that identifier (or that holding, by id) is revalued. by: 'you' or 'price checker'.
export function savePrice({ ref = null, holding = null, price, day = null, currency = 'GBP', source = '', url = '' } = {}, by = 'you') {
    const p = priceOf(price); if (!p) throw httpError(400, 'A price per unit, in pence.');
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? day : t2d(Date.now());
    if (d > t2d(Date.now() + DAY)) throw httpError(400, 'That date is in the future.');
    const link = /^https:\/\/[^\s]{4,400}$/.test(String(url || '')) ? String(url) : null;
    const h = holding ? S.get('SELECT * FROM holdings WHERE id = ?', String(holding)) : null; if (holding && !h) throw httpError(404, 'No such holding.');
    const r = refOf(ref) || h?.ticker || null;
    const targets = h ? [h] : r ? S.all('SELECT * FROM holdings WHERE ticker = ? AND quantity IS NOT NULL', r) : [];
    if (!targets.length) throw httpError(404, 'No holding held by units has that ISIN or ticker.');
    const src = clip(source, 120) || (by === 'you' ? 'you' : 'price checker');
    if (r) S.run('INSERT OR REPLACE INTO prices (ref, day, price, currency, source, url, by, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', r, d, p, clip(currency, 3).toUpperCase() || 'GBP', src, link, by, Date.now());
    S.tx(() => { for (const x of targets) {
        if (x.price_day && x.price_day > d) continue;   // never replace a newer price with an older one
        S.run('UPDATE holdings SET unit_price = ?, price_day = ?, price_src = ?, value = ?, updated = ? WHERE id = ?', p, d, src, Math.round((x.quantity || 0) * p), Date.now(), x.id);
    } });
    return { ref: r, price: p, day: d, holdings: targets.length };
}
// What the price checker is given: each fund or share held by units, by name and identifier. Never units or values.
export function priceList() {
    return S.all('SELECT name, ticker, kind, MAX(price_day) day, MAX(unit_price) price FROM holdings WHERE quantity IS NOT NULL AND source = \'manual\' GROUP BY COALESCE(ticker, id) ORDER BY name')
        .map(h => ({ name: h.name, ref: h.ticker || null, kind: h.kind, lastPriceDay: h.day || null }));
}
export function updateHolding(hid, b = {}) {
    const h = S.get('SELECT * FROM holdings WHERE id = ?', String(hid || '')); if (!h) throw httpError(404, 'No such holding.');
    if (b.wrapper !== undefined) { if (!WRAPPERS.includes(b.wrapper)) throw httpError(400, 'Wrapper: isa, lisa, sipp, gia or none.'); S.run('UPDATE holdings SET wrapper = ? WHERE source = ? AND (? = 1 OR id = ?)', b.wrapper, h.source, b.allOfSource ? 1 : 0, h.id); }
    if (b.feeBps !== undefined) S.run('UPDATE holdings SET fee_bps = ? WHERE id = ?', b.feeBps === null || b.feeBps === '' ? null : Math.max(0, Math.round(Number(b.feeBps))), h.id);
    if (h.source === 'manual') {
        if (b.value !== undefined) S.run('UPDATE holdings SET value = ?, updated = ? WHERE id = ?', Math.max(0, Math.round(Number(b.value) || 0)), Date.now(), h.id);
        if (b.cost !== undefined) S.run('UPDATE holdings SET cost = ? WHERE id = ?', b.cost === null || b.cost === '' ? null : Math.round(Number(b.cost)), h.id);
        if (b.name !== undefined && clip(b.name, 80)) S.run('UPDATE holdings SET name = ? WHERE id = ?', clip(b.name, 80), h.id);
        if (b.kind !== undefined && KINDS.includes(b.kind)) S.run('UPDATE holdings SET kind = ? WHERE id = ?', b.kind, h.id);
        if (b.ref !== undefined) S.run('UPDATE holdings SET ticker = ? WHERE id = ?', refOf(b.ref), h.id);
        if (b.units !== undefined) { const u = unitsOf(b.units); const cur = S.get('SELECT unit_price FROM holdings WHERE id = ?', h.id); S.run('UPDATE holdings SET quantity = ?, value = ?, updated = ? WHERE id = ?', u, u && cur.unit_price ? Math.round(u * cur.unit_price) : h.value, Date.now(), h.id); }
    }
    return S.get('SELECT * FROM holdings WHERE id = ?', h.id);
}
export function removeHolding(hid) { const n = S.run('DELETE FROM holdings WHERE id = ? AND source = \'manual\'', String(hid || '')).changes; if (!n) throw httpError(404, 'Only holdings you added by hand can be removed (others come from their source).'); return { ok: true }; }
// One snapshot a day (the latest figures win), for the value-over-time line.
export function snapshot(day = t2d(Date.now())) {
    const t = S.get('SELECT COALESCE(SUM(value), 0) v, SUM(cost) c, COUNT(*) n FROM holdings'); if (!t.n) return null;
    S.run('INSERT OR REPLACE INTO inv_snap (day, value, cost) VALUES (?, ?, ?)', day, t.v, t.c ?? null); return t;
}
export function view() {
    const hs = S.all('SELECT * FROM holdings ORDER BY value DESC');
    const value = hs.reduce((a, h) => a + h.value, 0);
    const priced = hs.filter(h => h.cost !== null && h.cost !== undefined); const cost = priced.reduce((a, h) => a + h.cost, 0); const pricedValue = priced.reduce((a, h) => a + h.value, 0);
    const mix = KINDS.map(k => ({ kind: k, value: hs.filter(h => h.kind === k).reduce((a, h) => a + h.value, 0) })).filter(m => m.value > 0).map(m => ({ ...m, share: value ? Math.round((m.value / value) * 1000) / 10 : 0 }));
    const history = S.all('SELECT day, value, cost FROM inv_snap WHERE day >= ? ORDER BY day', t2d(Date.now() - 400 * DAY));
    return { value, cost: priced.length ? cost : null, change: priced.length ? pricedValue - cost : null, changePct: priced.length && cost ? Math.round(((pricedValue - cost) / cost) * 1000) / 10 : null, coverage: hs.length ? Math.round((priced.length / hs.length) * 100) : 0, mix, holdings: hs.map(h => ({ id: h.id, source: h.source, name: h.name, ticker: h.ticker, kind: h.kind, quantity: h.quantity, value: h.value, cost: h.cost, change: h.cost === null || h.cost === undefined ? null : h.value - h.cost, wrapper: h.wrapper, feeBps: h.fee_bps, updated: h.updated, unitPrice: h.unit_price ?? null, priceDay: h.price_day || null, priceSrc: h.price_src || null, byUnits: h.quantity !== null && h.quantity !== undefined && h.source === 'manual', stale: h.source === 'manual' && (h.quantity === null || h.quantity === undefined) && Date.now() - h.updated > 60 * DAY, needsPrice: h.source === 'manual' && h.quantity !== null && h.quantity !== undefined && !h.unit_price })), byWrapper: WRAPPERS.map(w => ({ wrapper: w, value: hs.filter(h => (h.kind === 'pension' ? 'sipp' : h.wrapper) === w).reduce((a, h) => a + h.value, 0) })).filter(x => x.value > 0), history };
}

// ---------- strategy: rules of thumb against your own numbers ----------
// The tax year runs 6 April to 5 April.
export function taxYear(day = t2d(Date.now())) { const y = Number(day.slice(0, 4)); const start = day >= `${y}-04-06` ? `${y}-04-06` : `${y - 1}-04-06`; const sy = Number(start.slice(0, 4)); return { start, end: `${sy + 1}-04-05`, label: `${sy}/${String(sy + 1).slice(2)}` }; }
const ESSENTIAL = ['bills', 'housing', 'groceries', 'transport', 'health'];
export function checks({ isaMatch = [], isaAdded = 0 } = {}) {
    const out = [];
    // 1. Emergency fund: cash savings against three months of essential spending.
    const since = t2d(Date.now() - 92 * DAY);
    const ess = -(S.get(`SELECT COALESCE(SUM(amount_home), 0) v FROM tx_cat WHERE kind = 'spend' AND amount < 0 AND booked >= ? AND category IN (${ESSENTIAL.map(() => '?').join(',')})`, since, ...ESSENTIAL)?.v || 0) / 3;
    const cash = (S.get(`SELECT COALESCE(SUM(balance), 0) v FROM accounts WHERE kind = 'savings' AND closed = 0 AND balance > 0`)?.v || 0) + (S.get(`SELECT COALESCE(SUM(value), 0) v FROM holdings WHERE kind = 'cash'`)?.v || 0);
    if (ess > 0) { const m = Math.round((cash / ess) * 10) / 10; out.push({ id: 'emergency', state: m >= 3 ? 'ok' : 'warn', title: `Emergency fund: ${m} months`, text: `£${Math.round(cash / 100).toLocaleString('en-GB')} in savings and cash against about £${Math.round(ess / 100).toLocaleString('en-GB')} a month of essentials (bills, rent, groceries, transport). A common rule of thumb is 3 to 6 months.` }); }
    else out.push({ id: 'emergency', state: 'info', title: 'Emergency fund', text: 'Needs a few months of spending in Finance to work out.' });
    // 2. Card balances.
    const cards = S.all(`SELECT name, balance FROM accounts WHERE kind = 'credit' AND closed = 0 AND balance < 0`);
    const owed = cards.reduce((a, c) => a - c.balance, 0);
    out.push(owed ? { id: 'cards', state: 'warn', title: `£${(owed / 100).toFixed(2)} on credit cards`, text: `${cards.map(c => c.name).join(', ')}. Card interest is usually much higher than what savings or investments earn, so a common rule of thumb is to clear card balances in full each month before investing more.` } : { id: 'cards', state: 'ok', title: 'No card balance showing', text: 'Credit cards are clear (as far as Finance can see).' });
    // 3. ISA allowance this tax year.
    const ty = taxYear(); const words = isaMatch.map(w => String(w).toLowerCase()).filter(Boolean);
    let isa = isaAdded || 0;
    if (words.length) isa += -(S.get(`SELECT COALESCE(SUM(amount_home), 0) v FROM tx WHERE amount < 0 AND kind IN ('saving','spend','transfer') AND booked >= ? AND booked <= ? AND (${words.map(() => '(merchant LIKE ? OR LOWER(raw) LIKE ?)').join(' OR ')})`, ty.start, ty.end, ...words.flatMap(w => [`%${w}%`, `%${w}%`]))?.v || 0);
    const hasIsa = S.get(`SELECT 1 FROM holdings WHERE wrapper IN ('isa','lisa') LIMIT 1`) || words.length;
    out.push({ id: 'isa', state: hasIsa ? 'info' : 'info', title: `ISA allowance ${ty.label}: £${Math.round(isa / 100).toLocaleString('en-GB')} of £20,000 used`, text: `Resets on 6 April. Money in an ISA grows free of UK tax on interest, dividends and gains.${words.length ? '' : ' Tell Finance which payments go into your ISA (Invest → Strategy settings) to count them.'} Check gov.uk for the current allowance and rules.` });
    // 4. Fees.
    const feeRows = S.all('SELECT name, value, fee_bps FROM holdings WHERE fee_bps IS NOT NULL AND fee_bps > 0');
    if (feeRows.length) { const yearly = feeRows.reduce((a, h) => a + (h.value * h.fee_bps) / 10000, 0); const val = feeRows.reduce((a, h) => a + h.value, 0); out.push({ id: 'fees', state: val && yearly / val > 0.0075 ? 'warn' : 'ok', title: `Fees: about £${Math.round(yearly / 100)} a year`, text: `Across ${feeRows.length} holding${feeRows.length === 1 ? '' : 's'} with fees entered (an average of ${val ? ((yearly / val) * 100).toFixed(2) : 0}% a year). Over many years, small percentage differences in fees add up.` }); }
    // 5. Concentration.
    const inv = S.all(`SELECT name, kind, value FROM holdings WHERE kind != 'cash' ORDER BY value DESC`); const tot = inv.reduce((a, h) => a + h.value, 0);
    if (tot) {
        const top = inv[0]; const share = Math.round((top.value / tot) * 100); const crypto_ = Math.round((inv.filter(h => h.kind === 'crypto').reduce((a, h) => a + h.value, 0) / tot) * 100);
        const single = ['stock', 'crypto', 'other', 'property'].includes(top.kind);
        out.push({ id: 'spread', state: share > 25 && single ? 'warn' : 'ok', title: `Largest holding: ${share}% (${top.name})`, text: `${!single ? (top.kind === 'pension' ? 'A pension is usually invested in funds that already spread money widely.' : 'A fund already spreads money across many companies.') : 'One company, coin or property making up a large share means its ups and downs move your whole total.'}${crypto_ ? ` Crypto is ${crypto_}% of your investments; its prices swing far more than most funds.` : ''}` });
    }
    return { checks: out, taxYear: ty, isaUsed: isa, isaAllowance: ISA_ALLOWANCE };
}
// What if you put `monthly` in for `years` at a few steady yearly rates (an illustration, not a forecast).
export function whatIf({ monthly = 0, years = 10, start = 0, rates = [2, 5, 7] } = {}) {
    const m = Math.max(0, Math.round(Number(monthly) || 0)); const n = Math.min(60, Math.max(1, Math.round(Number(years) || 10))) * 12; const s = Math.max(0, Math.round(Number(start) || 0));
    return { monthly: m, years: n / 12, start: s, paidIn: s + m * n, rows: rates.map(r => { const i = r / 100 / 12; const fv = i ? s * (1 + i) ** n + m * (((1 + i) ** n - 1) / i) : s + m * n; return { rate: r, value: Math.round(fv) }; }) };
}
