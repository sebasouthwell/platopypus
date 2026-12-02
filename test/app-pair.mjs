// The phone app's connect flow, played by this script as the phone (run inside the test box, server running):
//   node /opt/test/app-pair.mjs        Env: BASE (default http://127.0.0.1:7331), TOKEN (default: the box's state/token)
// It pairs a device the way the app does (PKCE + dk, Allow, redeem), signs in with the device key, opens the socket, and
// checks the boundaries: cookies refused on /api/app/v1, device tokens refused on cookie routes, nonces used once, codes
// bound to their keys, a removed device cut off at once (socket included). It removes the devices it made.
import fs from 'node:fs';
import crypto from 'node:crypto';

const BASE = process.env.BASE || 'http://127.0.0.1:7331';
const STATE = process.env.PLATO_STATE || ['/root/.platopypus', '/root/.porthole'].find(d => fs.existsSync(`${d}/token`)) || '/root/.platopypus';
const TOKEN = process.env.TOKEN || process.env.PLATO_TOKEN || process.env.PORTHOLE_TOKEN || fs.readFileSync(`${STATE}/token`, 'utf8').trim();
let failures = 0, checks = 0;
const check = (name, ok, extra = '') => { checks++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failures++; };
const b64 = b => Buffer.from(b).toString('base64url');
const sha = b => crypto.createHash('sha256').update(b).digest();

