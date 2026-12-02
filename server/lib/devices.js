// Devices: phones running the PlatOpypus app, paired with this box (contract: docs/APP-CONTRACT.md, v0.1).
//
// Pairing: the app opens /app/connect in the system browser with a PKCE challenge and dk = SHA-256(sigPub‖kxPub). A
// signed-in, recently verified user taps Allow; the box makes a one-time code (60 s, bound to the challenge and dk) and
// sends the browser to plato://connected?code&state. The app redeems the code with the verifier and its public keys.
// From then on it signs in by signing a box nonce with its device key (P-256, Secure Enclave) and gets a 10-minute
// token, which only /api/app/v1/* and /ws/app/v1 accept. Actions that need presence are signed per call.
//
// State: <state>/devices/ (0700): box.key (the box's Ed25519 signing and X25519 key-exchange keys, made once, 0600) and
// devices.json (0600). Codes, nonces and tokens live in memory only: a restart makes the app sign in again.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { config } from './config.js';
import { log } from './log.js';
import * as audit from './audit.js';

const dir = path.join(config.state, 'devices');
const keyFile = path.join(dir, 'box.key');
const listFile = path.join(dir, 'devices.json');
export const CODE_MS = 60_000, NONCE_MS = 60_000, TOKEN_MS = 10 * 60_000, SKEW_MS = 120_000, STEP_UP_MS = 10 * 60_000;
export const SCOPES = ['read', 'act', 'act.confirm', 'approve', 'vault.reveal'];

// Errors carry the contract's code (bad_input, code_invalid, token, device_unknown, nonce, sig, scope, state, rate).
function httpError(status, message, code = status === 429 ? 'rate' : status === 409 ? 'state' : 'bad_input') { const e = new Error(message); e.status = status; e.code = code; return e; }
const b64 = b => Buffer.from(b).toString('base64url');
const B64URL = /^[A-Za-z0-9_-]+$/;
function unb64(s, what = 'value') { if (typeof s !== 'string' || !s || !B64URL.test(s)) throw httpError(400, `Bad ${what}.`); return Buffer.from(s, 'base64url'); }
const sha256 = b => crypto.createHash('sha256').update(b).digest();
const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
function writeSecret(file, data) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); try { fs.chmodSync(dir, 0o700); } catch { /* not ours */ } const t = `${file}.tmp`; fs.writeFileSync(t, data, { mode: 0o600 }); fs.renameSync(t, file); }

// ---------- the box's own keys ----------
let box = null;
export function fingerprint(pub) { const h = sha256(pub).subarray(0, 8).toString('hex').toUpperCase(); return `${h.slice(0, 8)}-${h.slice(8)}`; }
export function boxKeys() {
    if (box) return box;
    let k = null; try { k = JSON.parse(fs.readFileSync(keyFile, 'utf8')); } catch { /* first run */ }
    if (!k?.sig?.d || !k?.kx?.d) {
        k = { created: Date.now(), sig: crypto.generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }), kx: crypto.generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' }) };
        writeSecret(keyFile, JSON.stringify(k)); log('devices', 'made the box keys');
    }
    const sigPub = Buffer.from(k.sig.x, 'base64url'), kxPub = Buffer.from(k.kx.x, 'base64url');
    box = { sigPriv: crypto.createPrivateKey({ key: k.sig, format: 'jwk' }), kxPriv: crypto.createPrivateKey({ key: k.kx, format: 'jwk' }), sigPub, kxPub, fingerprint: fingerprint(sigPub) };
    return box;
}
// The name the app shows (display only: the app keys on the fingerprint). Set in More, Security; else PLATO_BOX_NAME; else the host name.
const nameFile = path.join(dir, 'name.json');
export const boxName = () => { try { const n = JSON.parse(fs.readFileSync(nameFile, 'utf8')).name; if (n) return n; } catch { /* not set */ } return process.env.PLATO_BOX_NAME || os.hostname(); };
export function setBoxName(name) { const n = clip(name, 40); writeSecret(nameFile, JSON.stringify({ name: n })); try { fs.chmodSync(nameFile, 0o644); } catch { /* fine */ } return boxName(); }
export function boxPublic() { const k = boxKeys(); return { boxSig: b64(k.sigPub), boxKx: b64(k.kxPub), fingerprint: k.fingerprint }; }
// {"payload":"<json>","sig":"<Ed25519 over the UTF-8 payload>"}
export function signed(obj) { const payload = JSON.stringify(obj); return { payload, sig: b64(crypto.sign(null, Buffer.from(payload, 'utf8'), boxKeys().sigPriv)) }; }

