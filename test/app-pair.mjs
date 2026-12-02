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
    const sig = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), cf = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), ap = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), kx = crypto.generateKeyPairSync('x25519');
    const raw = k => { const j = k.publicKey.export({ format: 'jwk' }); return Buffer.concat([Buffer.from([4]), Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')]); };
    const sigPub = raw(sig), kxPub = Buffer.from(kx.publicKey.export({ format: 'jwk' }).x, 'base64url');
    const verifier = b64(crypto.randomBytes(48));
    return { sig, cf, ap, kx, sigPub: b64(sigPub), confirmPub: b64(raw(cf)), approvePub: b64(raw(ap)), kxPub: b64(kxPub), verifier, challenge: b64(sha(Buffer.from(verifier, 'ascii'))), dk: b64(sha(Buffer.concat([sigPub, kxPub]))), state: b64(crypto.randomBytes(16)), sign: text => b64(crypto.sign('sha256', Buffer.from(text, 'utf8'), { key: sig.privateKey, dsaEncoding: 'ieee-p1363' })) };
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
check('a code redeemed with keys other than its dk is refused, in the contract error shape', wrongKeys.status === 400 && wrongKeys.data?.ok === false && wrongKeys.data.error?.code === 'code_invalid', JSON.stringify(wrongKeys.data));
check('and the code is gone after that one try', (await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code: qcode, verifier: Q.verifier, sigPub: Q.sigPub, kxPub: Q.kxPub } })).status === 400);
check('a wrong PKCE verifier is refused', (await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code: new URL((await allow(phone())).data.redirect).searchParams.get('code'), verifier: P.verifier, sigPub: P.sigPub, kxPub: P.kxPub } })).status === 400);

const red = await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code, verifier: P.verifier, sigPub: P.sigPub, confirmPub: P.confirmPub, approvePub: P.approvePub, kxPub: P.kxPub, name: 'Test iPhone', model: 'iPhone 17 Pro', os: 'iOS 26.2', appVersion: '0.1' } });
const reply = red.status === 200 ? JSON.parse(red.data.payload) : {};
check('redeem without a confirm key is refused', await (async () => { const X = phone(); const c = new URL((await allow(X)).data.redirect).searchParams.get('code'); const r = await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code: c, verifier: X.verifier, sigPub: X.sigPub, kxPub: X.kxPub } }); return r.status === 400 && /confirmPub/.test(r.data.error?.message); })());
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
check('a replayed nonce is refused', (await req('/api/app/v1/session', { method: 'POST', csrf: false, body: { deviceId: id, nonce: ch.nonce, ts, sig: P.sign(`plato-session-v1|${id}|${ch.nonce}|${ts}`) } })).data?.error?.code === 'nonce');
const c2 = (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id } })).data;
check('a session signed by another key is refused', (await req('/api/app/v1/session', { method: 'POST', csrf: false, body: { deviceId: id, nonce: c2.nonce, ts: Date.now(), sig: phone().sign(`plato-session-v1|${id}|${c2.nonce}|${Date.now()}`) } })).data?.error?.code === 'sig');
const c3 = (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id } })).data; const old = Date.now() - 5 * 60_000;
check('a signed time far from the box clock is refused', (await req('/api/app/v1/session', { method: 'POST', csrf: false, body: { deviceId: id, nonce: c3.nonce, ts: old, sig: P.sign(`plato-session-v1|${id}|${c3.nonce}|${old}`) } })).data?.error?.code === 'nonce');

// ---- the boundary between device tokens and cookies ----
const me = await req('/api/app/v1/me', { token, csrf: false });
check('the device token works on /api/app/v1', me.status === 200 && me.data.deviceId === id && me.data.box.fingerprint === hello.data.fingerprint);
check('a cookie on /api/app/v1 is refused', (await req('/api/app/v1/me', { cookie, csrf: false })).status === 400 && (await req('/api/app/v1/me', { cookie, token, csrf: false })).status === 400);
check('a device token on a cookie route is refused', (await req('/api/devices', { token })).status === 401 && (await req('/api/files?path=.', { token })).status === 401);
check('no token, no answer (code token, so the app signs in again)', await req('/api/app/v1/me', { csrf: false }).then(r => r.status === 401 && r.data.error?.code === 'token'));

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


