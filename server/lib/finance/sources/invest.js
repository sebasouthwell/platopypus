// Investment sources, read-only keys only.
//   Trading 212 (Invest and Stocks ISA): an API key and secret (HTTP Basic). Summary at most every 5 s, positions every
//                1 s (their limits). Make the key with only the account and portfolio scopes.
//   Kraken:      an API key with only "Query Funds". Balances are valued at Kraken's public prices in pounds.
// Nothing here can place an order, move or withdraw: the clients only call the read endpoints listed below.
import crypto from 'node:crypto';

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const T212 = env => (process.env.PORTHOLE_T212_API || (env === 'demo' ? 'https://demo.trading212.com' : 'https://live.trading212.com')).replace(/\/$/, '');
const KRAKEN = () => (process.env.PORTHOLE_KRAKEN_API || 'https://api.kraken.com').replace(/\/$/, '');
const minor = v => Math.round(Number(v || 0) * 100);

// ---------- Trading 212 ----------
let t212Last = 0;
async function t212(cfg, p) {
    const wait = t212Last + 5200 - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait)); t212Last = Date.now();
    const auth = cfg.secret ? `Basic ${Buffer.from(`${cfg.key}:${cfg.secret}`).toString('base64')}` : cfg.key;
    const r = await fetch(`${T212(cfg.env)}${p}`, { headers: { Authorization: auth, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 401 || r.status === 403) throw httpError(401, 'Trading 212 refused the key (check the key and secret, and that it has the account and portfolio scopes).');
    if (r.status === 429) throw httpError(429, 'Trading 212 says to slow down; Finance tries again later.');
    if (!r.ok) throw httpError(502, `Trading 212 answered ${r.status}.`);
    return r.json();
}
// → { currency, cash, value, cost, holdings: [{ ref, name, ticker, kind, quantity, value, cost, currency }] } (minor units)
export async function trading212(cfg) {
    const s = await t212(cfg, '/api/v0/equity/account/summary');
    const pos = await t212(cfg, '/api/v0/equity/positions');
    const currency = String(s.currency || 'GBP').toUpperCase();
    const holdings = (Array.isArray(pos) ? pos : []).map(p => ({
        ref: `t212:${p.instrument?.ticker || p.instrument?.isin || p.instrument?.name}`, name: p.instrument?.name || p.instrument?.ticker || 'Holding', ticker: p.instrument?.ticker || null,
        kind: /ETF|FUND|INDEX|TRACKER/i.test(`${p.instrument?.name} ${p.instrument?.ticker}`) ? 'fund' : 'stock', quantity: Number(p.quantity) || 0,
        value: minor(p.walletImpact?.currentValue), cost: minor(p.walletImpact?.totalCost), currency: String(p.walletImpact?.currency || currency).toUpperCase(),
    }));
    const cash = minor(s.cash?.availableToTrade) + minor(s.cash?.inPies) + minor(s.cash?.reservedForOrders);
    if (cash) holdings.push({ ref: 't212:cash', name: 'Cash', ticker: null, kind: 'cash', quantity: null, value: cash, cost: cash, currency });
    return { currency, holdings, value: holdings.reduce((a, h) => a + h.value, 0), cost: holdings.reduce((a, h) => a + h.cost, 0) };
}

// ---------- Kraken ----------
let nonceBase = Date.now() * 1000;
async function krakenPrivate(cfg, p, params = {}) {
    const nonce = String(++nonceBase); const body = new URLSearchParams({ nonce, ...params }).toString();
    let secret; try { secret = Buffer.from(cfg.secret, 'base64'); } catch { throw httpError(400, 'The Kraken private key is not valid.'); }
    const sign = crypto.createHmac('sha512', secret).update(p).update(crypto.createHash('sha256').update(nonce + body).digest()).digest('base64');
    const r = await fetch(`${KRAKEN()}${p}`, { method: 'POST', headers: { 'API-Key': cfg.key, 'API-Sign': sign, 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(20_000) });
    const j = await r.json().catch(() => ({})); if ((j.error || []).length) { const msg = j.error.join(', '); throw httpError(/Invalid key|Permission denied|Invalid signature/i.test(msg) ? 401 : 502, `Kraken: ${msg}.`); }
    return j.result || {};
}
async function krakenPublic(p) { const r = await fetch(`${KRAKEN()}${p}`, { signal: AbortSignal.timeout(20_000) }); const j = await r.json().catch(() => ({})); if ((j.error || []).length) throw httpError(502, `Kraken: ${j.error.join(', ')}.`); return j.result || {}; }
const FIAT = { ZGBP: 'GBP', GBP: 'GBP', ZEUR: 'EUR', EUR: 'EUR', ZUSD: 'USD', USD: 'USD' };
export async function kraken(cfg, home = 'GBP') {
    const bal = await krakenPrivate(cfg, '/0/private/Balance');
    const assets = await krakenPublic('/0/public/Assets');
    const holdings = [];
    for (const [code, amt] of Object.entries(bal)) {
        const q = Number(amt); if (!(q > 0)) continue;
        const base = code.replace(/\.(S|M|F|B|P)$/, ''); const alt = assets[base]?.altname || base.replace(/^[XZ](?=[A-Z]{3}$)/, '');
        let value = null;
        if (FIAT[base] === home) value = Math.round(q * 100);
        else {
            try { const t = await krakenPublic(`/0/public/Ticker?pair=${encodeURIComponent(`${alt}${home}`)}`); const k = Object.keys(t)[0]; const last = Number(t[k]?.c?.[0]); if (last > 0) value = Math.round(q * last * 100); } catch { /* no pound market */ }
        }
        holdings.push({ ref: `kraken:${base}`, name: alt === 'XBT' ? 'Bitcoin' : alt === 'ETH' ? 'Ether' : alt, ticker: alt, kind: FIAT[base] ? 'cash' : 'crypto', quantity: q, value: value ?? 0, cost: null, currency: home, unpriced: value === null });
    }
    return { currency: home, holdings, value: holdings.reduce((a, h) => a + (h.value || 0), 0), cost: null };
}