// ---------- device keys ----------
function p256(raw) {
    const b = unb64(raw, 'P-256 key'); if (b.length !== 65 || b[0] !== 4) throw httpError(400, 'A P-256 key is 65 bytes, X9.63 uncompressed.');
    try { return crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64(b.subarray(1, 33)), y: b64(b.subarray(33)) }, format: 'jwk' }); } catch { throw httpError(400, 'That P-256 key is not on the curve.'); }
}
function x25519(raw) {
    const b = unb64(raw, 'X25519 key'); if (b.length !== 32) throw httpError(400, 'An X25519 key is 32 bytes.');
    try { crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: b64(b) }, format: 'jwk' }); } catch { throw httpError(400, 'Bad X25519 key.'); }
    return b;
}
export function verifyP256(pubRaw, text, sig) {
    try { const s = unb64(sig, 'signature'); if (s.length !== 64) return false; return crypto.verify('sha256', Buffer.from(text, 'utf8'), { key: p256(pubRaw), dsaEncoding: 'ieee-p1363' }, s); } catch { return false; }
}
// RFC 8785 (JCS) for the values the contract allows: strings, booleans, null, safe integers, arrays, objects.
export function canonical(v) {
    if (v === null || typeof v === 'boolean') return JSON.stringify(v);
    if (typeof v === 'string') return JSON.stringify(v);
    if (typeof v === 'number') { if (!Number.isSafeInteger(v)) throw httpError(400, 'Inputs may hold integers only, no fractions.'); return String(v); }
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
    throw httpError(400, 'Inputs hold a value JSON cannot carry.');
}

// ---------- the registry ----------
let devices = null;
function load() { if (!devices) { try { devices = JSON.parse(fs.readFileSync(listFile, 'utf8')); } catch { devices = {}; } } return devices; }
function save() { writeSecret(listFile, JSON.stringify(load(), null, 2)); }
const view = d => ({ id: d.id, name: d.name, model: d.model, os: d.os, appVersion: d.appVersion, scopes: d.scopes, approveRoot: !!d.approveRoot, created: d.created, lastSeen: d.lastSeen, allowedFrom: d.allowedFrom || '', push: d.push ? { env: d.push.env, at: d.push.at } : null, key: fingerprint(Buffer.from(d.sigPub, 'base64url')) });
export function setPush(id, push) { const d = load()[id]; if (!d) return; if (push) d.push = push; else delete d.push; save(); }
export function list() { return Object.values(load()).map(view).sort((a, b) => b.created - a.created); }
export function get(id) { return load()[id] || null; }

// ---------- pairing ----------
const codes = new Map();      // code → { challenge, dk, name, model, approveRoot, by, addr, exp }
const nonces = new Map();     // nonce → { deviceId, purpose, fn, exp }
const tokens = new Map();     // token → { deviceId, exp }
const sockets = new Map();    // deviceId → Set(ws)
const foreground = new Map(); // deviceId → last time the app said it was in the foreground
function sweep() { const now = Date.now(); for (const m of [codes, nonces, tokens]) for (const [k, v] of m) if (v.exp < now) m.delete(k); }
setInterval(sweep, 30_000).unref?.();

export const STATE_RE = /^[A-Za-z0-9_-]{8,256}$/;
const HASH_RE = /^[A-Za-z0-9_-]{43}$/;
// The user tapped Allow on /app/connect (signed in, verified in the last 10 minutes: checked by the caller).
export function allow({ state, challenge, dk, name, model, approveRoot = false }, { by, addr }) {
    if (!STATE_RE.test(String(state || ''))) throw httpError(400, 'Bad state.');
    if (!HASH_RE.test(String(challenge || ''))) throw httpError(400, 'Bad PKCE challenge (S256, base64url).');
    if (!HASH_RE.test(String(dk || ''))) throw httpError(400, 'Bad device key hash.');
    sweep(); if (codes.size > 50) throw httpError(429, 'Too many connections waiting. Try again in a minute.');
    const code = b64(crypto.randomBytes(32));
    codes.set(code, { challenge, dk, name: clip(name, 60) || 'iPhone', model: clip(model, 60), approveRoot: approveRoot === true, by: clip(by, 80), addr: clip(addr, 80), exp: Date.now() + CODE_MS });
    audit.record('credential', 'device-allowed', { actor: by, via: 'app connect', what: `${clip(name, 60) || 'iPhone'}${model ? ` (${clip(model, 60)})` : ''} from ${addr}` });
    return { redirect: `plato://connected?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}` };
}
export function cancelRedirect(state) { if (!STATE_RE.test(String(state || ''))) throw httpError(400, 'Bad state.'); return `plato://connected?error=cancelled&state=${encodeURIComponent(state)}`; }