// ---- phase B: functions ----
const D0 = await import('/opt/platopypus/server/lib/devices.js');
const fnSig = (fn, inputs, nonce, ts, key = P.cf) => b64(crypto.sign('sha256', Buffer.from(`plato-fn-v1|${id}|${fn}|${crypto.createHash('sha256').update(D0.canonical(inputs), 'utf8').digest('hex')}|${nonce}|${ts}`, 'utf8'), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }));
const keys = {};
const signedCall = async (fn, inputs, key, nonceInputs = inputs) => { const c = (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'fn', fn, inputs: nonceInputs } })).data; keys[`${fn}:${JSON.stringify(inputs)}`] = c.key; const t = Date.now(); return req(`/api/app/v1/fn/${fn}`, { method: 'POST', token, csrf: false, body: { inputs, nonce: c.nonce, ts: t, sig: fnSig(fn, inputs, c.nonce, t, key) } }); };
const fl = await req('/api/app/v1/functions', { token, csrf: false });
const ids = (fl.data.functions || []).map(f => f.id);
check('functions lists the built-ins with a hash', fl.status === 200 && /^[0-9a-f]{12}$/.test(fl.data.hash) && ['box.status', 'box.keepAlive', 'box.keepAliveClear', 'box.powerOff', 'svc.start', 'shell.new', 'shell.send', 'tunnel.open', 'handoff.approve'].every(x => ids.includes(x)), ids.slice(0, 12).join(' '));
check('every id fits the contract and every descriptor has scope, source, result', fl.data.functions.every(f => /^[A-Za-z0-9_.-]+$/.test(f.id) && f.scope && f.source && f.result && Array.isArray(f.inputs)));
check('a device not allowed to approve root does not see elevate.decide', !ids.includes('elevate.decide'));
const st1 = await req('/api/app/v1/fn/box.status', { method: 'POST', token, csrf: false, body: { inputs: {} } });
check('box.status answers with a toast and data', st1.status === 200 && st1.data.ok === true && typeof st1.data.toast === 'string' && st1.data.data?.version, JSON.stringify(st1.data).slice(0, 120));
check('unknown inputs are refused with the field named', await req('/api/app/v1/fn/box.keepAlive', { method: 'POST', token, csrf: false, body: { inputs: { hours: 1, cmd: 'rm -rf /' } } }).then(r => r.status === 400 && r.data.error?.code === 'bad_input' && r.data.error.field === 'cmd'));
check('out-of-range inputs are refused', await req('/api/app/v1/fn/box.keepAlive', { method: 'POST', token, csrf: false, body: { inputs: { hours: 99 } } }).then(r => r.status === 400 && r.data.error?.field === 'hours'));
check('an unknown function is fn_unknown', await req('/api/app/v1/fn/box.nothing', { method: 'POST', token, csrf: false, body: { inputs: {} } }).then(r => r.status === 404 && r.data.error?.code === 'fn_unknown'));
check('an act.confirm function without a signature is refused', await req('/api/app/v1/fn/box.powerOff', { method: 'POST', token, csrf: false, body: { inputs: {} } }).then(r => r.status === 403 && ['nonce', 'sig'].includes(r.data.error?.code)));
const po = await signedCall('box.powerOff', {}, P.cf);
check('the challenge says confirm for it', keys['box.powerOff:{}'] === 'confirm');
check('signed with the confirm key it passes the check (here: no systemd, so state)', po.status === 409 && po.data.error?.code === 'state', JSON.stringify(po.data).slice(0, 120));
check('a confirm call signed with the session key is refused', await signedCall('box.powerOff', {}, P.sig).then(r => r.status === 403 && r.data.error?.code === 'sig'));
check('a nonce made for other inputs is refused', await signedCall('box.powerOff', {}, P.cf, { other: 1 }).then(r => r.status === 403 && r.data.error?.code === 'nonce'));
check('an approve call signed with the confirm key is refused', await signedCall('handoff.approve', { id: 'h00000000', decision: 'approve' }, P.cf).then(r => r.status === 403 && r.data.error?.code === 'sig'));
check('signed with the approval key it passes the check (no such hand-off: state)', await signedCall('handoff.approve', { id: 'h00000000', decision: 'approve' }, P.ap).then(r => r.status === 404 || r.data.error?.code === 'state'));
check('the challenge says approve for an approval', keys['handoff.approve:{"id":"h00000000","decision":"approve"}'] === 'approve');
check('a decline needs only the confirm key, and the challenge says so', await signedCall('handoff.approve', { id: 'h00000000', decision: 'decline' }, P.cf).then(r => r.data.error?.code !== 'sig' && r.data.error?.code !== 'nonce') && keys['handoff.approve:{"id":"h00000000","decision":"decline"}'] === 'confirm');
check('an unknown job is refused', await req('/api/app/v1/job/j0000000000', { token, csrf: false }).then(r => r.status === 404));
const opts = await req('/api/app/v1/options/shell.folders', { token, csrf: false });
check('dynamic options answer {options, ttl}', opts.status === 200 && opts.data.options.some(o => o.value === '' && o.label === 'Home') && opts.data.ttl > 0);

