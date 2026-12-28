// A Google Sheet as a source: for bank-feed services that write your transactions into your own sheet (one tab per
// account; columns like Date, Description, Money Out, Money In, Balance), or a sheet you keep yourself.
// Read-only, with a Google service account: you share the sheet with the service account's address (Viewer), and its
// key (JSON) is kept encrypted on the box like other source keys. No Google sign-in and no browser step.
import crypto from 'node:crypto';

export const API = (process.env.PORTHOLE_SHEETS_API || 'https://sheets.googleapis.com').replace(/\/$/, '');
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const b64u = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

export function parseKey(text) {
    let j; try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch { throw httpError(400, 'Paste the service account key file (JSON) from Google Cloud.'); }
    if (j?.type !== 'service_account' || !j.client_email || !j.private_key) throw httpError(400, 'That is not a service account key (it needs client_email and private_key).');
    try { crypto.createPrivateKey(j.private_key); } catch { throw httpError(400, 'The key file\'s private_key could not be read.'); }
    return { client_email: String(j.client_email), private_key: String(j.private_key), token_uri: String(j.token_uri || 'https://oauth2.googleapis.com/token') };
}
// Spreadsheet id from a link or the id itself.
export function sheetId(v) { const s = String(v || '').trim(); const m = s.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/) || s.match(/^([A-Za-z0-9_-]{20,})$/); if (!m) throw httpError(400, 'Paste the sheet\'s link (or its id).'); return m[1]; }

const tokens = new Map();
async function token(sa) {
    const hit = tokens.get(sa.client_email); if (hit && hit.exp > Date.now() + 60_000) return hit.token;
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64u(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: sa.token_uri, iat: now, exp: now + 3600 }))}`;
    const jwt = `${unsigned}.${b64u(crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key))}`;
    const r = await fetch(sa.token_uri, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }), signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw httpError(401, 'Google refused the service account key (is it still active?).');
    const j = await r.json(); tokens.set(sa.client_email, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 }); return j.access_token;
}
async function get(sa, p) {
    const r = await fetch(API + p, { headers: { Authorization: `Bearer ${await token(sa)}` }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 403 || r.status === 404) throw httpError(403, `The sheet is not shared with ${sa.client_email} (share it as Viewer), or the link is wrong.`);
    if (!r.ok) throw httpError(502, `Google Sheets answered ${r.status}.`);
    return r.json();
}
export async function tabs(sa, id) { const j = await get(sa, `/v4/spreadsheets/${id}?fields=sheets.properties(title,sheetId)`); return (j.sheets || []).map(s => s.properties.title); }
export async function rows(sa, id, tab) { const j = await get(sa, `/v4/spreadsheets/${id}/values/${encodeURIComponent(`'${tab.replace(/'/g, "''")}'`)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`); return (j.values || []).map(r => r.map(c => String(c ?? '').trim())); }