export function redeem(body = {}, { addr = '' } = {}) {
    const c = codes.get(String(body.code || '')); codes.delete(String(body.code || ''));   // single use, whatever happens next
    if (!c || c.exp < Date.now()) throw httpError(400, 'That code is not valid or has expired. Connect again.', 'code_invalid');
    const verifier = String(body.verifier || '');
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || b64(sha256(Buffer.from(verifier, 'ascii'))) !== c.challenge) throw httpError(400, 'The PKCE verifier does not match.', 'code_invalid');
    // Keys are compared and stored as their decoded bytes (re-encoded), never as the text the app sent.
    p256(body.sigPub); const kx = x25519(body.kxPub); const sig = unb64(body.sigPub);
    const norm = k => (k ? b64(unb64(k)) : k); for (const k of ['sigPub', 'confirmPub', 'approvePub', 'kxPub']) if (body[k]) body[k] = norm(body[k]);
    if (b64(sha256(Buffer.concat([sig, kx]))) !== c.dk) throw httpError(400, 'These keys are not the ones this code was made for.', 'code_invalid');
    // v0.3: three Secure Enclave keys. sigPub signs sessions only; confirmPub (user presence) signs act.confirm; approvePub (biometry) signs approvals.
    if (!body.confirmPub) throw httpError(400, 'confirmPub is needed (the user-presence key for confirmed actions).', 'bad_input');
    p256(body.confirmPub); if (body.approvePub) p256(body.approvePub);
    { const ks = [body.sigPub, body.confirmPub, body.approvePub].filter(Boolean).map(k => unb64(k).toString('hex')); if (new Set(ks).size !== ks.length) throw httpError(400, 'The session, confirm and approve keys must be different keys.', 'bad_input'); }
    const same = (a, b) => !!a && !!b && unb64(a).equals(unb64(b));
    if (Object.values(load()).some(d => same(d.sigPub, body.sigPub) || same(d.confirmPub, body.confirmPub) || same(d.approvePub, body.approvePub))) throw httpError(409, 'This device key is already paired.');
    const id = `d${crypto.randomBytes(8).toString('hex')}`;
    const d = {
        id, name: c.name || clip(body.name, 60) || 'iPhone', model: c.model || clip(body.model, 60), os: clip(body.os, 40), appVersion: clip(body.appVersion, 40),
        sigPub: body.sigPub, confirmPub: body.confirmPub, ...(body.approvePub ? { approvePub: body.approvePub } : {}), kxPub: body.kxPub,
        scopes: ['read', 'act', 'act.confirm', ...(body.approvePub ? ['approve'] : [])], approveRoot: !!(c.approveRoot && body.approvePub),
        created: Date.now(), lastSeen: Date.now(), allowedBy: c.by, allowedFrom: c.addr,
    };
    load()[id] = d; save();
    log('devices', `paired ${d.name} (${id}) from ${addr}`);
    audit.record('credential', 'device-paired', { actor: `device ${d.name}`, id, via: 'app', what: `${d.name}${d.model ? ` (${d.model})` : ''}, ${d.scopes.join(' ')}${d.approveRoot ? ', approves root' : ''}, from ${addr}` });
    const k = boxPublic();
    return { device: view(d), reply: signed({ deviceId: id, scopes: d.scopes, approveRoot: d.approveRoot, box: { name: boxName(), fingerprint: k.fingerprint, boxSig: k.boxSig, boxKx: k.boxKx }, ts: Date.now() }) };
}

// ---------- signing in, and signed calls ----------
const FN_RE = /^[\w.:-]{1,120}$/;
// purpose fn: the nonce is bound to the function and to sha256hex(JCS(inputs)), so it signs exactly one call.
export function challenge({ deviceId, purpose = 'session', fn = null, inputs = undefined } = {}) {
    const d = get(String(deviceId || '')); if (!d) throw httpError(401, 'Unknown device: connect it again.', 'device_unknown');
    if (!['session', 'fn', 'web'].includes(purpose)) throw httpError(400, 'purpose is "session", "fn" or "web".');
    if (purpose === 'fn' && !FN_RE.test(String(fn || ''))) throw httpError(400, 'Name the function this nonce is for.');
    // The web bridge: fn is "web:<METHOD>:<path>", inputs the JSON body (or the query, for a GET). Stored as a fn nonce.
    if (purpose === 'web') { if (!/^web:(GET|POST|PUT|PATCH|DELETE):\/api\/[\w./%:@~-]{1,200}$/.test(String(fn || ''))) throw httpError(400, 'fn: web:<METHOD>:<path>.'); purpose = 'fn'; }
    sweep(); if ([...nonces.values()].filter(n => n.deviceId === d.id).length >= 20) throw httpError(429, 'Too many nonces waiting for this device.');
    const inputsHash = purpose === 'fn' ? crypto.createHash('sha256').update(canonical(inputs ?? {}), 'utf8').digest('hex') : null;
    const nonce = b64(crypto.randomBytes(32)); nonces.set(nonce, { deviceId: d.id, purpose, fn: purpose === 'fn' ? fn : null, inputsHash, exp: Date.now() + NONCE_MS });
    return { nonce, ts: Date.now() };
}
function takeNonce(nonce, deviceId, purpose, fn = null, inputsHash = null) {
    const n = nonces.get(String(nonce || '')); nonces.delete(String(nonce || ''));
    if (!n || n.exp < Date.now() || n.deviceId !== deviceId || n.purpose !== purpose || (purpose === 'fn' && (n.fn !== fn || n.inputsHash !== inputsHash))) throw httpError(403, 'That nonce is not valid (expired, used, or for something else). Ask for a new one.', 'nonce');
}
function fresh(ts) { if (typeof ts !== 'number' || Math.abs(Date.now() - ts) > SKEW_MS) throw httpError(403, 'The signed time is too far from the box clock.', 'nonce'); }