// ---- phase B: surfaces, manifest, stream ----
const verOf = doc => { const { version, ...rest } = doc; void version; return crypto.createHash('sha256').update(D0.canonical(rest), 'utf8').digest('hex').slice(0, 12); };
const h1 = await req('/api/app/v1/surface/home', { token, csrf: false });
check('home is a document whose version is SHA-256(JCS) and its ETag', h1.status === 200 && h1.data.surface === 'home' && h1.data.version === verOf(h1.data) && h1.headers.get('etag') === `"${h1.data.version}"`, `${h1.data.version} ${h1.headers.get('etag')}`);
check('every node has an id, unique in the surface', (() => { const seen = new Set(); let ok = true; const walk = n => { if (!n.id || seen.has(n.id)) ok = false; seen.add(n.id); (n.body || []).forEach(walk); }; h1.data.body.forEach(walk); return ok; })());
const nm = await fetch(`${BASE}/api/app/v1/surface/home`, { headers: { authorization: `Plato ${token}`, 'If-None-Match': `"${h1.data.version}"`, 'X-Real-IP': '10.88.0.1' } });
check('If-None-Match with the version gives 304', nm.status === 304);
check('approvals is a document too', await req('/api/app/v1/surface/approvals', { token, csrf: false }).then(r => r.status === 200 && r.data.surface === 'approvals' && r.data.version === verOf(r.data)));
check('an unknown surface is refused', await req('/api/app/v1/surface/nope', { token, csrf: false }).then(r => r.status === 404));
const man = await req('/api/app/v1/manifest', { token, csrf: false });
check('the manifest names the box, the functions hash, surface versions and tabs', man.status === 200 && man.data.tabs?.[0]?.surface === 'home' && man.data.functions === fl.data.hash && man.data.surfaces.home && man.data.box === hello.data.fingerprint && typeof man.data.seq === 'number', JSON.stringify(man.data).slice(0, 160));
// A change on the box reaches an open socket as a patch from the version the app holds to the new one.
const stream = await new Promise(resolve => {
    const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/app/v1`); const got = [];
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token }));
    ws.onmessage = async e => { const m = JSON.parse(e.data); got.push(m); if (m.t === 'hello') { const doc = (await req('/api/app/v1/surface/home', { token, csrf: false })).data; got.doc = doc; await req('/api/app/v1/fn/box.keepAlive', { method: 'POST', token, csrf: false, body: { inputs: { hours: 2 } } }); } if ((m.t === 'patch' || m.t === 'surface') && m.surface === 'home') { ws.close(); resolve(got); } };
    setTimeout(() => { ws.close(); resolve(got); }, 12000);
});
const hi = stream.find(m => m.t === 'hello'); const pt = stream.find(m => (m.t === 'patch' || m.t === 'surface') && m.surface === 'home');
check('hello carries seq and the manifest', hi && typeof hi.seq === 'number' && hi.manifest?.functions === fl.data.hash);
const applyOps = (doc, ops) => { const out = JSON.parse(JSON.stringify(doc)); for (const o of ops) { const parts = o.path.split('/').slice(1).map(x => x.replace(/~1/g, '/').replace(/~0/g, '~')); let cur = out; for (const k of parts.slice(0, -1)) cur = cur[k]; const last = parts.at(-1); if (Array.isArray(cur)) { const i = Number(last); if (o.op === 'add') cur.splice(i, 0, o.value); else if (o.op === 'remove') cur.splice(i, 1); else cur[i] = o.value; } else if (o.op === 'remove') delete cur[last]; else cur[last] = o.value; } return out; };
check('keeping the box on patches home on the socket, from the held version to one that hashes right', pt && (pt.t === 'surface' ? pt.version === verOf(pt.doc) : (pt.from === stream.doc.version && verOf({ ...applyOps(stream.doc, pt.ops), version: pt.to }) === pt.to)), pt ? `${pt.t} ${pt.from || ''}→${pt.to || pt.version}` : 'no patch');
check('box frames carry an increasing seq', stream.filter(m => typeof m.seq === 'number').every((m, i, a) => i === 0 || m.seq > a[i - 1].seq));
await req('/api/app/v1/fn/box.keepAliveClear', { method: 'POST', token, csrf: false, body: { inputs: {} } });
const pw = await req('/api/power?settle=0', { cookie });
check('the box does not auto-stop while the app was used in the last 15 minutes', pw.status === 200 && (pw.data.why === 'app' || pw.data.why === 'working'), pw.data.why);

// ---- nothing from the app runs as root without approve + root (contract v0.4) ----
const shellsNow = async () => (await req('/api/shells', { cookie })).data;
check('shell.new, shell.send and tunnel.open need a signature', (await Promise.all([['shell.new', {}], ['shell.send', { shell: 'x', text: 'id' }], ['tunnel.open', { port: 8999 }]].map(([fn, inputs]) => req(`/api/app/v1/fn/${fn}`, { method: 'POST', token, csrf: false, body: { inputs } })))).every(r => r.status === 403 || r.status === 409), 'unsigned');
check('the challenge says confirm for shell.new and tunnel.open', await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'fn', fn: 'shell.new', inputs: {} } }).then(r => r.data.key === 'confirm') && await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'fn', fn: 'tunnel.open', inputs: { port: 8999 } } }).then(r => r.data.key === 'confirm'));
const sn = await signedCall('shell.new', { agent: 'shell' }, P.cf);
const newName = sn.data?.open?.replace(/^shell\//, '');
const made = newName ? (await shellsNow()).find(x => x.name === newName) : null;
check('shell.new, signed, starts a plain shell as the agent user, never root', sn.status === 200 && made && made.runAs === 'agent', JSON.stringify(sn.data).slice(0, 160) + ` runAs=${made?.runAs}`);
await req('/api/shells', { method: 'POST', cookie, body: { name: 'apptest-root', kind: 'shell' } });
check('(a root shell exists for the next checks)', (await shellsNow()).some(x => x.name === 'apptest-root' && x.runAs === 'root'));
check('sending to an agent-user shell takes the confirm key', newName ? await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'fn', fn: 'shell.send', inputs: { shell: newName, text: 'echo hi' } } }).then(r => r.data.key === 'confirm') && (await signedCall('shell.send', { shell: newName, text: 'echo hi' }, P.cf)).status === 200 : false);
check('sending to a root shell takes the approve key', await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'fn', fn: 'shell.send', inputs: { shell: 'apptest-root', text: 'id' } } }).then(r => r.data.key === 'approve'));
check('a device not allowed to approve root cannot send to a root shell, even with the approval key', await signedCall('shell.send', { shell: 'apptest-root', text: 'id' }, P.ap).then(r => r.status === 403 && r.data.error?.code === 'approve_root_off'));
// A second phone, allowed to approve root.
const Rp = phone(); const rc = new URL((await allow(Rp, { approveRoot: true })).data.redirect).searchParams.get('code');
const rr = await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code: rc, verifier: Rp.verifier, sigPub: Rp.sigPub, confirmPub: Rp.confirmPub, approvePub: Rp.approvePub, kxPub: Rp.kxPub, name: 'Root phone' } });
const rid = JSON.parse(rr.data.payload).deviceId;
const rch = (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: rid } })).data; const rts = Date.now();
const rtok = (await req('/api/app/v1/session', { method: 'POST', csrf: false, body: { deviceId: rid, nonce: rch.nonce, ts: rts, sig: Rp.sign(`plato-session-v1|${rid}|${rch.nonce}|${rts}`) } })).data.token;
const rSigned = async (fn, inputs, key) => { const c = (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: rid, purpose: 'fn', fn, inputs } })).data; const t = Date.now(); const sig = b64(crypto.sign('sha256', Buffer.from(`plato-fn-v1|${rid}|${fn}|${crypto.createHash('sha256').update(D0.canonical(inputs), 'utf8').digest('hex')}|${c.nonce}|${t}`, 'utf8'), { key: key.privateKey, dsaEncoding: 'ieee-p1363' })); return req(`/api/app/v1/fn/${fn}`, { method: 'POST', token: rtok, csrf: false, body: { inputs, nonce: c.nonce, ts: t, sig } }); };
check('a root-shell send signed with the confirm key is refused', await rSigned('shell.send', { shell: 'apptest-root', text: 'id' }, Rp.cf).then(r => r.status === 403 && r.data.error?.code === 'sig'));
check('signed with the approval key on a root-approving device, it is sent', await rSigned('shell.send', { shell: 'apptest-root', text: 'true' }, Rp.ap).then(r => r.status === 200));
await req(`/api/devices/${rid}`, { method: 'DELETE', cookie });
for (const nm of ['apptest-root', newName].filter(Boolean)) await req(`/api/shells/${nm}`, { method: 'DELETE', cookie });
// Keys are compared as bytes: the same key written with different spare bits is still the same key.
const alt = k => { const last = k.slice(-1); const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'; const i = abc.indexOf(last); return k.slice(0, -1) + abc[(i & ~3) | ((i & 3) ^ 1)]; };
const Y = phone(); const yc = new URL((await allow({ ...Y, dk: b64(sha(Buffer.concat([Buffer.from(P.sigPub, 'base64url'), Buffer.from(Y.kxPub, 'base64url')]))) })).data.redirect).searchParams.get('code');
check('a paired key sent again with different spare bits is still refused as already paired', await req('/api/app/v1/pair/redeem', { method: 'POST', csrf: false, body: { code: yc, verifier: Y.verifier, sigPub: alt(P.sigPub), confirmPub: Y.confirmPub, kxPub: Y.kxPub } }).then(r => r.status === 409), alt(P.sigPub).slice(-3));
// PORTHOLE.md patterns that could take exponential time are refused.
const LV = await import('/opt/platopypus/server/lib/live.js');
check('safe patterns pass; nested quantifiers, backreferences and long patterns do not', LV.safePattern('[a-z ]{1,20}') && LV.safePattern('\\d{3}-\\d{4}') && !LV.safePattern('(a+)+$') && !LV.safePattern('(\\w+\\s?)*') && !LV.safePattern('(a|b)\\1') && !LV.safePattern('a'.repeat(201)));

// ---- v0.5: a tunnel to a port held by root needs approve + root; challenge:false only where nothing can escalate ----
const fdefs = Object.fromEntries((await req('/api/app/v1/functions', { token, csrf: false })).data.functions.map(f => [f.id, f]));
check('challenge:false on functions that can never need a signature, and never on ones that can', fdefs['box.keepAlive']?.challenge === false && fdefs['box.status']?.challenge === false && fdefs['shell.send']?.challenge === undefined && fdefs['svc.start']?.challenge === undefined && fdefs['tunnel.open']?.challenge === undefined && fdefs['box.powerOff']?.challenge === undefined);
const { spawn } = await import('node:child_process');
const rootSrv = spawn('python3', ['-m', 'http.server', '8977', '--bind', '127.0.0.1'], { stdio: 'ignore' });
const agentSrv = spawn('python3', ['-c', "import os,pwd,http.server;u=pwd.getpwnam('agent');os.setgid(u.pw_gid);os.setuid(u.pw_uid);http.server.test(HandlerClass=http.server.SimpleHTTPRequestHandler,port=8978,bind='127.0.0.1')"], { stdio: 'ignore', cwd: '/tmp' });
await new Promise(r => setTimeout(r, 1500));
const keyFor = async port => (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'fn', fn: 'tunnel.open', inputs: { port } } })).data.key;
check('a tunnel to a port root holds needs approve', await keyFor(8977) === 'approve');
check('a tunnel to a port the agent user holds needs only confirm', await keyFor(8978) === 'confirm');
check('a tunnel to a free port needs only confirm', await keyFor(8979) === 'confirm');
check('a device not allowed to approve root cannot open a tunnel to a root port', await signedCall('tunnel.open', { port: 8977 }, P.ap).then(r => r.status === 403 && r.data.error?.code === 'approve_root_off'));
rootSrv.kill(); agentSrv.kill();

// ---- terminals in the app: shell.attach (signed like shell.send) gives a one-time ticket for /ws/app/v1/shell/<name> ----
{
    const sa = await signedCall('shell.new', { agent: 'shell' }, P.cf); const tname = sa.data?.open?.replace(/^shell\//, '');
    await req('/api/shells', { method: 'POST', cookie, body: { name: 'apptest-root2', kind: 'shell' } });
    check('attaching to a root shell from a device without root approval is refused', await signedCall('shell.attach', { shell: 'apptest-root2' }, P.ap).then(r => r.status === 403 && r.data.error?.code === 'approve_root_off'));
    const at = await signedCall('shell.attach', { shell: tname }, P.cf);
    check('shell.attach on an agent-user shell, signed with the confirm key, gives a ticket and the socket path', at.status === 200 && at.data.data?.ticket && at.data.data.socket === `/ws/app/v1/shell/${tname}`, JSON.stringify(at.data).slice(0, 140));
    const term = (ticket, input) => new Promise(resolve => {
        const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/app/v1/shell/${encodeURIComponent(tname)}`); let out = ''; let ready = false;
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token, ticket, cols: 100, rows: 30 }));
        ws.onmessage = e => { if (typeof e.data === 'string') { const m = JSON.parse(e.data); if (m.type === 'ready') { ready = true; ws.send(JSON.stringify({ type: 'input', data: input })); } return; } out += Buffer.from(e.data).toString('utf8'); if (out.includes('app-terminal-ok')) { ws.close(); resolve({ ready, out }); } };
        ws.onclose = e => resolve({ ready, out, code: e.code });
        setTimeout(() => { ws.close(); resolve({ ready, out, timeout: true }); }, 8000);
    });
    const r1 = await term(at.data.data.ticket, 'echo app-terminal-$((40+2))-ok\r');
    check('the terminal opens with the ticket, takes input and streams output', r1.ready && /app-terminal-42-ok/.test(r1.out), r1.timeout ? 'timeout' : String(r1.code || ''));
    const r2 = await term(at.data.data.ticket, 'true\r');
    check('a ticket works once', !r2.ready && r2.code === 4401, String(r2.code));
    for (const nm of ['apptest-root2', tname].filter(Boolean)) await req(`/api/shells/${nm}`, { method: 'DELETE', cookie });
}

