// Finance extras (2.43): Monzo (OAuth, approval, full history, pots, webhooks re-read from the API) and Coinbase (JWT
// keys, ES256 and Ed25519) against stand-ins; plans set aside, net total, quiet hours, low-memory back-off, source
// filter (own process, throwaway root); then on the running server: the live event stream and a 12-month import's
// time and memory.   node /opt/test/finance-extra.mjs   (inside the test box)
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-x-'));
fs.mkdirSync(path.join(tmp, 'root')); fs.mkdirSync(path.join(tmp, 'state'), { mode: 0o700 });
const ymd = t => new Date(t).toISOString().slice(0, 10); const ago = n => Date.now() - n * 864e5;

// ---- Monzo stand-in ----
let approved = false; const hooks = []; const mtx = [];
for (let i = 400; i >= 1; i -= 3) mtx.push({ id: `tx_${String(i).padStart(8, '0')}`, created: new Date(ago(i)).toISOString(), amount: -(500 + i), currency: 'GBP', description: 'TESCO', merchant: { name: 'Tesco' }, category: 'groceries', settled: '2026-01-01', account_id: 'acc_1' });
mtx.push({ id: 'tx_pot00001', created: new Date(ago(2)).toISOString(), amount: -10000, currency: 'GBP', description: 'pot_holiday', metadata: { pot_id: 'pot_holiday' }, category: 'savings', settled: 'x', account_id: 'acc_1' });
mtx.push({ id: 'tx_decl0001', created: new Date(ago(1)).toISOString(), amount: -999, currency: 'GBP', description: 'X', decline_reason: 'INSUFFICIENT_FUNDS', account_id: 'acc_1' });
const monzo = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); let body = ''; for await (const c of req) body += c; const j = (c, v) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (u.pathname === '/oauth2/token') { const f = new URLSearchParams(body); if (f.get('client_secret') !== 'mzsecret') return j(401, { error_description: 'bad client' }); if (f.get('grant_type') === 'authorization_code' && f.get('code') !== 'good-code') return j(401, { error_description: 'bad code' }); return j(200, { access_token: 'mz_access', refresh_token: 'mz_refresh', expires_in: 21600, user_id: 'user_1' }); }
    if (req.headers.authorization !== 'Bearer mz_access') return j(401, {});
    if (!approved) return j(403, { code: 'forbidden.insufficient_permissions' });
    if (u.pathname === '/accounts') return j(200, { accounts: [{ id: 'acc_1', type: 'uk_retail', currency: 'GBP', created: new Date(ago(500)).toISOString(), closed: false }] });
    if (u.pathname === '/balance') return j(200, { balance: 15001, currency: 'GBP' });
    if (u.pathname === '/pots') return j(200, { pots: [{ id: 'pot_holiday', name: 'Holiday', balance: 50000, currency: 'GBP', deleted: false }] });
    if (u.pathname === '/transactions') { const since = u.searchParams.get('since'); let list = mtx; if (/^tx_/.test(since)) { const i = mtx.findIndex(t => t.id === since); list = mtx.slice(i + 1); } else list = mtx.filter(t => t.created >= since); return j(200, { transactions: list.slice(0, 100) }); }
    if (u.pathname.startsWith('/transactions/')) { const t = mtx.find(x => x.id === u.pathname.split('/')[2]); return t ? j(200, { transaction: t }) : j(404, {}); }
    if (u.pathname === '/webhooks' && req.method === 'POST') { const f = new URLSearchParams(body); hooks.push(f.get('url')); return j(200, { webhook: { id: `webhook_${hooks.length}`, account_id: f.get('account_id'), url: f.get('url') } }); }
    if (u.pathname.startsWith('/webhooks/') && req.method === 'DELETE') return j(200, {});
    j(404, {});
});
// ---- Coinbase stand-in (checks the JWT signature with the key it was given) ----
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }); const ed = crypto.generateKeyPairSync('ed25519');
const edSecret = Buffer.concat([ed.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32), ed.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)]).toString('base64');
const b64d = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const coinbase = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); const j = (c, v) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (u.pathname.startsWith('/v2/prices/')) { const pair = u.pathname.split('/')[3]; return j(200, { data: { amount: pair === 'BTC-GBP' ? '60000' : pair === 'SOL-GBP' ? '100' : '1' } }); }
    const tok = String(req.headers.authorization || '').replace(/^Bearer /, ''); const [h, p, sg] = tok.split('.');
    let ok = false; try { const head = JSON.parse(b64d(h)); const pay = JSON.parse(b64d(p)); const data = Buffer.from(`${h}.${p}`);
        ok = head.alg === 'ES256' ? crypto.verify('sha256', data, { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, b64d(sg)) : crypto.verify(null, data, ed.publicKey, b64d(sg));
        ok = ok && pay.iss === 'cdp' && /^GET .+\/api\/v3\/brokerage\/accounts$/.test(pay.uri) && pay.exp > Date.now() / 1000; } catch { ok = false; }
    if (!ok) return j(401, {});
    return j(200, { accounts: [{ currency: 'BTC', available_balance: { value: '0.01', currency: 'BTC' }, hold: { value: '0' } }, { currency: 'SOL', available_balance: { value: '2', currency: 'SOL' }, hold: { value: '0' } }, { currency: 'GBP', available_balance: { value: '12.50', currency: 'GBP' } }, { currency: 'ETH', available_balance: { value: '0' } }], has_next: false });
});
await new Promise(r => monzo.listen(0, '127.0.0.1', r)); await new Promise(r => coinbase.listen(0, '127.0.0.1', r));
process.env.PORTHOLE_MONZO_API = `http://127.0.0.1:${monzo.address().port}`; process.env.PORTHOLE_MONZO_AUTH = 'https://auth.monzo.test';
process.env.PORTHOLE_COINBASE_API = `http://127.0.0.1:${coinbase.address().port}`;
process.env.PORTHOLE_ROOT = path.join(tmp, 'root'); process.env.PORTHOLE_STATE = path.join(tmp, 'state'); process.env.PORTHOLE_FX_API = 'http://127.0.0.1:9';
process.removeAllListeners('warning');

