// Shortcuts for the whole box, and Finance's two Shortcut actions (2.41): recipes and their scoped tokens, Apple Pay
// taps and "how much left?", tap ↔ bank line merging, box status, the designer's tools, the app's Finance surfaces.
// Against the running server (inside the test box):   node /opt/test/finance-phase4.mjs
import { spawnSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:7331';
const TOKEN = process.env.TOKEN || process.env.PLATO_TOKEN || process.env.PORTHOLE_TOKEN;
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const login = await fetch(`${BASE}/api/login/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify({ token: TOKEN }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const call = async (p, { method = 'GET', body } = {}) => { const r = await fetch(BASE + p, { method, headers: { cookie, 'X-Plato': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
const hook = async (key, { method = 'POST', token = null, body = null, accept = null, query = '' } = {}) => { const r = await fetch(`${BASE}/hooks/shortcut/${key}${query}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(accept ? { Accept: accept } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* text */ } return { status: r.status, text: t, body: j }; };

await call('/api/addons/finance/add', { method: 'POST' });
let r = await call('/api/finance'); if (r.body?.needSetup) await call('/api/finance/setup', { method: 'POST', body: { payday: { type: 'last-working' } } });
for (const a of (await call('/api/finance/accounts')).body.accounts.filter(a => /^p4 /.test(a.name) || a.name === 'Apple Pay taps')) await call(`/api/finance/accounts/${a.id}/delete`, { method: 'POST', body: { confirm: true } });
for (const x of (await call('/api/shortcuts')).body.recipes.filter(x => /^p4 /.test(x.title))) await call(`/api/shortcuts/${x.id}/delete`, { method: 'POST', body: {} });

// ---- the registry and recipes ----
const sv = (await call('/api/shortcuts')).body;
const keys = sv.actions.map(a => a.key);
check('apps register their Shortcut actions (finance, box, tasks)', ['finance.tap', 'finance.left', 'box.status', 'tasks.start', 'tasks.result'].every(k => keys.includes(k)), keys.join(','));
r = await call('/api/shortcuts', { method: 'POST', body: { title: 'p4 taps', trigger: { kind: 'wallet', detail: 'Curve' }, calls: [{ action: 'finance.tap' }] } });
const tapTok = r.body?.token; const tapId = r.body?.recipe?.id;
check('creating a Shortcut gives its token once, with the steps', r.status === 201 && /^sc_/.test(tapTok || '') && r.body.steps.some(s => s.includes(tapTok)) && r.body.steps.some(s => /Wallet/.test(s)), JSON.stringify(r.body).slice(0, 300));
check('…and the steps for a Wallet trigger fill in Merchant, Amount and Card', r.body.steps.some(s => /merchant<\/code> = Shortcut Input → Merchant/.test(s) && /Card or Pass/.test(s)));
const list = (await call('/api/shortcuts')).body;
check('the list never shows a token again', !JSON.stringify(list).includes(tapTok) && list.recipes.find(x => x.id === tapId)?.steps.some(s => s.includes('&lt;your token&gt;')));
r = await call('/api/shortcuts', { method: 'POST', body: { title: 'p4 bad', calls: [{ action: 'finance.pay-someone' }] } });
check('a Shortcut can only use actions that exist', r.status === 400, JSON.stringify(r.body));
r = await call('/api/shortcuts', { method: 'POST', body: { title: 'p4 left', trigger: { kind: 'button' }, calls: [{ action: 'finance.left' }, { action: 'box.status' }], ending: 'show' } });
const leftTok = r.body?.token; const leftId = r.body?.recipe?.id;

// ---- tokens are scoped ----
r = await hook('finance.tap', { body: { merchant: 'X', amount: '£1.00', card: 'Curve' } });
check('no token: refused', r.status === 401, r.status);
r = await hook('finance.tap', { token: 'sc_' + 'x'.repeat(32), body: { merchant: 'X', amount: '£1.00', card: 'Curve' } });
check('a wrong token: refused', r.status === 401, r.status);
r = await hook('finance.left', { method: 'GET', token: tapTok });
check('a token cannot call an action its Shortcut was not made for', r.status === 403, r.status);
r = await hook('tasks.start', { token: leftTok, body: { prompt: 'do something' } });
check('…not even another app\'s', r.status === 403, r.status);
r = await fetch(`${BASE}/api/finance`, { headers: { Authorization: `Bearer ${tapTok}` } });
check('a Shortcut token is not a sign-in', r.status === 401 || r.status === 403, r.status);

// ---- Finance taps ----
r = await hook('finance.tap', { token: tapTok, body: { merchant: 'The Copper Fox', amount: '£18.40', card: 'Curve' }, accept: 'application/json' });
const lineId = r.body?.data?.id;
check('a tap is logged', r.status === 200 && lineId, r.text);
await new Promise(ok => setTimeout(ok, 600));
const tx = (await call(`/api/finance/tx/${lineId}`)).body;
check('…as a pending line with its time and card', tx.amount === -1840 && tx.pending && /\d\d:\d\d/.test(tx.time || '') && /Curve/.test(tx.note || ''), JSON.stringify(tx));
r = await hook('finance.tap', { token: tapTok, body: { merchant: 'Pastelaria', amount: '19,00 €', card: 'Starling EUR' }, accept: 'application/json' });
const eur = (await call(`/api/finance/tx/${r.body?.data?.id}`)).body;
check('"19,00 €" is read as 19 euros', eur.amount === -1900 && eur.currency === 'EUR', JSON.stringify(eur));
r = await hook('finance.tap', { token: tapTok, body: { merchant: 'Nothing', amount: 'free', card: 'Curve' } });
check('a tap with no amount is refused', r.status === 400);
r = await hook('finance.left', { method: 'GET', token: leftTok });
check('"how much left?" answers in one line of text', r.status === 200 && /(left until payday|since payday)/.test(r.text) && !r.body, r.text);
r = await hook('box.status', { method: 'GET', token: leftTok });
check('one Shortcut can call two actions (box status too)', r.status === 200 && /shells? open/.test(r.text), r.text);
check('the list says when each Shortcut was last used', (await call('/api/shortcuts')).body.recipes.find(x => x.id === leftId)?.uses >= 2);

// ---- the bank's own line arrives later: the tap folds into it ----
await call(`/api/finance/tx/${lineId}/tags`, { method: 'POST', body: { tags: '#with-sam' } });
check('the card is in Finance\'s cards seen', (await call('/api/finance/shortcut')).body.seen.includes('Curve'));
const san = (await call('/api/finance/accounts', { method: 'POST', body: { name: 'p4 Santander', kind: 'current' } })).body;
await call('/api/finance/shortcut/cards', { method: 'POST', body: { cards: { Curve: 'any' } } });
const today = new Date(); const d = `${String(today.getUTCDate()).padStart(2, '0')}/${String(today.getUTCMonth() + 1).padStart(2, '0')}/${today.getUTCFullYear()}`;
await call('/api/finance/import', { method: 'POST', body: { account: san.id, name: 'p4.csv', text: `Date,Description,Amount\n${d},CRV*THE COPPER FOX,-18.40\n` } });
await new Promise(ok => setTimeout(ok, 300));
const gone = await call(`/api/finance/tx/${lineId}`);
const bank = (await call(`/api/finance/tx?account=${san.id}`)).body.items[0];
check('when the bank line arrives the tap folds into it (no double counting)', gone.status === 404 && bank?.tags.includes('with-sam') && /\d\d:\d\d/.test(bank?.time || ''), JSON.stringify({ gone: gone.status, bank }));

// ---- rotate, delete ----
r = await call(`/api/shortcuts/${tapId}/rotate`, { method: 'POST', body: {} });
const newTok = r.body?.token;
check('a new token replaces the old one', /^sc_/.test(newTok || '') && newTok !== tapTok && (await hook('finance.tap', { token: tapTok, body: { merchant: 'X', amount: '£1', card: 'Curve' } })).status === 401);
await call(`/api/shortcuts/${tapId}/delete`, { method: 'POST', body: {} });
check('deleting a Shortcut stops its token at once', (await hook('finance.tap', { token: newTok, body: { merchant: 'X', amount: '£1', card: 'Curve' } })).status === 401);
await call(`/api/shortcuts/${leftId}/delete`, { method: 'POST', body: {} });

// ---- the designer's tools are only for the designer; the app's Finance surface ----
const sd = spawnSync(process.execPath, ['--input-type=module', '-e', `process.removeAllListeners('warning'); const K = await import('/opt/platopypus/server/lib/kit/tools.js'); await import('/opt/platopypus/server/lib/kit/shortcuts.js'); let a; try { K.list('shortcuts', { name: 'someone-else', cwd: '/' }); a = 'allowed'; } catch (e) { a = e.status; } const b = K.list('shortcuts', { name: 'sc-design-ab12', cwd: '/' }).map(t => t.name).join(','); const F = await import('/opt/platopypus/server/lib/finance/index.js'); await F.openDb(); console.log(JSON.stringify({ a, b, s: F.surfaceData() }));`], { encoding: 'utf8', env: process.env, timeout: 20000 });
let o = null; try { o = JSON.parse(sd.stdout.trim().split('\n').pop()); } catch { /* below */ }
check('the designer\'s tools refuse other shells', o?.a === 403, sd.stdout + sd.stderr);
check('…and offer list_actions, list_triggers, propose_shortcut', o?.b === 'list_actions,list_triggers,propose_shortcut', o?.b);
check('the app surface data has left-to-spend and tonight', o?.s && 'left' in o.s.summary && 'tonight' in o.s, JSON.stringify(o?.s).slice(0, 200));

for (const a of (await call('/api/finance/accounts')).body.accounts.filter(a => /^p4 /.test(a.name) || a.name === 'Apple Pay taps')) await call(`/api/finance/accounts/${a.id}/delete`, { method: 'POST', body: { confirm: true } });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