// Each request comes from its own address (X-Real-IP, as nginx sets it), so the deliberate failures below do not trip
// the sign-in lockout; the lockout has its own check at the end.
let addrN = 0;
async function req(path, { method = 'GET', body, cookie, token, csrf = true, addr = null } = {}) {
    const h = { 'X-Real-IP': addr || `10.77.${(++addrN >> 8) & 255}.${addrN & 255}` }; if (cookie) h.cookie = cookie; if (token) h.authorization = `Plato ${token}`; if (csrf) h['X-Plato'] = '1';
    if (body !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
    const res = await fetch(BASE + path, { method, headers: h, body, redirect: 'manual' });
    let data = null; const text = await res.text(); try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
}
// A phone: P-256 device key (Secure Enclave on the real thing), an approval key, and X25519.
function phone() {
    const sig = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), ap = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), kx = crypto.generateKeyPairSync('x25519');
    const raw = k => { const j = k.publicKey.export({ format: 'jwk' }); return Buffer.concat([Buffer.from([4]), Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')]); };
    const sigPub = raw(sig), kxPub = Buffer.from(kx.publicKey.export({ format: 'jwk' }).x, 'base64url');
    const verifier = b64(crypto.randomBytes(48));
    return { sig, ap, sigPub: b64(sigPub), approvePub: b64(raw(ap)), kxPub: b64(kxPub), verifier, challenge: b64(sha(Buffer.from(verifier, 'ascii'))), dk: b64(sha(Buffer.concat([sigPub, kxPub]))), state: b64(crypto.randomBytes(16)), sign: text => b64(crypto.sign('sha256', Buffer.from(text, 'utf8'), { key: sig.privateKey, dsaEncoding: 'ieee-p1363' })) };
}

// ---- a browser sign-in (the box-local token stands in for passkey + two-step: it is a full, fresh sign-in) ----
const login = await fetch(`${BASE}/api/login/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify({ token: TOKEN }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
check('signed in on the box (stands in for the browser sign-in)', login.ok && /=/.test(cookie));

// ---- hello ----
const hello = await req('/api/app/v1/hello', { csrf: false });
check('hello is public and says who the box is', hello.status === 200 && hello.data.app === 'platopypus' && hello.data.api === 1 && /^[0-9A-F]{8}-[0-9A-F]{8}$/.test(hello.data.fingerprint) && Buffer.from(hello.data.boxSig, 'base64url').length === 32 && Buffer.from(hello.data.boxKx, 'base64url').length === 32, JSON.stringify(hello.data).slice(0, 160));
check('the fingerprint is the first 8 bytes of SHA-256(boxSig)', (() => { const h = sha(Buffer.from(hello.data.boxSig, 'base64url')).subarray(0, 8).toString('hex').toUpperCase(); return hello.data.fingerprint === `${h.slice(0, 8)}-${h.slice(8)}`; })());
check('the connect page is served', (await fetch(`${BASE}/app/connect?state=x`)).status === 200);

// ---- Allow ----
const P = phone();
const allow = async (ph, extra = {}) => req('/api/app/connect/allow', { method: 'POST', cookie, body: { state: ph.state, challenge: ph.challenge, dk: ph.dk, name: 'Test iPhone', model: 'iPhone 17 Pro', ...extra } });
check('Allow needs a signed-in browser', (await req('/api/app/connect/allow', { method: 'POST', body: { state: P.state, challenge: P.challenge, dk: P.dk } })).status === 401);
const a1 = await allow(P);
const code = a1.data?.redirect ? new URL(a1.data.redirect).searchParams.get('code') : null;
check('Allow sends the browser to plato://connected with a code and the same state', a1.status === 200 && /^plato:\/\/connected\?code=/.test(a1.data.redirect) && new URL(a1.data.redirect).searchParams.get('state') === P.state, a1.data?.redirect?.slice(0, 40));
check('Allow refuses a malformed challenge', (await allow(P, { challenge: 'short' })).status === 400);

// ---- redeem: a code made for one set of keys does not work with another ----
const Q = phone(); const aq = await allow(Q); const qcode = new URL(aq.data.redirect).searchParams.get('code');
const wrongKeys = await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code: qcode, verifier: Q.verifier, sigPub: P.sigPub, kxPub: P.kxPub, name: 'x' } });
check('a code redeemed with keys other than its dk is refused', wrongKeys.status === 400, wrongKeys.data?.error);
check('and the code is gone after that one try', (await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code: qcode, verifier: Q.verifier, sigPub: Q.sigPub, kxPub: Q.kxPub } })).status === 400);
check('a wrong PKCE verifier is refused', (await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code: new URL((await allow(phone())).data.redirect).searchParams.get('code'), verifier: P.verifier, sigPub: P.sigPub, kxPub: P.kxPub } })).status === 400);

const red = await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code, verifier: P.verifier, sigPub: P.sigPub, approvePub: P.approvePub, kxPub: P.kxPub, name: 'Test iPhone', model: 'iPhone 17 Pro', os: 'iOS 26.2', appVersion: '0.1' } });
const reply = red.status === 200 ? JSON.parse(red.data.payload) : {};
const boxKey = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: hello.data.boxSig }, format: 'jwk' });
check('redeem pairs the device and the reply is signed by the box key', red.status === 200 && /^d[0-9a-f]{16}$/.test(reply.deviceId) && crypto.verify(null, Buffer.from(red.data.payload, 'utf8'), boxKey, Buffer.from(red.data.sig, 'base64url')), JSON.stringify(reply).slice(0, 160));
check('the device has read, act, act.confirm and approve; root approval off unless allowed', JSON.stringify(reply.scopes) === JSON.stringify(['read', 'act', 'act.confirm', 'approve']) && reply.approveRoot === false);
check('the same code cannot be redeemed twice', (await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code, verifier: P.verifier, sigPub: P.sigPub, kxPub: P.kxPub } })).status === 400);
const id = reply.deviceId;

// ---- signing in with the device key ----
const signIn = async () => { const c = (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'session' } })).data; const ts = Date.now(); const s = await req('/api/app/v1/session', { method: 'POST', csrf: false, body: { deviceId: id, nonce: c.nonce, ts, sig: P.sign(`plato-session-v1|${id}|${c.nonce}|${ts}`) } }); return { c, ts, s }; };
const { c: ch, ts, s: sess } = await signIn();
check('challenge, then a signed session, gives a 10-minute token', sess.status === 200 && typeof sess.data.token === 'string' && sess.data.expires - Date.now() > 9 * 60_000, JSON.stringify(sess.data).slice(0, 80));
const token = sess.data.token;
check('a replayed nonce is refused', (await req('/api/app/v1/session', { method: 'POST', csrf: false, body: { deviceId: id, nonce: ch.nonce, ts, sig: P.sign(`plato-session-v1|${id}|${ch.nonce}|${ts}`) } })).status === 401);
const c2 = (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id } })).data;
check('a session signed by another key is refused', (await req('/api/app/v1/session', { method: 'POST', csrf: false, body: { deviceId: id, nonce: c2.nonce, ts: Date.now(), sig: phone().sign(`plato-session-v1|${id}|${c2.nonce}|${Date.now()}`) } })).status === 401);
const c3 = (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id } })).data; const old = Date.now() - 5 * 60_000;
check('a signed time far from the box clock is refused', (await req('/api/app/v1/session', { method: 'POST', csrf: false, body: { deviceId: id, nonce: c3.nonce, ts: old, sig: P.sign(`plato-session-v1|${id}|${c3.nonce}|${old}`) } })).status === 401);

// ---- the boundary between device tokens and cookies ----
const me = await req('/api/app/v1/me', { token, csrf: false });
check('the device token works on /api/app/v1', me.status === 200 && me.data.deviceId === id && me.data.box.fingerprint === hello.data.fingerprint);
check('a cookie on /api/app/v1 is refused', (await req('/api/app/v1/me', { cookie, csrf: false })).status === 400 && (await req('/api/app/v1/me', { cookie, token, csrf: false })).status === 400);
check('a device token on a cookie route is refused', (await req('/api/devices', { token })).status === 401 && (await req('/api/files?path=.', { token })).status === 401);
check('no token, no answer', (await req('/api/app/v1/me', { csrf: false })).status === 401);

// ---- the socket ----
const sockOpen = (tok) => new Promise(resolve => {
    const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/app/v1`); const got = [];
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token: tok }));
    ws.onmessage = e => { got.push(JSON.parse(e.data)); if (got[0]?.t === 'hello') resolve({ ws, got }); };
    ws.onclose = e => resolve({ ws, got, closed: e.code });
    setTimeout(() => resolve({ ws, got, timeout: true }), 4000);
});
const s1 = await sockOpen(token);
check('the socket takes the token as its first frame and says hello', s1.got[0]?.t === 'hello' && s1.got[0].deviceId === id);
s1.ws.send(JSON.stringify({ t: 'hb', fg: true }));
const s2 = await sockOpen('nope'.padEnd(43, 'x'));
check('a bad token closes the socket', s2.closed === 4401, String(s2.closed));

