// Push to the phone app (contract v0 C): end-to-end encrypted, sent straight to Apple with the owner's APNs key.
//
// Each device registers its APNs token (POST /api/app/v1/push/register). A notification is the JCS of
// {title, body, thread?, category?, actions?:[{fn,title,inputs?}], open?, source}, padded with spaces to 256-byte
// buckets, sealed with ChaCha20-Poly1305 under a key only that phone and this box share:
//   pushKey = HKDF-SHA256(X25519(B_kx, D_kx), salt = SHA-256(transcript), info "plato push v1", 32 bytes)
//   transcript = "plato-pair-v1|<deviceId>|<b64 sigPub>|<b64 kxPub>|<b64 B_sig>|<b64 B_kx>"
// and sent as p = {v:1, id, ts, ct, sig}: ct = b64(nonce(12) ‖ ciphertext ‖ tag) with associated data "<deviceId>|<id>|<ts>",
// sig = Ed25519(B_sig) over "<id>|<ts>|<sha256 hex of the ct bytes>". Apple sees only "New notification"; the app's
// notification service extension decrypts and shows the real one.
//
// APNs: Vault, general scope: APNS_KEY_P8 (the .p8 file's text), APNS_KEY_ID, APNS_TEAM_ID and APNS_TOPIC (the app's
// bundle id). Without them nothing is sent (push/test still returns the sealed payload).
import crypto from 'node:crypto';
import http2 from 'node:http2';
import { config } from './config.js';
import { log } from './log.js';
import * as T from './devices.js';
import * as vault from './vault.js';
import * as audit from './audit.js';

const b64 = b => Buffer.from(b).toString('base64url');
const sha256 = b => crypto.createHash('sha256').update(b).digest();
function httpError(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }

// ---------- the key and the seal ----------
export function pushKey(device) {
    const box = T.boxKeys();
    const shared = crypto.diffieHellman({ privateKey: box.kxPriv, publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: device.kxPub }, format: 'jwk' }) });
    const transcript = `plato-pair-v1|${device.id}|${device.sigPub}|${device.kxPub}|${b64(box.sigPub)}|${b64(box.kxPub)}`;
    return Buffer.from(crypto.hkdfSync('sha256', shared, sha256(Buffer.from(transcript, 'utf8')), Buffer.from('plato push v1'), 32));
}
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function message(m) {
    const out = { title: clip(m.title || 'PlatOpypus', 120), body: clip(m.body || '', 1200), source: clip(m.source || 'box', 60) };
    if (m.thread) out.thread = clip(m.thread, 60);
    if (m.category) out.category = clip(m.category, 40);
    if (m.open) out.open = clip(m.open, 200);
    if (Array.isArray(m.actions) && m.actions.length) out.actions = m.actions.slice(0, 3).map(a => ({ fn: String(a.fn), title: clip(a.title, 40), ...(a.inputs ? { inputs: a.inputs } : {}) }));
    return out;
}
export function seal(device, m) {
    const id = `n${crypto.randomBytes(8).toString('hex')}`; const ts = Date.now();
    let plain = Buffer.from(T.canonical(message(m)), 'utf8');
    const padded = Math.ceil((plain.length + 1) / 256) * 256; plain = Buffer.concat([plain, Buffer.alloc(padded - plain.length, 0x20)]);
    const nonce = crypto.randomBytes(12);
    const c = crypto.createCipheriv('chacha20-poly1305', pushKey(device), nonce, { authTagLength: 16 });
    c.setAAD(Buffer.from(`${device.id}|${id}|${ts}`, 'utf8'), { plaintextLength: plain.length });
    const ctBytes = Buffer.concat([nonce, c.update(plain), c.final(), c.getAuthTag()]);
    const sig = b64(crypto.sign(null, Buffer.from(`${id}|${ts}|${sha256(ctBytes).toString('hex')}`, 'utf8'), T.boxKeys().sigPriv));
    return { v: 1, id, ts, ct: b64(ctBytes), sig };
}