const F = await import('/opt/platopypus/server/lib/finance/index.js');
const S = await import('/opt/platopypus/server/lib/finance/store.js');
await F.setup(); F.setSettings({ configured: true, payday: { type: 'last-working' }, savingObjective: 20000, income: { match: 'demo pay', minAmount: 100000 } });
const notes = []; F.setNotifier((text, o) => notes.push({ text, key: o.key }));

// ---- Monzo ----
let r = (() => { try { return F.monzoStart({ clientId: 'nope', clientSecret: 'x' }, 'https://box.test'); } catch (e) { return e; } })();
check('Monzo needs a real client id', r instanceof Error);
r = F.monzoStart({ clientId: 'oauth2client_abc', clientSecret: 'mzsecret' }, 'https://box.test');
const st = new URL(r.url).searchParams.get('state');
check('connecting sends you to Monzo\'s sign-in with this box as the redirect', r.url.startsWith('https://auth.monzo.test/?') && new URL(r.url).searchParams.get('redirect_uri') === 'https://box.test/oauth/finance-monzo' && st);
r = await F.monzoCallback({ state: 'forged', code: 'good-code' }).catch(e => e);
check('a callback with the wrong state is refused', r instanceof Error && r.status === 400);
r = await F.monzoCallback({ state: st, code: 'good-code' });
check('the sign-in is kept and waits for approval in the Monzo app', r.connected && r.waiting);
check('tokens and the client secret are stored encrypted', !fs.readFileSync(path.join(F.ROOT, '.platopypus', 'sources.json'), 'utf8').match(/mz_access|mz_refresh|mzsecret/));
r = await F.refreshMonzo({ full: true });
check('until approved, Monzo answers "approve in the app"', /approve/i.test(r.error || ''), JSON.stringify(r));
approved = true; r = await F.refreshMonzo({ full: true });
const mz = F.accounts().find(a => a.name === 'Monzo'); const pot = F.accounts().find(a => /Holiday/.test(a.name));
check('after approval the full history loads, page by page', mz && F.transactions({ account: mz.id }).total === mtx.length - 1, JSON.stringify({ r, total: mz && F.transactions({ account: mz.id }).total }));
check('balance and pots come in; a pot is savings', mz.balance === 15001 && pot?.balance === 50000 && pot.kind === 'savings');
check('a move into a pot counts as saving; a declined card is left out', F.transactions({ q: 'pot_holiday' }).items[0]?.kind === 'saving' && !F.transactions({ account: mz.id, q: 'x' }).items.some(t => t.raw === 'X'));
check('a webhook is registered at a secret address', hooks.length === 1 && /^https:\/\/box\.test\/hooks\/finance\/monzo\/[A-Za-z0-9_-]{20,}$/.test(hooks[0]), hooks[0]);
const secret = hooks[0].split('/').pop();
// Morning, so it stays outside a one-day budget's noon-05:00 window whatever time the test runs.
mtx.push({ id: 'tx_live00001', created: new Date(new Date().setUTCHours(9, 0, 0, 0)).toISOString(), amount: -1840, currency: 'GBP', description: 'THE COPPER FOX', merchant: { name: 'The Copper Fox' }, category: 'eating_out', settled: '', account_id: 'acc_1' });
r = await F.monzoHook('wrong-secret-wrong-secret', { type: 'transaction.created', data: { id: 'tx_live00001', account_id: 'acc_1' } }).catch(e => e);
check('a webhook at the wrong address is refused', r instanceof Error && r.status === 404);
r = await F.monzoHook(secret, { type: 'transaction.created', data: { id: 'tx_live00001', account_id: 'acc_1', amount: -999999, description: 'FAKE' } });
const live = F.transactions({ q: 'copper fox' }).items[0];
check('a webhook is re-read from Monzo, never trusted (amount from the API, not the payload)', r.added && live?.amount === -1840 && live.pending, JSON.stringify(live));
r = await F.monzoHook(secret, { type: 'transaction.created', data: { id: 'tx_notthere1', account_id: 'acc_1' } }).catch(e => e);
check('a webhook for a transaction Monzo does not have changes nothing', r instanceof Error || r.ignored);