// ---- push: registered per device, sealed so only this phone can read it, signed by the box ----
{
    check('a bad APNs token is refused', await req('/api/app/v1/push/register', { method: 'POST', token, csrf: false, body: { apnsToken: 'nothex', env: 'sandbox' } }).then(r => r.status === 400 && r.data.error?.code === 'bad_input'));
    const reg = await req('/api/app/v1/push/register', { method: 'POST', token, csrf: false, body: { apnsToken: 'ab'.repeat(32), env: 'sandbox', mode: 'direct' } });
    check('push registers with an APNs token', reg.status === 200 && reg.data.env === 'sandbox');
    check('the device list shows push on, never the token', await req('/api/devices', { cookie }).then(r => { const d = r.data.items.find(x => x.id === id); return d?.push?.env === 'sandbox' && !JSON.stringify(d).includes('abab'); }));
    const pt = await req('/api/app/v1/push/test', { method: 'POST', token, csrf: false, body: {} });
    const pl = pt.data.payload || {};
    check('push/test without APNs keys says why and still returns the sealed payload', pt.status === 200 && pt.data.sent === false && /APNs|Vault|APNS/.test(pt.data.reason) && pl.v === 1 && /^n[0-9a-f]{16}$/.test(pl.id), pt.data.reason);
    const ctBytes = Buffer.from(pl.ct, 'base64url');
    const boxKey2 = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: hello.data.boxSig }, format: 'jwk' });
    check('the payload is signed by the box key over id|ts|sha256(ct)', crypto.verify(null, Buffer.from(`${pl.id}|${pl.ts}|${crypto.createHash('sha256').update(ctBytes).digest('hex')}`), boxKey2, Buffer.from(pl.sig, 'base64url')));
    const shared = crypto.diffieHellman({ privateKey: P.kx.privateKey, publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: hello.data.boxKx }, format: 'jwk' }) });
    const transcript = `plato-pair-v1|${id}|${P.sigPub}|${P.kxPub}|${hello.data.boxSig}|${hello.data.boxKx}`;
    const key = Buffer.from(crypto.hkdfSync('sha256', shared, crypto.createHash('sha256').update(transcript).digest(), Buffer.from('plato push v1'), 32));
    let plain = null; try { const d = crypto.createDecipheriv('chacha20-poly1305', key, ctBytes.subarray(0, 12), { authTagLength: 16 }); d.setAAD(Buffer.from(`${id}|${pl.id}|${pl.ts}`), { plaintextLength: ctBytes.length - 28 }); d.setAuthTag(ctBytes.subarray(ctBytes.length - 16)); plain = Buffer.concat([d.update(ctBytes.subarray(12, ctBytes.length - 16)), d.final()]); } catch (e) { plain = null; }
    check('the phone decrypts it with its own X25519 key (HKDF of the pairing transcript, ChaCha20-Poly1305)', !!plain && plain.length % 256 === 0 && JSON.parse(plain.toString('utf8').trimEnd()).title === 'PlatOpypus test', plain ? `${plain.length} bytes` : 'decrypt failed');
    const wrong = (() => { try { const d = crypto.createDecipheriv('chacha20-poly1305', key, ctBytes.subarray(0, 12), { authTagLength: 16 }); d.setAAD(Buffer.from(`dother|${pl.id}|${pl.ts}`), { plaintextLength: ctBytes.length - 28 }); d.setAuthTag(ctBytes.subarray(ctBytes.length - 16)); d.update(ctBytes.subarray(12, ctBytes.length - 16)); d.final(); return true; } catch { return false; } })();
    check('a payload replayed to another device id fails to open', wrong === false);
    check('push unregisters', await req('/api/app/v1/push/unregister', { method: 'POST', token, csrf: false, body: {} }).then(r => r.status === 200));
}

