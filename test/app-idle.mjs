// What a connected phone costs the box while nothing changes (run inside the test box, server running):
//   node /opt/test/app-idle.mjs      Env: BASE, TOKEN, SECONDS (default 45)
// Pairs a throwaway device, opens the socket, fetches home and approvals, then measures the server's CPU time and the
// frames it sends while idle. Then makes one change and times the patch. Removes the device afterwards.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:7331';
const TOKEN = process.env.TOKEN || process.env.PLATO_TOKEN || process.env.PORTHOLE_TOKEN;
const SECONDS = Number(process.env.SECONDS || 45);
const b64 = b => Buffer.from(b).toString('base64url'); const sha = b => crypto.createHash('sha256').update(b).digest();
let n = 0; const H = () => ({ 'X-Real-IP': `10.66.${(++n >> 8) & 255}.${n & 255}` });
const j = async (path, { method = 'GET', body, cookie, token } = {}) => { const h = { ...H(), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie, 'X-Plato': '1' } : {}), ...(token ? { authorization: `Plato ${token}` } : {}) }; const r = await fetch(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }); return r.json().catch(() => ({})); };
const login = await fetch(`${BASE}/api/login/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify({ token: TOKEN }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const raw = k => { const x = k.publicKey.export({ format: 'jwk' }); return Buffer.concat([Buffer.from([4]), Buffer.from(x.x, 'base64url'), Buffer.from(x.y, 'base64url')]); };
const sig = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), cf = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), kx = crypto.generateKeyPairSync('x25519');
const sigPub = raw(sig), kxPub = Buffer.from(kx.publicKey.export({ format: 'jwk' }).x, 'base64url'); const verifier = b64(crypto.randomBytes(48));
const a = await j('/api/app/connect/allow', { method: 'POST', cookie, body: { state: b64(crypto.randomBytes(12)), challenge: b64(sha(Buffer.from(verifier))), dk: b64(sha(Buffer.concat([sigPub, kxPub]))), name: 'Idle test' } });
const code = new URL(a.redirect).searchParams.get('code');
const red = await j('/api/app/v1/pair/redeem', { method: 'POST', body: { code, verifier, sigPub: b64(sigPub), confirmPub: b64(raw(cf)), kxPub: b64(kxPub) } });
const id = JSON.parse(red.payload).deviceId;
const ch = await j('/api/app/v1/challenge', { method: 'POST', body: { deviceId: id } }); const ts = Date.now();
const { token } = await j('/api/app/v1/session', { method: 'POST', body: { deviceId: id, nonce: ch.nonce, ts, sig: b64(crypto.sign('sha256', Buffer.from(`plato-session-v1|${id}|${ch.nonce}|${ts}`), { key: sig.privateKey, dsaEncoding: 'ieee-p1363' })) } });

const pid = execFileSync('bash', ['-lc', "pgrep -xf 'node (/opt/platopypus/)?server(/server)?.js|node server.js' | head -1"], { encoding: 'utf8' }).trim();
const cpu = () => { const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return (Number(f[11]) + Number(f[12]) + Number(f[13]) + Number(f[14])) / 100; };   // own + children, seconds
const rss = () => Math.round(Number(fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024);

const frames = [];
const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/app/v1`);
await new Promise(r => { ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token })); ws.onmessage = e => { const m = JSON.parse(e.data); frames.push({ at: Date.now(), ...m }); if (m.t === 'hello') r(); }; });
await j('/api/app/v1/surface/home', { token }); await j('/api/app/v1/surface/approvals', { token });
await new Promise(r => setTimeout(r, 2000));
const c0 = cpu(), r0 = rss(), f0 = frames.length, t0 = Date.now();
await new Promise(r => setTimeout(r, SECONDS * 1000));
const idleCpu = cpu() - c0, idleFrames = frames.slice(f0).filter(f => f.t !== 'hb');
console.log(`idle ${SECONDS}s with a phone connected: server CPU ${idleCpu.toFixed(2)} s (${(idleCpu / SECONDS * 100).toFixed(1)}%), RSS ${r0} → ${rss()} MB, frames other than hb: ${idleFrames.length}${idleFrames.length ? ` (${[...new Set(idleFrames.map(f => f.t))].join(',')})` : ''}`);
const before = frames.length; const tc = Date.now();
await j('/api/keepalive', { method: 'PUT', cookie, body: { hours: 1, reason: 'idle test' } });
for (let i = 0; i < 40 && !frames.slice(before).some(f => f.t === 'patch' || f.t === 'surface'); i++) await new Promise(r => setTimeout(r, 100));
const p = frames.slice(before).find(f => f.t === 'patch' || f.t === 'surface');
console.log(p ? `a change reached the phone in ${p.at - tc} ms (${p.t} ${p.surface})` : 'NO patch after a change');
await j('/api/keepalive', { method: 'DELETE', cookie });
ws.close(); await j(`/api/devices/${id}`, { method: 'DELETE', cookie });
process.exit(p && idleFrames.length <= 2 ? 0 : 1);
void t0;
