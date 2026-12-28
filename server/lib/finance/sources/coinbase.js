// Coinbase: a CDP API key with view (read) permission only. Each request carries a short-lived JWT signed with the
// key's private key (ECDSA P-256 "ES256", or Ed25519 for newer keys). Balances are valued at Coinbase's public spot
// prices in pounds. Only GET endpoints are called; the key can't trade or move anything if made view-only.
import crypto from 'node:crypto';

export const API = (process.env.PORTHOLE_COINBASE_API || 'https://api.coinbase.com').replace(/\/$/, '');
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

// The key as Coinbase gives it: a PEM EC key, or a base64 Ed25519 secret (64 bytes: seed then public key).
export function privateKey(secret) {
    const s = String(secret || '').replace(/\\n/g, '\n').trim();
    if (s.includes('BEGIN')) { try { return { key: crypto.createPrivateKey(s), alg: 'ES256' }; } catch { throw httpError(400, 'The Coinbase private key could not be read.'); } }
    const raw = Buffer.from(s, 'base64'); if (raw.length !== 64 && raw.length !== 32) throw httpError(400, 'Paste the private key exactly as Coinbase shows it.');
    const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw.subarray(0, 32)]);
    try { return { key: crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }), alg: 'EdDSA' }; } catch { throw httpError(400, 'The Coinbase private key could not be read.'); }
}
function jwt(name, pk, method, path) {
    const host = new URL(API).host; const now = Math.floor(Date.now() / 1000);
    const head = b64u(JSON.stringify({ alg: pk.alg, kid: name, nonce: crypto.randomBytes(16).toString('hex'), typ: 'JWT' }));
    const body = b64u(JSON.stringify({ sub: name, iss: 'cdp', nbf: now, exp: now + 120, uri: `${method} ${host}${path}` }));
    const data = Buffer.from(`${head}.${body}`);
    const sig = pk.alg === 'ES256' ? crypto.sign('sha256', data, { key: pk.key, dsaEncoding: 'ieee-p1363' }) : crypto.sign(null, data, pk.key);
    return `${head}.${body}.${b64u(sig)}`;
}
async function get(cfg, path) {
    const pk = privateKey(cfg.secret);
    const r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${jwt(cfg.key, pk, 'GET', path.split('?')[0])}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 401 || r.status === 403) throw httpError(401, 'Coinbase refused the key (check its name and private key, and that it has view permission).');
    if (r.status === 429) throw httpError(429, 'Coinbase says to slow down; Finance tries again later.');
    if (!r.ok) throw httpError(502, `Coinbase answered ${r.status}.`);
    return r.json();
}
async function spot(ccy, home) { try { const r = await fetch(`${API}/v2/prices/${encodeURIComponent(ccy)}-${encodeURIComponent(home)}/spot`, { signal: AbortSignal.timeout(15_000) }); if (!r.ok) return null; const j = await r.json(); const n = Number(j?.data?.amount); return n > 0 ? n : null; } catch { return null; } }
const FIAT = new Set(['GBP', 'EUR', 'USD']);
export async function balances(cfg, home = 'GBP') {
    const out = []; let cursor = ''; let pages = 0;
    do {
        const j = await get(cfg, `/api/v3/brokerage/accounts?limit=250${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        for (const a of j.accounts || []) {
            const q = Number(a.available_balance?.value || 0) + Number(a.hold?.value || 0); if (!(q > 0)) continue;
            const ccy = String(a.currency || a.available_balance?.currency || '').toUpperCase(); if (!ccy) continue;
            const price = ccy === home ? 1 : await spot(ccy, home);
            out.push({ ref: `coinbase:${ccy}`, name: ccy === 'BTC' ? 'Bitcoin' : ccy === 'ETH' ? 'Ether' : ccy, ticker: ccy, kind: FIAT.has(ccy) ? 'cash' : 'crypto', quantity: q, value: price ? Math.round(q * price * 100) : 0, cost: null, currency: home, unpriced: !price });
        }
        cursor = j.has_next ? j.cursor : ''; pages++;
    } while (cursor && pages < 10);
    return { currency: home, holdings: out, value: out.reduce((a, h) => a + h.value, 0), cost: null };
}