// ---- Coinbase ----
r = await F.connectInvest('coinbase', { key: 'organizations/o1/apiKeys/k1', secret: ec.privateKey.export({ type: 'sec1', format: 'pem' }) });
const btc = r.holdings.find(h => h.name === 'Bitcoin'); const sol = r.holdings.find(h => h.name === 'SOL');
check('Coinbase with an EC (ES256) key: balances valued in pounds', btc?.value === 60000 && sol?.value === 20000 && r.holdings.some(h => h.kind === 'cash' && h.value === 1250) && !r.holdings.some(h => h.name === 'Ether'), JSON.stringify(r.holdings.map(h => [h.name, h.value])));
r = await F.connectInvest('coinbase', { key: 'organizations/o1/apiKeys/k2', secret: edSecret });
check('…and with an Ed25519 key', r.holdings.some(h => h.name === 'Bitcoin' && h.source === 'coinbase'));
r = await F.connectInvest('coinbase', { key: 'organizations/o1/apiKeys/k3', secret: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'sec1', format: 'pem' }) }).catch(e => e);
check('a key Coinbase does not know is refused', r instanceof Error && r.status === 401);

// ---- plans set aside, net total, forecast ----
const today = ymd(Date.now());
const main = F.addAccount({ name: 'Main', kind: 'current', balance: 100000 });
S.run(`INSERT INTO tx (id, account, source_key, booked, amount, currency, amount_home, fx, raw, merchant, category, cat_by, kind, created) VALUES ('tpay00001', ?, 'k:pay', ?, 170000, 'GBP', 170000, 1, 'DEMO PAY', 'demo pay', 'income', 'person', 'income', ?)`, main.id, ymd(ago(1)), Date.now());
let ov = F.overview(today); const leftBefore = ov.left;
F.addPlan({ kind: 'budget', name: 'Bowling', amount: 3500, start: today, end: today });
F.addPlan({ kind: 'goal', name: 'Lisbon', amount: 80000, monthly: 30000 });
ov = F.overview(today);
check('a confirmed budget is set aside in "left to spend"', ov.budgetsAside === 3500 && ov.plansAside.some(p => p.name === 'Bowling'), JSON.stringify(ov.plansAside));
check('a goal\'s monthly amount beyond the saving objective is set aside too', ov.goalsAside === Math.max(0, 30000 - ov.saveLeft) && ov.goalsAside > 0 && ov.left === leftBefore - 3500 - ov.goalsAside, JSON.stringify({ before: leftBefore, after: ov.left, g: ov.goalsAside }));
check('the overview has a net total and a figure with investments', typeof ov.net === 'number' && ov.netWorth === ov.net + ov.invested && ov.invested > 0, JSON.stringify({ net: ov.net, inv: ov.invested }));
check('the forecast includes what is left of budgets', F.limits(today).forecast.planned === 3500);

