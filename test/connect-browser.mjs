// The Allow page's passkey re-check, end to end in a real browser (run on the dev machine, next to the test box):
//   node test/connect-browser.mjs        Env: BASE (default http://localhost:7339), BOX (docker container, porthole-ci)
// Headless Chrome gets a virtual WebAuthn authenticator. The test signs in with the box token, registers a passkey,
// ages that session past 10 minutes (on disk, then a restart), opens /app/connect, and checks that the page asks for the
// passkey again, signs in with it, and allows the device. It removes the passkey afterwards.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:7339';
const BOX = process.env.BOX || 'porthole-ci';
let failures = 0, checks = 0;
const check = (name, ok, extra = '') => { checks++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const box = cmd => execFileSync('docker', ['exec', BOX, 'bash', '-lc', cmd], { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } }).trim();
const waitUp = async () => { for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/app/v1/hello`)).ok) return; } catch { /* starting */ } await sleep(500); } };

// ---- a signed-in browser session (the box token stands in for the first sign-in) ----
const cookie = box(`curl -s -i -X POST -H 'Content-Type: application/json' -H 'X-Plato: 1' -d "{\\"token\\":\\"$PORTHOLE_TOKEN\\"}" http://127.0.0.1:7331/api/login/token | grep -i '^set-cookie' | sed 's/^[^:]*: //; s/;.*//'`).replace(/\r/g, '');
check('signed in with the box token', /^plato_session=/.test(cookie));
const sid = cookie.split('=')[1];

// ---- Chrome with a virtual passkey authenticator ----
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => fs.existsSync(p));
if (!chrome) { console.log('SKIP  no Chrome on this machine'); process.exit(0); }
const port = 9400 + Math.floor(Math.random() * 400);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-'));
const proc = spawn(chrome, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); break; } catch { await sleep(250); } }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
let n = 0; const pend = new Map(); const responses = [];
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Network.responseReceived') responses.push({ url: m.params.response.url, status: m.params.response.status }); };
const cdp = (method, params = {}) => new Promise(r => { const i = ++n; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); }).then(m => { if (m.error) throw new Error(`${method}: ${m.error.message}`); return m.result; });
const js = async expr => (await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
const visible = sel => js(`!document.querySelector(${JSON.stringify(sel)}).hidden`);
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(200); } return false; };
await cdp('Network.enable'); await cdp('WebAuthn.enable');
const { authenticatorId } = await cdp('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await cdp('Network.setCookie', { name: 'plato_session', value: sid, url: BASE });

const b64 = b => Buffer.from(b).toString('base64url');
const q = `state=${b64(crypto.randomBytes(12))}&challenge=${b64(crypto.randomBytes(32))}&dk=${b64(crypto.randomBytes(32))}&name=Browser%20test&model=Headless`;
let passkeyId = null;
try {
    // ---- register a passkey from the signed-in session ----
    await cdp('Page.navigate', { url: `${BASE}/app/connect?${q}` }); await sleep(1500);
    check('fresh sign-in: the page goes straight to Allow', await until(() => visible('#cx-allow')));
    const reg = await js(`(async () => { const h = { 'Content-Type': 'application/json', 'X-Plato': '1' }; const o = await (await fetch('/api/security/passkey/options', { method: 'POST', headers: h, body: JSON.stringify({ name: 'virtual test key' }) })).json(); const response = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: o }); const r = await fetch('/api/security/passkey/verify', { method: 'POST', headers: h, body: JSON.stringify({ response }) }); return r.status; })()`);
    check('a passkey is registered on the virtual authenticator', reg === 200 || reg === 201, String(reg));
    passkeyId = JSON.parse(box('cat /root/.platopypus/security.json')).passkeys?.find(p => p.name === 'virtual test key')?.id || null;

    // ---- age the session past 10 minutes ----
    box(`node -e 'const fs=require("fs");const f="/root/.platopypus/auth-sessions.json";const s=JSON.parse(fs.readFileSync(f,"utf8"));const x=s[${JSON.stringify(sid)}];x.stepUpAt=Date.now()-11*60000;x.created=Date.now()-11*60000;fs.writeFileSync(f,JSON.stringify(s));'`);
    execFileSync('docker', ['restart', BOX]); await waitUp(); await sleep(1500);

    // ---- the page asks again; the passkey answers; Allow goes through ----
    await cdp('Page.navigate', { url: `${BASE}/app/connect?${q}` });
    check('a sign-in over 10 minutes old: the page asks to sign in again', await until(() => visible('#cx-signin')) && /again/.test(await js(`document.querySelector('#cx-signin-sub').textContent`)));
    check('and offers the passkey', await visible('#cx-passkey'));
    check('Allow is refused by the box for the old sign-in', await js(`fetch('/api/app/connect/allow', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify(Object.fromEntries(new URLSearchParams(location.search))) }).then(r => r.json()).then(d => !!d.stepUp)`));
    await js(`document.querySelector('#cx-passkey').click()`);
    check('signing in with the passkey brings back Allow', await until(() => visible('#cx-allow'), 10000), await js(`document.querySelector('#cx-signin-error').textContent`));
    check('the page shows the box key', /^[0-9A-F]{8}-[0-9A-F]{8}$/.test(await js(`document.querySelector('#cx-fp').textContent`)));
    const dkHex = Buffer.from(new URLSearchParams(q).get('dk'), 'base64url').subarray(0, 8).toString('hex').toUpperCase();
    check('and this phone\'s key: the first 8 bytes of dk', await js(`document.querySelector('#cx-dk').textContent`) === `${dkHex.slice(0, 8)}-${dkHex.slice(8)}`);
    await js(`document.querySelector('#cx-yes').click()`);
    check('Allow then makes the code and leaves for plato://connected', await until(() => responses.some(r => r.url.endsWith('/api/app/connect/allow') && r.status === 200)) && await until(() => visible('#cx-done')));
} finally {
    if (passkeyId) await js(`fetch('/api/security/passkey/${encodeURIComponent(passkeyId)}', { method: 'DELETE', headers: { 'X-Plato': '1' } }).then(r => r.status)`).then(s => check('the test passkey is removed', s === 200, String(s))).catch(() => {});
    try { await cdp('WebAuthn.removeVirtualAuthenticator', { authenticatorId }); } catch { /* closing */ }
    ws.close(); proc.kill();
}
console.log(failures ? `\n${failures} of ${checks} browser checks failed` : `\nall ${checks} browser checks passed`);
process.exit(failures ? 1 : 0);