// ---------- APNs ----------
async function apnsConfig() {
    const env = await vault.envFor(config.root, { project: 'none' }).catch(() => ({}));
    const p8 = env.APNS_KEY_P8, kid = env.APNS_KEY_ID, team = env.APNS_TEAM_ID, topic = env.APNS_TOPIC;
    if (!p8 || !kid || !team || !topic) return null;
    return { p8: p8.includes('BEGIN') ? p8 : `-----BEGIN PRIVATE KEY-----\n${p8.replace(/\s+/g, '')}\n-----END PRIVATE KEY-----`, kid, team, topic };
}
let jwtCache = { at: 0, token: '', kid: '' };
function jwt(c) {
    if (jwtCache.token && jwtCache.kid === c.kid && Date.now() - jwtCache.at < 50 * 60_000) return jwtCache.token;
    const head = b64(JSON.stringify({ alg: 'ES256', kid: c.kid })); const claims = b64(JSON.stringify({ iss: c.team, iat: Math.floor(Date.now() / 1000) }));
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: crypto.createPrivateKey(c.p8), dsaEncoding: 'ieee-p1363' });
    jwtCache = { at: Date.now(), token: `${head}.${claims}.${b64(sig)}`, kid: c.kid };
    return jwtCache.token;
}
function apnsPost(c, envName, token, body, { collapse, thread } = {}) {
    const host = envName === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com';
    return new Promise((resolve, reject) => {
        const s = http2.connect(host); s.on('error', reject);
        const req = s.request({ ':method': 'POST', ':path': `/3/device/${token}`, authorization: `bearer ${jwt(c)}`, 'apns-topic': c.topic, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-expiration': String(Math.floor(Date.now() / 1000) + 86400), ...(collapse ? { 'apns-collapse-id': collapse } : {}) });
        let data = ''; let status = 0;
        req.on('response', h => { status = h[':status']; }); req.setEncoding('utf8'); req.on('data', d => { data += d; });
        req.on('end', () => { s.close(); resolve({ status, reason: (() => { try { return JSON.parse(data).reason; } catch { return ''; } })() }); });
        req.on('error', e => { s.close(); reject(e); });
        req.setTimeout(15000, () => { req.close(); s.close(); reject(new Error('APNs timed out')); });
        req.end(JSON.stringify(body)); void thread;
    });
}

// ---------- sending ----------
export async function sendTo(device, m) {
    if (!device.push?.token) return { sent: false, reason: 'not registered' };
    const p = seal(device, m);
    const c = await apnsConfig(); if (!c) return { sent: false, reason: 'no APNs key in the Vault (APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID, APNS_TOPIC)', payload: p };
    const body = { aps: { alert: { title: 'PlatOpypus', body: 'New notification' }, 'mutable-content': 1, sound: 'default', ...(m.thread ? { 'thread-id': String(m.thread).slice(0, 60) } : {}), ...(m.category ? { category: String(m.category).slice(0, 40) } : {}) }, p };
    try {
        const r = await apnsPost(c, device.push.env, device.push.token, body, { collapse: m.collapse });
        if (r.status === 410 || r.reason === 'BadDeviceToken' || r.reason === 'Unregistered') { T.setPush(device.id, null); log('push', `${device.name}: token no longer valid (${r.reason || r.status}); unregistered`); }
        if (r.status !== 200) return { sent: false, reason: `APNs ${r.status}${r.reason ? ` ${r.reason}` : ''}`, payload: p };
        return { sent: true, id: p.id };
    } catch (e) { return { sent: false, reason: e.message, payload: p }; }
}
export async function sendAll(m) {
    const out = [];
    for (const d of T.list()) { const full = T.get(d.id); if (full?.push?.token) out.push(await sendTo(full, m).catch(e => ({ sent: false, reason: e.message }))); }
    return out;
}
export function register(device, { apnsToken, env = 'production', mode = 'direct' } = {}) {
    if (!/^[0-9a-fA-F]{64,200}$/.test(String(apnsToken || ''))) throw httpError(400, 'bad_input', 'apnsToken: the hex device token from APNs.');
    if (!['sandbox', 'production'].includes(env)) throw httpError(400, 'bad_input', 'env: sandbox or production.');
    if (mode !== 'direct') throw httpError(400, 'bad_input', 'mode: only "direct" for now (the relay comes later).');
    T.setPush(device.id, { token: String(apnsToken).toLowerCase(), env, mode, at: Date.now() });
    audit.record('credential', 'device-push', { actor: `device ${device.name}`, id: device.id, via: 'app', what: `push registered (${env})` });
    return { ok: true, env, mode };
}
export function unregister(device) { T.setPush(device.id, null); return { ok: true }; }
