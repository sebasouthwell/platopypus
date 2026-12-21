// A Vault entry shared with several projects (2.36): run inside the test box with the server up.
//   node /opt/test/vault-projects.mjs
import path from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:7331';
const TOKEN = process.env.TOKEN || process.env.PLATO_TOKEN || process.env.PORTHOLE_TOKEN;
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 300)}`}`); };
const login = await fetch(`${BASE}/api/login/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify({ token: TOKEN }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const call = async (p, { method = 'GET', body } = {}) => { const r = await fetch(BASE + p, { method, headers: { cookie, 'X-Plato': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
const vault = await import('/opt/platopypus/server/lib/vault.js');
const { config } = await import('/opt/platopypus/server/lib/config.js');
const at = rel => path.join(config.root, rel);

for (const it of (await call('/api/vault')).body) if (it.provider === 'custom' && /^vp /.test(it.name)) await call(`/api/vault/${it.id}`, { method: 'DELETE' });
const tok = (name, prefix, scope, extra = {}) => call('/api/vault', { method: 'POST', body: { provider: 'custom', style: 'token', name, prefix, fields: { token: `${prefix.toLowerCase()}-1` }, ...(scope !== undefined ? { scope } : {}), ...extra } });

let r = await tok('vp shared', 'VP_SHARED', undefined, { projects: ['Projects/vp-a', 'Projects/vp-b', 'Projects/vp-a/'] });
check('an entry can list several projects (duplicates and slashes folded)', r.status === 201 && JSON.stringify(r.body.projects) === '["Projects/vp-a","Projects/vp-b"]' && r.body.scope === 'Projects/vp-a', JSON.stringify(r.body));
const shared = r.body.id;
const envA = vault.envForSync(at('Projects/vp-a')), envB = vault.envForSync(at('Projects/vp-b')), envC = vault.envForSync(at('Projects/vp-c')), envSub = vault.envForSync(at('Projects/vp-a/sub'));
check('each listed project gets it; others and sub-folders do not', envA.VP_SHARED_TOKEN === 'vp_shared-1' && envB.VP_SHARED_TOKEN === 'vp_shared-1' && !('VP_SHARED_TOKEN' in envC) && !('VP_SHARED_TOKEN' in envSub));
check('the async lookup agrees', (await vault.envFor(at('Projects/vp-b'))).VP_SHARED_TOKEN === 'vp_shared-1' && !('VP_SHARED_TOKEN' in await vault.envFor(at('Projects/vp-b'), { project: 'none' })));

r = await tok('vp clash', 'VP_SHARED', 'Projects/vp-b');
check('the same variable in a project it already reaches is refused', r.status === 409 && /vp-b/.test(r.body?.error), JSON.stringify(r.body));
r = await tok('vp elsewhere', 'VP_SHARED', 'Projects/vp-c');
check('the same variable in a project it does not reach is fine', r.status === 201, JSON.stringify(r.body));
const elsewhere = r.body?.id;
r = await call(`/api/vault/${shared}`, { method: 'PUT', body: { projects: ['Projects/vp-a', 'Projects/vp-c'] } });
check('changing the list to overlap another entry is refused', r.status === 409, JSON.stringify(r.body));
r = await call(`/api/vault/${shared}`, { method: 'PUT', body: { projects: ['Projects/vp-b'] } });
check('the list can be changed', r.status === 200 && JSON.stringify(r.body.projects) === '["Projects/vp-b"]' && !('VP_SHARED_TOKEN' in vault.envForSync(at('Projects/vp-a'))), JSON.stringify(r.body));
r = await call(`/api/vault/${shared}`, { method: 'PUT', body: { name: 'vp shared renamed' } });
check('editing other details keeps the list', r.status === 200 && JSON.stringify(r.body.projects) === '["Projects/vp-b"]');
r = await call(`/api/vault/${shared}`, { method: 'PUT', body: { projects: [] } });
check('an empty list without General is refused', r.status === 400, JSON.stringify(r.body));
r = await call(`/api/vault/${shared}`, { method: 'PUT', body: { scope: 'general' } });
check('switching to General clears the list', r.status === 200 && r.body.scope === 'general' && r.body.projects.length === 0);
r = await tok('vp many', 'VP_MANY', undefined, { projects: Array.from({ length: 21 }, (_, i) => `Projects/vp-${i}`) });
check('at most 20 projects', r.status === 400);
r = await tok('vp bad', 'VP_BAD', undefined, { projects: ['Projects/../etc'] });
check('a path with .. is refused', r.status === 400);
r = await tok('vp single', 'VP_SINGLE', 'Projects/vp-a');
check('the old single-project form still works and reports a one-item list', r.status === 201 && JSON.stringify(r.body.projects) === '["Projects/vp-a"]');
const single = r.body?.id;

for (const id of [shared, elsewhere, single]) if (id) await call(`/api/vault/${id}`, { method: 'DELETE' });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
