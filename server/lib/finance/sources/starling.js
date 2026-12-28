// Starling Bank, with a personal access token (read-only scopes) and V2 webhooks.
//
// Connect: the token (encrypted with the box's Vault key, kept in the Finance folder, readable only by the service;
// never in a shell's environment) lists the accounts (GBP, EUR …); each becomes a Finance account, and Spaces show as
// savings accounts with their balance. Backfill: per account, transactions-between in one-year windows (Starling's
// limit), newest first, with a checkpoint after each window. Personal tokens get 5 requests a second and 1000 a day,
// so Finance spends at most 600 a day and keeps the rest for webhooks' catch-up and you.
// Webhooks: Starling signs each notification with SHA512withRSA (header X-Hook-Signature, base64) using a key pair it
// made when you created the webhook; you paste its public key here. Unsigned, badly signed, repeated or oversized
// notifications are refused. Feed items are upserted by their id, so a pending line that settles is updated, not doubled.
import crypto from 'node:crypto';

export const API = (process.env.PORTHOLE_STARLING_API || 'https://api.starlingbank.com').replace(/\/$/, '');
const DAY_BUDGET = 600;
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

// ---------- calls (throttled: 4 a second, counted per day) ----------
let last = 0; const used = { day: '', n: 0 };
export const usedToday = () => (used.day === new Date().toISOString().slice(0, 10) ? used.n : 0);
export async function call(token, p, { budget = true } = {}) {
    const day = new Date().toISOString().slice(0, 10); if (used.day !== day) { used.day = day; used.n = 0; }
    if (budget && used.n >= DAY_BUDGET) throw httpError(429, 'Starling allows 1000 calls a day for a personal token; Finance has used its share today and carries on tomorrow.');
    const wait = last + 250 - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait)); last = Date.now();
    used.n++;
    const r = await fetch(API + p, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'PlatOpypus-Finance' }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 401 || r.status === 403) throw httpError(401, 'Starling refused the token (revoked, or missing a read scope: it needs account:read, balance:read, transaction:read and space:read).');
    if (r.status === 429) throw httpError(429, 'Starling says to slow down; Finance tries again later.');
    if (!r.ok) throw httpError(502, `Starling answered ${r.status}.`);
    return r.json();
}

// ---------- shapes ----------
export const accountsOf = j => (j.accounts || []).map(a => ({ uid: a.accountUid, category: a.defaultCategory, currency: a.currency, name: a.name || (a.accountType === 'PRIMARY' ? 'Starling' : 'Starling account'), type: a.accountType, created: a.createdAt }));
export const balanceOf = j => j?.effectiveBalance?.minorUnits ?? j?.totalEffectiveBalance?.minorUnits ?? j?.clearedBalance?.minorUnits ?? null;
export const spacesOf = j => [...(j.savingsGoals || []).map(g => ({ uid: g.savingsGoalUid, name: g.name, kind: 'savings', balance: g.totalSaved?.minorUnits ?? null, currency: g.totalSaved?.currency, state: g.state })), ...(j.spendingSpaces || []).map(s => ({ uid: s.spaceUid, name: s.name, kind: 'current', balance: s.balance?.minorUnits ?? null, currency: s.balance?.currency, state: s.state }))];
const SKIP = new Set(['DECLINED', 'UPCOMING', 'UPCOMING_CANCELLED', 'ACCOUNT_CHECK', 'REVERSED']);
const londonParts = iso => { const d = new Date(iso); if (Number.isNaN(d.getTime())) return null; const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d); const g = t => f.find(x => x.type === t)?.value; return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}` }; };
// Starling's own spending category, used only as a hint when nothing better places a line.
export const HINT = { GROCERIES: 'groceries', EATING_OUT: 'eating-out', TRANSPORT: 'transport', TRAVEL: 'travel', BILLS_AND_SERVICES: 'bills', SHOPPING: 'shopping', ENTERTAINMENT: 'entertainment', LIFESTYLE: 'entertainment', HOLIDAYS: 'travel', GIFTS: 'gifts', CHARITY: 'gifts', HOME: 'housing', PERSONAL_CARE: 'personal', HEALTH: 'health', FITNESS: 'health', CASH: 'cash', EDUCATION: 'education', SAVING: 'saving', INVESTMENTS: 'investing', PAYMENTS: null, INCOME: null, NONE: null, GENERAL: null, OTHER: null };
// A feed item → a statement row (or { skip: true } for lines that never moved money).
export function rowOf(f) {
    if (!f || !f.feedItemUid) return null;
    if (SKIP.has(f.status)) return { skip: true, key: `starling:${f.feedItemUid}` };
    const when = londonParts(f.transactionTime || f.settlementTime || f.updatedAt); if (!when) return null;
    const minor = Number(f.amount?.minorUnits ?? 0); const sign = f.direction === 'OUT' ? -1 : 1;
    const raw = [f.counterPartyName, f.reference && f.reference !== f.counterPartyName ? f.reference : null].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 300) || f.source || 'Starling';
    // Moves between the main balance and a Space: to a savings goal is saving; a spending Space is a transfer.
    const toSpace = f.source === 'INTERNAL_TRANSFER' || f.counterPartyType === 'CATEGORY';
    return {
        key: `starling:${f.feedItemUid}`, date: when.date, time: when.time, amount: sign * minor, currency: f.amount?.currency || null, raw,
        pending: f.status === 'PENDING' ? 1 : 0, country: /^[A-Z]{2}$/.test(f.country || '') ? f.country : null, hint: HINT[f.spendingCategory] ?? null, source: f.source, space: toSpace ? { uid: f.counterPartyUid || null, name: f.counterPartyName || null } : null,
        foreign: f.sourceAmount && f.sourceAmount.currency !== f.amount?.currency ? { amount: sign * Number(f.sourceAmount.minorUnits), currency: f.sourceAmount.currency } : null,
        directDebit: f.source === 'DIRECT_DEBIT' || f.source === 'SEPA_DIRECT_DEBIT', standingOrder: f.source === 'FASTER_PAYMENTS_OUT' && /standing/i.test(f.sourceSubType || ''),
    };
}

// ---------- webhooks ----------
export function publicKey(text) {
    const s = String(text || '').trim(); if (!s) throw httpError(400, 'Paste the webhook\'s public key from Starling\'s Developer Portal.');
    const pem = s.includes('BEGIN') ? s : `-----BEGIN PUBLIC KEY-----\n${s.replace(/\s+/g, '').match(/.{1,64}/g).join('\n')}\n-----END PUBLIC KEY-----\n`;
    try { const k = crypto.createPublicKey(pem); if (k.asymmetricKeyType !== 'rsa') throw new Error('not rsa'); return k.export({ type: 'spki', format: 'pem' }); } catch { throw httpError(400, 'That does not look like Starling\'s webhook public key (an RSA public key).'); }
}
export function verify(pem, raw, signature) {
    if (!pem || !signature) return false;
    try { return crypto.verify('sha512', raw, pem, Buffer.from(String(signature), 'base64')); } catch { return false; }
}