export function session({ deviceId, nonce, ts, sig } = {}) {
    const d = get(String(deviceId || '')); if (!d) throw httpError(401, 'Unknown device: connect it again.', 'device_unknown');
    takeNonce(nonce, d.id, 'session'); fresh(ts);
    if (!verifyP256(d.sigPub, `plato-session-v1|${d.id}|${nonce}|${ts}`, sig)) { audit.record('credential', 'device-refused', { actor: `device ${d.name}`, id: d.id, via: 'app', what: 'bad session signature' }); throw httpError(403, 'The signature does not verify.', 'sig'); }
    const token = b64(crypto.randomBytes(32)); const exp = Date.now() + TOKEN_MS; tokens.set(token, { deviceId: d.id, exp });
    const quiet = Date.now() - (d.lastSeen || 0) < 30 * 60_000; d.lastSeen = Date.now(); save();
    if (!quiet) audit.record('credential', 'device-session', { actor: `device ${d.name}`, id: d.id, via: 'app' });
    return { token, expires: exp };
}
// key confirm (confirmPub, user presence) or approve (approvePub, biometry): the call is signed with a nonce made for
// this function and these inputs.
export function verifyCall(device, fnId, inputs, { nonce, ts, sig } = {}, key = 'confirm') {
    const digest = crypto.createHash('sha256').update(canonical(inputs ?? {}), 'utf8').digest('hex');
    takeNonce(nonce, device.id, 'fn', fnId, digest); fresh(ts);
    const pub = key === 'approve' ? device.approvePub : device.confirmPub;
    if (!pub) throw httpError(403, key === 'approve' ? 'This device has no approval key.' : 'This device was paired before confirm keys: connect it again.', 'scope');
    if (!verifyP256(pub, `plato-fn-v1|${device.id}|${fnId}|${digest}|${nonce}|${ts}`, sig)) throw httpError(403, 'The signature does not verify.', 'sig');
    return true;
}

// Authorization: Plato <token>. Returns { device, token } or null.
export function fromRequest(req) {
    const m = String(req.headers.authorization || '').match(/^Plato ([A-Za-z0-9_-]{43})$/); if (!m) return null;
    return fromToken(m[1]);
}
export function fromToken(token) {
    const t = tokens.get(String(token || '')); if (!t) return null;
    if (t.exp < Date.now()) { tokens.delete(token); return null; }
    const device = get(t.deviceId); if (!device) { tokens.delete(token); return null; }
    return { device, token };
}
export function signOut(token) { tokens.delete(token); }

// ---------- sockets and heartbeats ----------
export function attach(deviceId, ws) { if (!sockets.has(deviceId)) sockets.set(deviceId, new Set()); sockets.get(deviceId).add(ws); ws.on('close', () => sockets.get(deviceId)?.delete(ws)); }
export function heartbeat(deviceId, fg) { if (fg) foreground.set(deviceId, Date.now()); }
export function ownerSeen(deviceId) { foreground.set(deviceId, Date.now()); }
// When an app was last in the foreground on any device (activity.js keeps the box up within 15 minutes of it).
export function lastForeground() { return Math.max(0, ...foreground.values()); }
export function broadcast(msg) { const s = JSON.stringify(msg); for (const set of sockets.values()) for (const ws of set) { try { ws.send(s); } catch { /* closing */ } } }

// ---------- revoking ----------
export function revoke(id, { by = 'you' } = {}) {
    const d = get(String(id || '')); if (!d) throw httpError(404, 'No such device.');
    delete load()[d.id]; save();
    for (const [k, t] of tokens) if (t.deviceId === d.id) tokens.delete(k);
    for (const [k, n] of nonces) if (n.deviceId === d.id) nonces.delete(k);
    for (const ws of sockets.get(d.id) || []) { try { ws.close(4001, 'device removed'); } catch { /* gone */ } }
    sockets.delete(d.id); foreground.delete(d.id);
    log('devices', `removed ${d.name} (${d.id})`);
    audit.record('credential', 'device-revoked', { actor: by, id: d.id, via: 'security', what: d.name });
    return { removed: d.id };
}