// ---- agent chat: send to a shell, read the conversation back (screen fallback for a plain shell) ----
{
    const sn = await signedCall('shell.new', { agent: 'shell' }, P.cf); const cname = sn.data?.open?.replace(/^shell\//, '');
    check('chat.send needs a signature like shell.send (confirm for an agent-user shell)', await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'fn', fn: 'chat.send', inputs: { shell: cname, text: 'echo chat-hello-$((6*7))' } } }).then(r => r.data.key === 'confirm'));
    const sent = await signedCall('chat.send', { shell: cname, text: 'echo chat-hello-$((6*7))' }, P.cf);
    await new Promise(r => setTimeout(r, 1200));
    const ch = await req(`/api/app/v1/chat/${cname}`, { token, csrf: false });
    check('the chat for a plain shell falls back to the screen, and shows what was sent', sent.status === 200 && ch.status === 200 && ch.data.source === 'screen' && /chat-hello-42/.test(ch.data.items[0]?.text || ''), ch.data.items?.[0]?.text?.slice(-80));
    const cs = await req(`/api/app/v1/surface/chat/${cname}`, { token, csrf: false });
    check('the chat surface has the conversation and a send form', cs.status === 200 && cs.data.body.some(n => n.id === 'chat.items') && cs.data.body.some(n => n.id === 'chat.send' && n.fn === 'chat.send'));
    check('chat.key accepts only the known keys', await signedCall('chat.key', { shell: cname, key: 'rm' }, P.cf).then(r => r.status === 400 && r.data.error?.field === 'key'));
    await req(`/api/shells/${cname}`, { method: 'DELETE', cookie });
}

