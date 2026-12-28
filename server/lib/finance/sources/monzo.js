// Monzo, for personal use: your own OAuth client from developers.monzo.com (confidential, so it gets refresh tokens).
// Connect: Finance sends you to Monzo's sign-in (an email link), Monzo sends you back to the box, and you approve the
// access in the Monzo app (Strong Customer Authentication). Monzo gives full history only in the first five minutes
// after that approval, then the last 90 days, so Finance loads everything straight away and keeps it.
// Webhooks: Monzo does not sign them, so a webhook is only a nudge: Finance takes the transaction id from it and reads
// that transaction from Monzo itself with its own token. The webhook address has a long random part, and a
// notification for an account or transaction Finance can't read with its token changes nothing.
export const API = (process.env.PORTHOLE_MONZO_API || 'https://api.monzo.com').replace(/\/$/, '');
export const AUTH = (process.env.PORTHOLE_MONZO_AUTH || 'https://auth.monzo.com').replace(/\/$/, '');
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

export function authorizeUrl({ clientId, redirect, state }) {
    return `${AUTH}/?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', state })}`;
}
async function token(form) {
    const r = await fetch(`${API}/oauth2/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form), signal: AbortSignal.timeout(20_000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw httpError(401, `Monzo refused (${j.error_description || j.message || r.status}).`);
    return { access: j.access_token, refresh: j.refresh_token || null, expires: Date.now() + (Number(j.expires_in) || 21600) * 1000, user: j.user_id || null };
}
export const exchange = ({ clientId, clientSecret, redirect, code }) => token({ grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, code });
export const refresh = ({ clientId, clientSecret, refreshToken }) => token({ grant_type: 'refresh_token', client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken });
export async function call(access, p, { method = 'GET', form = null } = {}) {
    const r = await fetch(`${API}${p}`, { method, headers: { Authorization: `Bearer ${access}`, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams(form) : undefined, signal: AbortSignal.timeout(20_000) });
    if (r.status === 401) throw httpError(401, 'Monzo: the sign-in has expired; connect again.');
    if (r.status === 403) throw httpError(403, 'Monzo: approve the access in the Monzo app (it asks once after connecting), then try again.');
    if (r.status === 429) throw httpError(429, 'Monzo says to slow down; Finance tries again later.');
    if (!r.ok) throw httpError(502, `Monzo answered ${r.status}.`);
    return r.status === 204 ? {} : r.json();
}
const londonParts = iso => { const d = new Date(iso); if (Number.isNaN(d.getTime())) return null; const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d); const g = t => f.find(x => x.type === t)?.value; return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}` }; };
// Monzo's own categories, as a hint only.
export const HINT = { groceries: 'groceries', eating_out: 'eating-out', transport: 'transport', bills: 'bills', shopping: 'shopping', entertainment: 'entertainment', holidays: 'travel', personal_care: 'personal', family: null, charity: 'gifts', gifts: 'gifts', cash: 'cash', expenses: null, general: null, savings: 'saving', finances: 'fees', income: null, transfers: null };
// A Monzo transaction → a statement row (or { skip } for a declined one).
export function rowOf(t) {
    if (!t?.id) return null;
    if (t.decline_reason) return { skip: true, key: `monzo:${t.id}` };
    const when = londonParts(t.created); if (!when) return null;
    const name = t.merchant?.name || t.counterparty?.name || t.description || 'Monzo';
    const pot = t.metadata?.pot_id || (/^pot_/.test(t.description || '') ? t.description : null);
    return {
        key: `monzo:${t.id}`, date: when.date, time: when.time, amount: Number(t.amount) || 0, currency: t.currency || 'GBP',
        raw: [name, t.notes].filter(Boolean).join(' ').slice(0, 300), pending: t.settled ? 0 : 1, hint: HINT[t.category] ?? null,
        country: t.merchant?.address?.country && /^[A-Z]{2,3}$/.test(t.merchant.address.country) ? t.merchant.address.country.slice(0, 2) : null,
        space: pot ? { uid: pot, name: 'Pot' } : null,
    };
}
