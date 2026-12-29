// Vault ↔ apps (2.44): "App only" entries (never in a shell, never shown, bank keys cannot be shared, job-site keys
// can), the key registry (who uses what, apps waiting for a key), Finance's keys moved from sources.json into the
// Vault, Finance agents locked to their job's tools, and the standing root grant counted as root by every shell
// function. Own process, throwaway root.   node /opt/test/vault-apps.mjs   (inside the test box)
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const throwsStatus = async (fn, status) => { try { await fn(); return false; } catch (e) { return e.status === status || e.message; } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-apps-'));
fs.mkdirSync(path.join(tmp, 'root')); fs.mkdirSync(path.join(tmp, 'state'), { mode: 0o700 });
process.env.PORTHOLE_ROOT = path.join(tmp, 'root'); process.env.PORTHOLE_STATE = path.join(tmp, 'state'); process.env.PORTHOLE_FX_API = 'http://127.0.0.1:9';
const L = '/opt/platopypus/server/lib';
const vault = await import(`${L}/vault.js`);

// ---- App only entries ----
const st = vault.create({ provider: 'starling', style: 'starling', name: 'Starling token', scope: 'app', apps: ['finance'], fields: { token: 'sl_' + 'x'.repeat(40) } });
check('an App only entry says so and reaches no project', st.appOnly && st.scope === 'app' && st.apps.join() === 'finance' && st.projects.length === 0);
const env = await vault.envFor(path.join(tmp, 'root'), { project: 'exact' });
check('it is not in any shell environment', !Object.keys(env).some(k => k.startsWith('STARLING')));
check('it cannot be revealed', (await throwsStatus(() => vault.reveal(st.id, 'test'), 403)) === true);
check('bank keys cannot be shared with projects', (await throwsStatus(() => vault.update(st.id, { projects: ['Projects/x'] }), 403)) === true);
check('nor made general', (await throwsStatus(() => vault.update(st.id, { scope: 'general' }), 403)) === true);
check('an App only entry must name its app', (await throwsStatus(() => vault.create({ provider: 'openai', style: 'apiKey', scope: 'app', fields: { apiKey: 'k' } }), 400)) === true);
check('forApp gives the app its values', vault.forApp('finance', 'starling')?.fields?.token?.startsWith('sl_'));
check('another app does not get them', vault.forApp('jobs', 'starling') === null);
const az = vault.create({ provider: 'adzuna', style: 'appIdKey', name: 'Adzuna', scope: 'app', apps: ['jobs'], fields: { appId: 'id1', appKey: 'key1' } });
check('a shareable key starts App only', az.scope === 'app' && az.shareable === true && st.shareable === false);
const shared = vault.update(az.id, { projects: ['Projects/demo'] });
check('and can also be shared with projects, keeping its app', shared.scope !== 'app' && shared.projects.includes('Projects/demo') && shared.apps.includes('jobs'));
check('the app still finds it when shared', vault.envForApp('jobs').ADZUNA_APP_ID === 'id1');
check('and it can go back to App only', vault.update(az.id, { scope: 'app' }).scope === 'app');
check('a catalogue service for an app defaults to App only with that app', vault.create({ provider: 'kraken', style: 'keySecret', scope: 'app', fields: { apiKey: 'a', apiSecret: 'b' } }).apps.join() === 'finance');

// ---- Finance keys move from sources.json into the Vault ----
const fin = path.join(tmp, 'root', 'Finance', '.platopypus'); fs.mkdirSync(fin, { recursive: true });
vault.remove(st.id);
const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = publicKey.export({ type: 'spki', format: 'pem' });
fs.writeFileSync(path.join(fin, 'sources.json'), JSON.stringify({ starling: { token: vault.encrypt('old_' + 'y'.repeat(40)), publicKey: pem, accounts: {} }, t212: { enc: vault.encrypt(JSON.stringify({ key: 't212key', secret: 't212sec', env: 'demo' })), env: 'demo' } }));
const F = await import(`${L}/finance/index.js`);
await F.setup(); F.setSettings({ configured: true, payday: { type: 'last-working' } });
const src = JSON.parse(fs.readFileSync(path.join(fin, 'sources.json'), 'utf8'));
check('sources.json no longer holds keys', !src.starling.token && !src.starling.publicKey && !src.t212.enc && src.starling.connected === true && src.starling.webhook === true, JSON.stringify(src));
const items = vault.list();
const sv = items.find(i => i.provider === 'starling'), tv = items.find(i => i.provider === 'trading212');
check('the Starling token is in the Vault, App only for Finance', sv?.scope === 'app' && sv.apps.includes('finance'));
check('no field of an App only entry is shown, secret or not', tv.fields.every(f => !f.hint.includes('t212')), JSON.stringify(tv.fields));
check('so is the Trading 212 key', tv?.scope === 'app' && vault.forApp('finance', 'trading212').fields.apiKey === 't212key');
check('the Starling webhook key moved too', F.getKey('starling')?.webhookKey?.includes('BEGIN PUBLIC KEY'));
check('the investments list still sees Trading 212', !!F.investSources().t212);
const hookOk = await F.starlingHook(Buffer.from('{}'), 'bm90LWEtc2ln').then(() => 'accepted', e => e.status);
check('a webhook with a bad signature is still refused (key read from the Vault)', hookOk === 401, hookOk);

// ---- registry ----
await import(`${L}/kit/keyowners.js`);
const Keys = await import(`${L}/kit/keys.js`);
const u = await Keys.usage();
check('the Vault knows Finance uses the Starling entry', (u.byItem[sv.id] || []).some(x => x.owner === 'finance' && x.key === 'starling'));
check('and Job Hunt the Adzuna one', (u.byItem[az.id] || []).some(x => x.owner === 'jobs'));
const fo = u.owners.find(o => o.owner === 'finance');
check('Finance lists its keys, set and not set', fo && fo.keys.find(k => k.id === 'starling').set && !fo.keys.find(k => k.id === 'monzo').set);
check('bank keys are not marked shareable, job sites are', !fo.keys.some(k => k.shareable) && u.owners.find(o => o.owner === 'jobs').keys.every(k => k.shareable));
check('a set-up Finance lists only its missing keys as waiting, all optional', u.waiting.filter(w => w.owner === 'finance').every(w => w.optional && w.key !== 'starling' && w.key !== 't212'), JSON.stringify(u.waiting.map(w => w.owner + ':' + w.key)));
check('Job Hunt (not added) waits for nothing', !u.waiting.some(w => w.owner === 'jobs'));

// ---- Finance agents: locked ----
const A = await import(`${L}/finance/agent.js`);
const mail = A.lockedFlags('fin-mail-abc'), chat = A.lockedFlags('fin-chat-abc');
check('Finance agents get no built-in tools and no bypass', [mail, chat].every(f => f.includes("--tools ''") && f.includes('--permission-mode default') && !f.includes('dangerously')));
check('sorting loads only the finance tools; the chat adds only the Gmail read tools', A.lockedFlags('fin-sort-x').includes('--strict-mcp-config') && /--allowedTools '[^']*'/.exec(chat)[0].split(',').every(t => /mcp__finance__|mcp__claude_ai_Gmail__(search_threads|get_thread|get_message|list_labels)/.test(t)) && chat.includes('--disallowedTools'));
check('the email job may only read mail, never send', mail.includes('mcp__claude_ai_Gmail__get_message') && mail.includes('--disallowedTools') && /--disallowedTools '[^']*send_message/.test(mail) && !/--allowedTools '[^']*send_message/.test(mail));
check('the email job cannot search or summarise the ledger', !mail.includes('mcp__finance__search') && !mail.includes('mcp__finance__summary') && mail.includes('mcp__finance__save_receipt'));
check('any other shell name gets no Finance agent flags', A.lockedFlags('finance-x') === null && A.lockedFlags('fin-mailx') === null);
const kit = await import(`${L}/kit/tools.js`);
const finRoot = path.join(tmp, 'root', 'Finance');
const mailTools = kit.list('finance', { cwd: finRoot, name: 'fin-mail-abc' }).map(t => t.name);
check('the server lists only the email job\'s tools to it', mailTools.length === A.JOB_TOOLS['fin-mail'].length && !mailTools.includes('search'), mailTools.join());
const refused = await kit.call('finance', 'search', { cwd: finRoot, name: 'fin-mail-abc' }, { q: 'x' }).then(() => 'ran', e => e.status);
check('and refuses a ledger search from the email job', refused === 403, refused);
const ran = await kit.call('finance', 'search', { cwd: finRoot, name: 'fin-chat-abc' }, { q: 'x' }).then(() => 'ran', e => e.message);
check('the chat job may search', ran === 'ran', ran);

// ---- standing root grant counts as root for shell functions ----
const fnReg = await import(`${L}/functions.js`); const elevate = await import(`${L}/elevate.js`);
fnReg.setup({ shells: { shellMeta: n => ({ runAs: n === 'rootsh' ? 'root' : 'agent' }) }, agents: {} });
check('an agent-user shell is not root', fnReg.shellActsAsRoot('ag1') === false);
elevate.grant('ag1', 30);
check('until it holds a standing root grant', fnReg.shellActsAsRoot('ag1') === true);
elevate.grant('ag1', 0);
check('and not after the grant is revoked', fnReg.shellActsAsRoot('ag1') === false);
check('a root shell is root', fnReg.shellActsAsRoot('rootsh') === true && fnReg.shellActsAsRoot('nosuch') === false);

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