// ---- the web bridge: the web app's API with the device token, row by row (default deny) ----
{
    const W = (path, opts = {}) => req(`/api/app/v1/web${path}`, { token, csrf: false, ...opts });
    const webSigned = async (method, path, inputs, key, body) => {
        const c = (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'web', fn: `web:${method}:${path.split('?')[0]}`, inputs } })).data; const t = Date.now();
        const sig = b64(crypto.sign('sha256', Buffer.from(`plato-fn-v1|${id}|web:${method}:${path.split('?')[0]}|${crypto.createHash('sha256').update(D0.canonical(inputs), 'utf8').digest('hex')}|${c.nonce}|${t}`, 'utf8'), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }));
        const r = await fetch(`${BASE}/api/app/v1/web${path}`, { method, headers: { authorization: `Plato ${token}`, 'X-Real-IP': `10.44.0.${++addrN & 255}`, 'X-Plato-Nonce': c.nonce, 'X-Plato-Ts': String(t), 'X-Plato-Sig': sig, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
        let data = null; const text = await r.text(); try { data = JSON.parse(text); } catch { data = text; } return { status: r.status, data, key: c.key };
    };
    const sh = await W('/api/shells');
    check('a listed read works through the bridge, with the version header', sh.status === 200 && Array.isArray(sh.data) && !!sh.headers.get('x-plato-version'));
    check('an unlisted route is not bridged (404), sign-in routes included', (await W('/api/login')).status === 404 && (await W('/api/security')).status === 404 && (await W('/api/agent/vault', { method: 'POST', body: {} })).status === 404);
    check('the state folder and /etc are refused at any scope', (await W(`/api/files?path=${encodeURIComponent('/root/.platopypus')}`)).status === 403 && (await W(`/api/files/read?path=${encodeURIComponent('/etc/hostname')}`)).status === 403);
    check('a key file is refused by name wherever it is', (await W(`/api/files/read?path=${encodeURIComponent('/root/.platopypus/token')}`)).status === 403);
    check('reading outside the work folders needs a signature', await W(`/api/files?path=${encodeURIComponent('/tmp')}`).then(r => r.status === 403 && ['nonce', 'sig'].includes(r.data.error?.code)));
    check('signed, the read outside the work folders goes through', (await webSigned('GET', `/api/files?path=${encodeURIComponent('/tmp')}`, { path: '/tmp' }, P.cf)).status === 200);
    const rootShell = await webSigned('POST', '/api/shells', { name: 'bridge-root', kind: 'shell' }, P.ap, { name: 'bridge-root', kind: 'shell' });
    check('a plain shell from the bridge is a root shell by default: approve + root, refused without root approval', rootShell.key === 'approve' && rootShell.status === 403 && rootShell.data.error?.code === 'approve_root_off');
    const agentShell = await webSigned('POST', '/api/shells', { name: 'bridge-agent', kind: 'shell', runAs: 'agent' }, P.cf, { name: 'bridge-agent', kind: 'shell', runAs: 'agent' });
    check('an agent-user shell from the bridge takes the confirm key and is created by the web handler', agentShell.key === 'confirm' && agentShell.status === 201, JSON.stringify(agentShell.data).slice(0, 120));
    check('deleting a shell without a signature is refused', (await W('/api/shells/bridge-agent', { method: 'DELETE' })).status === 403);
    check('signed, it is deleted', (await webSigned('DELETE', '/api/shells/bridge-agent', {}, P.cf)).status === 200);
    check('secrets need vault.reveal (no device has it yet)', await W('/api/creds?values=1').then(r => r.status === 403 && r.data.error?.code === 'scope') && (await W('/api/creds')).status === 200);
    check('a cookie on the bridge is refused', (await req('/api/app/v1/web/api/shells', { cookie, csrf: false })).status === 400);
    // build order 3: services
    const key = async (method, path, inputs) => (await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id, purpose: 'web', fn: `web:${method}:${path}`, inputs } })).data.key;
    check('services lists read through the bridge', (await W('/api/servers')).status === 200 && (await W('/api/live')).status === 200 && (await W('/api/tunnels')).status === 200 && (await W('/api/docker')).status !== 404);
    check('running a command as a server is a root decision', await key('POST', '/api/servers/run', { name: 'x', cmd: ['true'] }) === 'approve' && (await webSigned('POST', '/api/servers/run', { name: 'x', cmd: ['true'] }, P.ap, { name: 'x', cmd: ['true'] })).data.error?.code === 'approve_root_off');
    check('docker run, compose up and app installs are root decisions', await key('POST', '/api/docker/run', {}) === 'approve' && await key('POST', '/api/docker/compose/x/up', {}) === 'approve' && await key('POST', '/api/docker/apps/x', {}) === 'approve');
    check('a tunnel to a free port takes the confirm key; closing one too', await key('POST', '/api/tunnels', { port: 8991 }) === 'confirm' && await key('DELETE', '/api/tunnels/8991', {}) === 'confirm');
    // build order 4: files, git, projects
    check('zipping or downloading a folder that holds protected files is refused', (await W(`/api/files/zip/plan?path=${encodeURIComponent('/')}`)).status === 403 && (await W(`/api/files/download?path=${encodeURIComponent('/root')}`)).status === 403);
    check('zipping a work folder is fine', (await W(`/api/files/zip/plan?path=${encodeURIComponent('Projects')}`)).status === 200);
    check('move, trash and public transfer links need a signature', await key('POST', '/api/files/move', { path: 'Projects/a', to: 'Projects/b' }) === 'confirm' && await key('POST', '/api/files/trash', { path: 'Projects/a' }) === 'confirm' && await key('POST', '/api/files/transfer', { path: 'Projects' }) === 'confirm');
    check('a transfer link to a protected path is refused outright', (await W('/api/files/transfer', { method: 'POST', body: { path: '/root/.platopypus/vault.key' } })).status === 403);
    check('git status reads; commit, push and clone take the confirm key', (await W(`/api/git/status?path=${encodeURIComponent('Projects')}`)).status !== 404 && await key('POST', '/api/git/push', { path: 'Projects/x' }) === 'confirm' && await key('POST', '/api/git/clone', { repo: 'x', dest: 'Projects/x' }) === 'confirm');
    check('code-server passwords are secrets', await W('/api/codeserver/password', { method: 'POST', body: {} }).then(r => r.status === 403 && r.data.error?.code === 'scope'));
}

