// Web Push to the PlatOpypus web app (the PWA): the notification channel that needs no Apple developer account.
// Standard Web Push: VAPID (RFC 8292) to identify the box, aes128gcm (RFC 8291) so the push service cannot read the
// message. The payload is Declarative Web Push JSON ({web_push: 8030, notification: {title, body, navigate}}): iOS 18.4+
// shows it directly, older browsers hand it to the service worker (web/sw.js), which shows the same thing.
//
// Lock screens show the text, so it stays short and never carries secrets or commands ("Root request from Claude in
// parle", not the command); the details are behind sign-in. A tap opens the web app at a deep link (/#approvals,
// /#shell/<name>, /#task/<id>), which also offers "Open in app". Keys: <state>/push/vapid.json (made once, 0600).
// Subscriptions: <state>/push/subs.json. A 404 or 410 from the push service drops a subscription.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { log } from './log.js';

const dir = path.join(config.state, 'push');
const keyFile = path.join(dir, 'vapid.json');
const subsFile = path.join(dir, 'subs.json');
const b64 = b => Buffer.from(b).toString('base64url');
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function writeSecret(f, data) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const t = `${f}.tmp`; fs.writeFileSync(t, data, { mode: 0o600 }); fs.renameSync(t, f); }

// ---------- VAPID ----------
let vapid = null;
function keys() {
    if (vapid) return vapid;
    let k = null; try { k = JSON.parse(fs.readFileSync(keyFile, 'utf8')); } catch { /* first use */ }
    if (!k?.jwk?.d) { const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }); k = { jwk: kp.privateKey.export({ format: 'jwk' }), created: Date.now() }; writeSecret(keyFile, JSON.stringify(k)); log('push', 'made the web push (VAPID) keys'); }
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(k.jwk.x, 'base64url'), Buffer.from(k.jwk.y, 'base64url')]);
    vapid = { priv: crypto.createPrivateKey({ key: k.jwk, format: 'jwk' }), publicKey: b64(pub) };
    return vapid;
}
export const publicKey = () => keys().publicKey;
const contact = () => process.env.PLATO_PUSH_CONTACT || 'https://github.com/sebasouthwell/platopypus';
function vapidAuth(endpoint) {
    const aud = new URL(endpoint).origin;
    const head = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' })); const claims = b64(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact() }));
    const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: keys().priv, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${head}.${claims}.${b64(sig)}, k=${keys().publicKey}`;
}

// ---------- RFC 8291 (aes128gcm) ----------
export function encrypt(sub, payload) {
    const uaPublic = Buffer.from(sub.keys.p256dh, 'base64url'); const auth = Buffer.from(sub.keys.auth, 'base64url');
    if (uaPublic.length !== 65 || auth.length < 16) throw httpError(400, 'Bad subscription keys.');
    const as = crypto.createECDH('prime256v1'); as.generateKeys(); const asPublic = as.getPublicKey();
    const shared = as.computeSecret(uaPublic);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
    const salt = crypto.randomBytes(16);
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const plain = Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([2])]);   // one record, last-record delimiter
    const c = crypto.createCipheriv('aes-128-gcm', cek, nonce); const body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
    const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
    return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

// ---------- subscriptions ----------
function load() { try { return JSON.parse(fs.readFileSync(subsFile, 'utf8')); } catch { return []; } }
function save(list) { writeSecret(subsFile, JSON.stringify(list, null, 1)); }
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.mozilla\.com)$/;
export function subscribe({ subscription, name = '' } = {}, { ua = '' } = {}) {
    const s = subscription || {}; let host = '';
    try { const u = new URL(String(s.endpoint || '')); if (u.protocol !== 'https:') throw new Error(); host = u.hostname; } catch { throw httpError(400, 'Bad subscription endpoint.'); }
    if (!PUSH_HOSTS.test(host)) throw httpError(400, `${host} is not a known push service.`);
    if (!s.keys?.p256dh || !s.keys?.auth) throw httpError(400, 'The subscription has no keys.');
    const list = load().filter(x => x.endpoint !== s.endpoint);
    const id = `w${crypto.randomBytes(6).toString('hex')}`;
    list.push({ id, endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth }, name: String(name || '').slice(0, 60) || guessName(ua), ua: String(ua).slice(0, 200), created: Date.now(), lastOk: null, mutes: {} });
    save(list.slice(-20)); return { id };
}
const guessName = ua => /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Browser';
export function unsubscribe({ endpoint, id } = {}) { const list = load(); const left = list.filter(x => x.endpoint !== endpoint && x.id !== id); save(left); return { removed: list.length - left.length }; }
export const list = () => load().map(x => ({ id: x.id, name: x.name, created: x.created, lastOk: x.lastOk, host: new URL(x.endpoint).hostname, mutes: x.mutes }));
// Mute one kind (or all) on one subscription, for a while.
export function mute(id, kind = 'all', minutes = 60) { const l = load(); const s = l.find(x => x.id === id); if (!s) throw httpError(404, 'No such subscription.'); s.mutes[kind] = minutes > 0 ? Date.now() + Math.min(minutes, 7 * 1440) * 60_000 : 0; save(l); return s.mutes; }

// ---------- sending ----------
const sent = new Map();   // sub id → [times], at most 20 per 10 minutes each
async function sendOne(s, payload, { urgency = 'normal', topic } = {}) {
    const body = encrypt(s, payload);
    const r = await fetch(s.endpoint, { method: 'POST', headers: { TTL: '86400', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Urgency: urgency, Authorization: vapidAuth(s.endpoint), ...(topic ? { Topic: topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) } : {}) }, body, signal: AbortSignal.timeout(15_000) });
    return r.status;
}
// m: {title, body, open (an app route: approvals, shell/<name>, task/<id>, home), kind, topic}
export async function send(m) {
    const subs = load(); if (!subs.length) return [];
    const route = String(m.open || 'home'); const origin = process.env.PLATO_PUBLIC_URL || (process.env.PLATO_DOMAIN ? `https://${process.env.PLATO_DOMAIN}` : ''); const navigate = `${origin}/#${route}`;
    const payload = JSON.stringify({ web_push: 8030, notification: { title: String(m.title || 'PlatOpypus').slice(0, 80), body: String(m.body || '').slice(0, 140), navigate, lang: 'en', dir: 'ltr', tag: m.topic || undefined }, kind: m.kind || null, route });
    const out = []; let dirty = false;
    for (const s of subs) {
        const until = Math.max(s.mutes?.all || 0, s.mutes?.[m.kind] || 0); if (until > Date.now()) continue;
        const times = (sent.get(s.id) || []).filter(t => Date.now() - t < 10 * 60_000); if (times.length >= 20) continue; times.push(Date.now()); sent.set(s.id, times);
        try {
            const st = await sendOne(s, payload, { urgency: m.kind === 'root' || m.kind === 'agent' ? 'high' : 'normal', topic: m.topic });
            if (st === 404 || st === 410) { s.gone = true; dirty = true; log('push', `web push subscription ${s.id} (${s.name}) is gone (${st}); removed`); }
            else if (st >= 200 && st < 300) { s.lastOk = Date.now(); dirty = true; }
            out.push({ id: s.id, status: st });
        } catch (e) { out.push({ id: s.id, error: e.message }); }
    }
    if (dirty) save(load().map(x => { const s = subs.find(y => y.id === x.id); return s ? { ...x, lastOk: s.lastOk } : x; }).filter(x => !subs.find(y => y.id === x.id && y.gone)));
    return out;
}
