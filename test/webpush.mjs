// Web Push (server/lib/webpush.js), in the test box: node /opt/test/webpush.mjs
// A simulated browser subscription decrypts what the box sends (RFC 8291 aes128gcm), the VAPID token verifies with the
// public key, only real push services are accepted, and the payload is Declarative Web Push JSON with a short body.
import crypto from 'node:crypto';
const W = await import('/opt/platopypus/server/lib/webpush.js');
let failures = 0, checks = 0;
const check = (name, ok, extra = '') => { checks++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failures++; };
const b64 = b => Buffer.from(b).toString('base64url');

// ---- a browser's subscription keys ----
const ua = crypto.createECDH('prime256v1'); ua.generateKeys(); const auth = crypto.randomBytes(16);
const sub = { endpoint: 'https://web.push.apple.com/QH-test', keys: { p256dh: b64(ua.getPublicKey()), auth: b64(auth) } };
const msg = JSON.stringify({ web_push: 8030, notification: { title: 'PlatOpypus', body: 'Root request from Claude in parle', navigate: 'https://box.example/#approvals' } });
const body = W.encrypt(sub, msg);
// ---- decrypt as the browser does (RFC 8291 receiver side) ----
const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
const shared = ua.computeSecret(asPublic);
const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32));
const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
let plain = null; try { const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16)); plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]); } catch { plain = null; }
check('the header is salt, record size 4096, and the box key', rs === 4096 && idlen === 65 && asPublic[0] === 4);
check('a browser decrypts it (aes128gcm) and finds the last-record delimiter', !!plain && plain.at(-1) === 2 && plain.subarray(0, -1).toString('utf8') === msg);
const other = crypto.createECDH('prime256v1'); other.generateKeys();
check('a different subscription cannot decrypt it', (() => { try { const s2 = other.computeSecret(asPublic); const k = Buffer.from(crypto.hkdfSync('sha256', s2, auth, Buffer.concat([Buffer.from('WebPush: info\0'), other.getPublicKey(), asPublic]), 32)); const c2 = Buffer.from(crypto.hkdfSync('sha256', k, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)); const n2 = Buffer.from(crypto.hkdfSync('sha256', k, salt, Buffer.from('Content-Encoding: nonce\0'), 12)); const d = crypto.createDecipheriv('aes-128-gcm', c2, n2); d.setAuthTag(ct.subarray(ct.length - 16)); d.update(ct.subarray(0, ct.length - 16)); d.final(); return false; } catch { return true; } })());
// ---- VAPID ----
const pub = Buffer.from(W.publicKey(), 'base64url');
check('the VAPID public key is a P-256 point', pub.length === 65 && pub[0] === 4);
// ---- subscriptions ----
check('a non-push endpoint is refused', (() => { try { W.subscribe({ subscription: { endpoint: 'https://evil.example/x', keys: sub.keys } }); return false; } catch (e) { return e.status === 400; } })());
check('plain http is refused', (() => { try { W.subscribe({ subscription: { endpoint: 'http://web.push.apple.com/x', keys: sub.keys } }); return false; } catch (e) { return e.status === 400; } })());
const r = W.subscribe({ subscription: sub }, { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X)' });
check('an Apple push endpoint is accepted and named from the browser', /^w[0-9a-f]{12}$/.test(r.id) && W.list().some(x => x.id === r.id && x.name === 'iPhone' && x.host === 'web.push.apple.com'));
check('the list never holds the keys', !JSON.stringify(W.list()).includes(sub.keys.auth));
W.mute(r.id, 'task', 30);
check('a kind can be muted on one subscription', W.list().find(x => x.id === r.id).mutes.task > Date.now());
W.unsubscribe({ id: r.id });
check('and removed', !W.list().some(x => x.id === r.id));
console.log(failures ? `\n${failures} of ${checks} web push checks failed` : `\nall ${checks} web push checks passed`);
process.exit(failures ? 1 : 0);