// ---- in the Security list, then removed ----
const list = await req('/api/devices', { cookie });
check('the device is listed under Security with its model', list.status === 200 && list.data.items.some(d => d.id === id && d.model === 'iPhone 17 Pro' && !('sigPub' in d)));
const closed = new Promise(r => { s1.ws.onclose = e => r(e.code); setTimeout(() => r('still open'), 3000); });
const rv = await req(`/api/devices/${id}`, { method: 'DELETE', cookie });
check('removing it closes its open socket at once', rv.status === 200 && (await closed) === 4001);
check('and its token is refused on the next request', (await req('/api/app/v1/me', { token, csrf: false })).status === 401);
check('and it cannot sign in again', (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id } })).status === 404);

// ---- five bad attempts from one address lock it out ----
const bad = [];
for (let i = 0; i < 6; i++) bad.push((await req('/api/app/v1/session', { method: 'POST', csrf: false, addr: '10.99.0.1', body: { deviceId: 'd0000000000000000', nonce: 'x', ts: Date.now(), sig: 'x' } })).status);
check('repeated bad sign-ins from one address are locked out', bad[5] === 429, bad.join(' '));

// ---- the in-process pieces: canonical inputs and signed calls ----
const D = await import('/opt/platopypus/server/lib/devices.js');
check('canonical inputs are JCS: sorted keys at every level, no spaces', D.canonical({ b: [1, { z: true, a: null }], a: 'x' }) === '{"a":"x","b":[1,{"a":null,"z":true}]}');
check('canonical inputs refuse fractions', (() => { try { D.canonical({ n: 1.5 }); return false; } catch (e) { return e.status === 400; } })());
const A = await import('/opt/platopypus/server/lib/auth.js');
check('a sign-in older than 10 minutes is not enough to connect a device', !A.steppedUp({ created: Date.now() - 11 * 60_000, stepUpAt: Date.now() - 11 * 60_000 }) && A.steppedUp({ created: Date.now(), stepUpAt: Date.now() }) && !A.steppedUp({ created: Date.now(), agent: 'x' }));

console.log(failures ? `\n${failures} of ${checks} app checks failed` : `\nall ${checks} app checks passed`);
process.exit(failures ? 1 : 0);