// ---- quiet hours ----
const now = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).replace(/^24/, '00');
const plus = (t, m) => { const [h, mm] = t.split(':').map(Number); const x = (h * 60 + mm + m + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
F.setAlerts({ quiet: { from: plus(now, -30), to: plus(now, 30) } });
check('quiet hours are recognised', F.inQuiet());
const n0 = notes.length; F.addLimit({ scope: 'month', amount: 100 });
check('an alert in quiet hours is held, not sent', notes.length === n0 && fs.readFileSync(path.join(F.ROOT, '.platopypus', 'held.json'), 'utf8').includes('limit'), JSON.stringify(notes.slice(n0)));
F.setAlerts({ quiet: null }); F.flushHeld();
check('…and sent as one message when quiet hours end', notes.length === n0 + 1 && /while it was quiet|overnight/.test(notes[notes.length - 1].text), JSON.stringify(notes.slice(n0)));

// ---- low memory, source filter ----
check('the memory check answers', typeof F.memoryTight() === 'boolean');
check('lines can be filtered by where they came from', F.transactions({ source: 'monzo' }).total === F.transactions({ account: mz.id }).total && F.transactions({ source: 'manual' }).total === 0);
await F.disconnectMonzo();
check('disconnecting Monzo removes its sign-in (lines stay)', !F.sourcesView().monzo.connected && F.transactions({ account: mz.id }).total > 0);
monzo.close(); coinbase.close(); fs.rmSync(tmp, { recursive: true, force: true });

// ---- on the running server: the live event stream, and a 12-month import ----
const BASE = 'http://127.0.0.1:7331'; const TOKEN = process.env.TOKEN || process.env.PLATO_TOKEN || process.env.PORTHOLE_TOKEN;
const login = await fetch(`${BASE}/api/login/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify({ token: TOKEN }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const call = async (p, { method = 'GET', body } = {}) => { const x = await fetch(BASE + p, { method, headers: { cookie, 'X-Plato': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: x.status, body: await x.json().catch(() => null) }; };
for (const a of (await call('/api/finance/accounts')).body.accounts.filter(a => /^x12 /.test(a.name))) await call(`/api/finance/accounts/${a.id}/delete`, { method: 'POST', body: { confirm: true } });
const ac = new AbortController(); const events = []; let streamOk = false;
fetch(`${BASE}/api/finance/events`, { headers: { cookie, 'X-Plato': '1' }, signal: ac.signal }).then(async x => { streamOk = x.status === 200 && /event-stream/.test(x.headers.get('content-type') || ''); const rd = x.body.getReader(); for (;;) { const { value, done } = await rd.read(); if (done) break; events.push(new TextDecoder().decode(value)); } }).catch(() => {});
await new Promise(ok => setTimeout(ok, 500));
const pid = fs.readdirSync('/proc').filter(d => /^\d+$/.test(d) && Number(d) !== process.pid).find(d => { try { const c = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0'); return /node$/.test(c[0]) && c.includes('server.js'); } catch { return false; } });
const rss = () => { try { return Number(fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024; } catch { return null; } };
const rss0 = rss();
const merchants = ['TESCO STORES', 'SAINSBURYS', 'PRET A MANGER', 'TFL TRAVEL', 'AMAZON.CO.UK', 'NETFLIX.COM', 'THE COPPER FOX', 'UBER', 'COSTA COFFEE', 'BOOTS'];
const csv = n => { const L = ['Date,Description,Amount,Balance']; let b = 5000; for (let d = 365; d >= 1; d--) for (let k = 0; k < n; k++) { const amt = -(3 + ((d * 7 + k * 13) % 60)) - 0.25; b += amt; const t = new Date(ago(d)); L.push(`${String(t.getUTCDate()).padStart(2, '0')}/${String(t.getUTCMonth() + 1).padStart(2, '0')}/${t.getUTCFullYear()},${merchants[(d + k) % merchants.length]} ${k},${amt.toFixed(2)},${b.toFixed(2)}`); } return L.join('\n'); };
const a1 = (await call('/api/finance/accounts', { method: 'POST', body: { name: 'x12 current', kind: 'current' } })).body;
const a2 = (await call('/api/finance/accounts', { method: 'POST', body: { name: 'x12 card', kind: 'credit' } })).body;
const t0 = Date.now();
const i1 = await call('/api/finance/import', { method: 'POST', body: { account: a1.id, name: 'y.csv', text: csv(6) } });
const i2 = await call('/api/finance/import', { method: 'POST', body: { account: a2.id, name: 'y2.csv', text: csv(3) } });
const secs = (Date.now() - t0) / 1000; const rss1 = rss();
check(`a 12-month import for two accounts (${(i1.body?.added || 0) + (i2.body?.added || 0)} lines) takes under a minute (${secs.toFixed(1)} s)`, i1.body?.added === 365 * 6 && i2.body?.added === 365 * 3 && secs < 60, JSON.stringify({ i1: i1.body, i2: i2.body }));
check(`…with the server under 150 MB more memory (${rss0 && rss1 ? `${Math.round(rss0)} → ${Math.round(rss1)} MB` : 'not measured'})`, rss0 === null || (rss1 - rss0) < 150, `${rss0} → ${rss1}`);
const again = await call('/api/finance/import', { method: 'POST', body: { account: a1.id, name: 'y.csv', text: csv(6) } });
check('…and importing it again adds nothing', again.body?.added === 0 && again.body?.skipped === 365 * 6);
await new Promise(ok => setTimeout(ok, 1500));
check('the Finance page\'s event stream says something changed', streamOk && events.join('').includes('event: changed'), JSON.stringify({ streamOk, events }));
ac.abort();
for (const a of [a1, a2]) await call(`/api/finance/accounts/${a.id}/delete`, { method: 'POST', body: { confirm: true } });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
