// Exchange rates: daily reference rates (European Central Bank, through the free Frankfurter service; no key, no
// personal data in the request). Kept per day in the ledger, so a line converts at its own day's rate. Weekends and
// holidays use the last published rate before them.
import * as S from './store.js';

const API = (process.env.PORTHOLE_FX_API || 'https://api.frankfurter.app').replace(/\/$/, '');
const pending = new Map();
const ymd = d => d.toISOString().slice(0, 10);

// Rate to convert 1 unit of `ccy` into `home` on `day`, from the ledger (or null when not known yet).
export function cached(ccy, home, day) {
    if (ccy === home) return 1;
    return S.get('SELECT rate FROM fx WHERE ccy = ? AND home = ? AND day <= ? ORDER BY day DESC LIMIT 1', ccy, home, day)?.rate ?? null;
}
// Fetch and store the rates for a range (one request per currency pair for the whole range).
export async function load(ccy, home, from, to = ymd(new Date())) {
    if (ccy === home) return 0;
    const k = `${ccy}>${home}:${from}:${to}`; if (pending.has(k)) return pending.get(k);
    const p = (async () => {
        const start = ymd(new Date(Date.parse(from + 'T00:00:00Z') - 7 * 864e5));   // cover a weekend before `from`
        const r = await fetch(`${API}/${start}..${to}?from=${encodeURIComponent(ccy)}&to=${encodeURIComponent(home)}`, { signal: AbortSignal.timeout(15_000) });
        if (!r.ok) throw new Error(`Rates for ${ccy} could not be fetched (${r.status}).`);
        const j = await r.json(); let n = 0;
        S.tx(() => { for (const [day, v] of Object.entries(j.rates || {})) { const rate = Number(v?.[home]); if (rate > 0) { S.run('INSERT OR REPLACE INTO fx (day, ccy, home, rate) VALUES (?, ?, ?, ?)', day, ccy, home, rate); n++; } } });
        return n;
    })().finally(() => pending.delete(k));
    pending.set(k, p); return p;
}
// Convert every line in a foreign currency that has no rate yet. Returns how many were converted.
export async function convertPending(home) {
    const need = S.all('SELECT currency, MIN(booked) a, MAX(booked) b FROM tx WHERE currency != ? AND fx IS NULL GROUP BY currency', home);
    let n = 0;
    for (const g of need) {
        try { await load(g.currency, home, g.a, ymd(new Date())); } catch { /* offline: the nearest known rate below, for now */ }
        const rows = S.all('SELECT id, amount, booked FROM tx WHERE currency = ? AND fx IS NULL', g.currency);
        S.tx(() => { for (const t of rows) {
            const rate = cached(g.currency, home, t.booked);
            if (rate) { S.run('UPDATE tx SET amount_home = ?, fx = ? WHERE id = ?', Math.round(t.amount * rate), rate, t.id); n++; continue; }
            // No rate for that day yet: the nearest known rate is far closer than counting it one to one. The line stays
            // pending (fx empty), so its own day's rate replaces this once it can be fetched.
            const near = S.get('SELECT rate FROM fx WHERE ccy = ? AND home = ? ORDER BY ABS(julianday(day) - julianday(?)) LIMIT 1', g.currency, home, t.booked)?.rate;
            if (near) S.run('UPDATE tx SET amount_home = ? WHERE id = ?', Math.round(t.amount * near), t.id);
        } });
    }
    return n;
}
// A balance in another currency, in home currency at today's (latest) rate.
export function toHome(minor, ccy, home) { if (minor === null || minor === undefined) return null; const r = cached(ccy, home, ymd(new Date())); return r ? Math.round(minor * r) : null; }
