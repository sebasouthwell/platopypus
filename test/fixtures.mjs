// Real responses from the web bridge, for the phone app's builders (run inside the test box, server running):
//   node /opt/test/fixtures.mjs [outdir]        default /tmp/app-fixtures; copy to docs/app-fixtures/
// Pairs a throwaway device, makes an agent shell and a plain shell, calls each bridged route the app uses, and saves
// one JSON file per route with secrets and per-box values redacted. Rerun when a bridge section lands.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const BASE = process.env.BASE || 'http://127.0.0.1:7331';
const TOKEN = process.env.TOKEN || process.env.PLATO_TOKEN || process.env.PORTHOLE_TOKEN;
const OUT = process.argv[2] || '/tmp/app-fixtures';
fs.mkdirSync(OUT, { recursive: true });
const b64 = b => Buffer.from(b).toString('base64url'); const sha = b => crypto.createHash('sha256').update(b).digest();
let n = 0; const ip = () => `10.33.${(++n >> 8) & 255}.${n & 255}`;
const login = await fetch(`${BASE}/api/login/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify({ token: TOKEN }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const j = async (p, { method = 'GET', body, token, extra = {} } = {}) => { const r = await fetch(BASE + p, { method, headers: { 'X-Real-IP': ip(), ...(token ? { authorization: `Plato ${token}` } : p.startsWith('/api/app/v1/') ? {} : { cookie, 'X-Plato': '1' }), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extra }, body: body !== undefined ? JSON.stringify(body) : undefined }); const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: r.status, data }; };
// a device
const raw = k => { const x = k.publicKey.export({ format: 'jwk' }); return Buffer.concat([Buffer.from([4]), Buffer.from(x.x, 'base64url'), Buffer.from(x.y, 'base64url')]); };
const sig = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), cf = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), kx = crypto.generateKeyPairSync('x25519');
const sigPub = raw(sig), kxPub = Buffer.from(kx.publicKey.export({ format: 'jwk' }).x, 'base64url'); const verifier = b64(crypto.randomBytes(48));
const a = await j('/api/app/connect/allow', { method: 'POST', body: { state: b64(crypto.randomBytes(12)), challenge: b64(sha(Buffer.from(verifier))), dk: b64(sha(Buffer.concat([sigPub, kxPub]))), name: 'Fixtures' } });
const red = await j('/api/app/v1/pair/redeem', { method: 'POST', body: { code: new URL(a.data.redirect).searchParams.get('code'), verifier, sigPub: b64(sigPub), confirmPub: b64(raw(cf)), kxPub: b64(kxPub) } });
const id = JSON.parse(red.data.payload).deviceId;
const ch = (await j('/api/app/v1/challenge', { method: 'POST', body: { deviceId: id } })).data; const ts = Date.now();
const token = (await j('/api/app/v1/session', { method: 'POST', body: { deviceId: id, nonce: ch.nonce, ts, sig: b64(crypto.sign('sha256', Buffer.from(`plato-session-v1|${id}|${ch.nonce}|${ts}`), { key: sig.privateKey, dsaEncoding: 'ieee-p1363' })) } })).data.token;
const D = await import('/opt/platopypus/server/lib/devices.js');
const signed = async (method, p, inputs, body) => { const c = (await j('/api/app/v1/challenge', { method: 'POST', body: { deviceId: id, purpose: 'web', fn: `web:${method}:${p.split('?')[0]}`, inputs } })).data; const t = Date.now(); const s = b64(crypto.sign('sha256', Buffer.from(`plato-fn-v1|${id}|web:${method}:${p.split('?')[0]}|${crypto.createHash('sha256').update(D.canonical(inputs), 'utf8').digest('hex')}|${c.nonce}|${t}`), { key: cf.privateKey, dsaEncoding: 'ieee-p1363' })); return j(`/api/app/v1/web${p}`, { method, token, body, extra: { 'X-Plato-Nonce': c.nonce, 'X-Plato-Ts': String(t), 'X-Plato-Sig': s } }); };
const W = (p, opts = {}) => j(`/api/app/v1/web${p}`, { token, ...opts });

// ---- redaction: tokens, keys and anything secret-looking; the box's own names ----
// Field names that hold secrets; ids such as an agent's or an action's "key" are kept (long secret-looking strings are masked anyway).
const SECRET_KEYS = /^(token|password|passwd|secret|value|values|privateKey|cookie|apiKey|ticket|botToken)$/i;
const host = (await j('/api/app/v1/hello')).data.name;
const FX_SHELL = `fx-shell-${crypto.randomBytes(3).toString('hex')}`, FX_CLAUDE = `fx-claude-${crypto.randomBytes(3).toString('hex')}`;
function redact(v, k = '') {
    if (Array.isArray(v)) return v.map(x => redact(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([kk, vv]) => [kk, SECRET_KEYS.test(kk) && typeof vv === 'string' ? '«redacted»' : redact(vv, kk)]));
    if (typeof v === 'string') return v.replace(/[A-Za-z0-9_-]{40,}/g, '«redacted»').replaceAll(host, 'box');
    return v;
}
const save = (name, route, r, note = '') => { fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ route, status: r.status, ...(note ? { note } : {}), body: redact(r.data) }, null, 2) + '\n'); console.log(`${String(r.status).padEnd(4)} ${name}`); };

// ---- shells to show: an agent (Claude, agent user) and a plain agent-user shell ----
{ const b = { name: FX_CLAUDE, kind: 'agent', agent: 'claude', runAs: 'agent', cwd: 'Projects', force: true }; const r = await signed('POST', '/api/shells', b, b); if (r.status !== 201) console.log('agent shell:', r.status, JSON.stringify(r.data).slice(0, 160)); }
const plain = await signed('POST', '/api/shells', { name: FX_SHELL, kind: 'shell', runAs: 'agent' }, { name: FX_SHELL, kind: 'shell', runAs: 'agent' });
save('post-shells-201', 'POST /api/shells (signed: confirm for an agent-user shell)', plain);
await new Promise(r => setTimeout(r, 1500));

// 1. Shells
save('shells', 'GET /api/shells', await W('/api/shells'), 'Agent shells have agent (claude|codex|cline|antigravity) and status {state: working|waiting|idle, text}; plain shells have agent: null and no status. Agent rows open chat/<name>, plain rows the terminal.');
save('usage', 'GET /api/usage', await W('/api/usage'));
save('agents', 'GET /api/agents', await W('/api/agents'));
save('agent-user', 'GET /api/agent-user', await W('/api/agent-user'));
save('agents-claude-profiles', 'GET /api/agents/claude/profiles', await W('/api/agents/claude/profiles'));
{ const h = await W('/api/history'); const clean = x => !/credshare|base64|PORTHOLE_TOKEN|porthole-test|curl .*token/i.test(typeof x === 'string' ? x : JSON.stringify(x)); if (Array.isArray(h.data)) h.data = h.data.filter(clean).slice(-12); else if (Array.isArray(h.data?.items)) h.data.items = h.data.items.filter(clean).slice(-12); else if (Array.isArray(h.data?.commands)) h.data.commands = h.data.commands.filter(clean).slice(-12); save('history', 'GET /api/history', h, 'Trimmed to a few clean entries for the fixture; the real list is longer.'); }
save('shells-scrollback', 'GET /api/shells/:n/scrollback?lines=3000', await W(`/api/shells/${FX_SHELL}/scrollback?lines=3000`), 'Plain text (text/plain), the last N lines of the pane; body here is that text.');
save('shells-mouse', 'GET /api/shells/:n/mouse', await W(`/api/shells/${FX_SHELL}/mouse`));
save('files-projects', 'GET /api/files?path=Projects', await W(`/api/files?path=${encodeURIComponent('Projects')}`));
save('projects-profile', 'GET /api/projects/profile?path=Projects', await W(`/api/projects/profile?path=${encodeURIComponent('Projects')}`));
// the two refusals POST /api/shells can give (shapes from the server, values illustrative)
fs.writeFileSync(path.join(OUT, 'post-shells-409-lowmemory.json'), JSON.stringify({ route: 'POST /api/shells (an agent when memory is low; resend with force: true)', status: 409, body: { error: 'Memory is low: 380 MB free of 1905 MB with 9 agent processes running, 300 MB in swap. Another agent may push the box out of memory: close an agent you are not using first, or start it anyway.', lowMemory: { availableMB: 380, totalMB: 1905, swapUsedMB: 300, agents: 9, minMB: 500, message: '…same as error…' } } }, null, 2) + '\n');
fs.writeFileSync(path.join(OUT, 'post-shells-428.json'), JSON.stringify({ route: 'POST /api/shells (two cases)', status: 428, cases: [{ when: 'Claude as a Security Lab agent (session lab, agent claude) without ackClaude', body: { error: 'Using Claude as a Security Lab agent needs your confirmation first.' }, then: 'resend with ackClaude: true after the person confirms' }, { when: 'a root profile without a security level', body: { error: 'Choose a security level for <name> first.', needProfile: true }, then: 'PUT /api/projects/profile, then resend' }] }, null, 2) + '\n');
console.log('     post-shells-409-lowmemory, post-shells-428 (shapes)');
// 2. Home
save('home', 'GET /api/home', await W('/api/home'));
save('quick', 'GET /api/quick', await W('/api/quick'));

// cleanup
for (const nm of [FX_CLAUDE, FX_SHELL]) await j(`/api/shells/${nm}`, { method: 'DELETE' });
await j(`/api/devices/${id}`, { method: 'DELETE' });
console.log(`\nwritten to ${OUT}`);
