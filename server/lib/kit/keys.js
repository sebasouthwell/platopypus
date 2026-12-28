// Which parts of PlatOpypus use which Vault keys. Apps (and box features such as Alerts) register their keys once;
// the Vault then shows on each entry who uses it (with a button there and a live line from that app), lists apps
// still waiting for a key, and each app lists its own keys with where they live. One list, so the two always agree.
//
// register(owner, { title, icon, page: { go, push, tab }, available(), keys: [{ id, provider?, match?(item), envs?,
//   title, purpose, optional, shareable }], line?(keyId) → string, check?(keyId) → { ok, text } })
//   provider: an entry for this service that lists the app in `apps` (app-only, or shared with projects too)
//   match:    for box features that read general entries (e.g. any Telegram bot entry)
//   envs:     environment names a general entry must export (e.g. CLOUDFLARE_API_TOKEN)
import * as vault from '../vault.js';

const OWNERS = new Map();
export function register(owner, spec) { OWNERS.set(owner, { ...spec, owner }); }

const matches = (owner, k, it) => {
    if (k.match) return !!k.match(it);
    if (k.provider) return it.provider === k.provider && (it.apps || []).includes(owner);
    if (k.envs) return it.scope === 'general' && it.fields.some(f => !f.missing && k.envs.includes(f.env));
    return false;
};
const on = async o => { try { return o.available ? !!(await o.available()) : true; } catch { return false; } };

// Everything, for the Vault page: per entry who uses it, apps waiting for a key, and each owner's keys.
export async function usage() {
    const items = vault.list(); const byItem = {}; const owners = []; const waiting = [];
    for (const o of OWNERS.values()) {
        const active = await on(o); const keys = [];
        for (const k of o.keys) {
            const hits = items.filter(it => matches(o.owner, k, it));
            let line = null; try { line = hits.length && o.line ? await o.line(k.id) : null; } catch { /* no line */ }
            for (const it of hits) (byItem[it.id] ||= []).push({ owner: o.owner, title: o.title, icon: o.icon, page: o.page || null, key: k.id, keyTitle: k.title, line, canCheck: !!o.check, lastUsed: it.lastUsedBy?.[o.owner] || null });
            keys.push({ id: k.id, title: k.title, purpose: k.purpose || '', optional: !!k.optional, shareable: !!k.shareable, provider: k.provider || null, set: hits.length > 0, item: hits[0] ? { id: hits[0].id, name: hits[0].name, scope: hits[0].scope, incomplete: hits[0].incomplete, lastUsed: hits[0].lastUsedBy?.[o.owner] || hits[0].lastUsed || null } : null, line });
            if (active && !hits.length && k.provider && (!o.waitingFilter || await o.waitingFilter(k.id).catch(() => false))) waiting.push({ owner: o.owner, title: o.title, icon: o.icon, page: o.page || null, key: k.id, keyTitle: k.title, purpose: k.purpose || '', optional: !!k.optional, shareable: !!k.shareable, provider: k.provider });
        }
        owners.push({ owner: o.owner, title: o.title, icon: o.icon, page: o.page || null, active, keys });
    }
    waiting.sort((a, b) => Number(a.optional) - Number(b.optional));
    return { byItem, waiting, owners };
}
export async function ownerKeys(owner) { const u = await usage(); return u.owners.find(o => o.owner === owner) || null; }
export async function check(owner, keyId) {
    const o = OWNERS.get(owner); if (!o?.check) { const e = new Error('Nothing to check for that.'); e.status = 404; throw e; }
    return o.check(keyId);
}