// ---- the box name ----
await req('/api/devices/box-name', { method: 'PUT', cookie, body: { name: 'Test box' } });
check('the box name set in Security is what hello shows', (await req('/api/app/v1/hello', { csrf: false })).data.name === 'Test box');
await req('/api/devices/box-name', { method: 'PUT', cookie, body: { name: '' } });
check('cleared, hello falls back to the host name', (await req('/api/app/v1/hello', { csrf: false })).data.name !== 'Test box');

// ---- in the Security list, then removed ----
const list = await req('/api/devices', { cookie });
check('the device is listed under Security with its model', list.status === 200 && list.data.items.some(d => d.id === id && d.model === 'iPhone 17 Pro' && !('sigPub' in d)));
const closed = new Promise(r => { s1.ws.onclose = e => r(e.code); setTimeout(() => r('still open'), 3000); });
const rv = await req(`/api/devices/${id}`, { method: 'DELETE', cookie });
check('removing it closes its open socket at once', rv.status === 200 && (await closed) === 4001);
check('and its token is refused on the next request', (await req('/api/app/v1/me', { token, csrf: false })).status === 401);
check('and it cannot sign in again (device_unknown: the app shows connect again)', await req('/api/app/v1/challenge', { method: 'POST', csrf: false, body: { deviceId: id } }).then(r => r.status === 401 && r.data.error?.code === 'device_unknown'));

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
