// iPhone Shortcuts for every app. An app registers actions once (like its agent tools); each Shortcut gets its own
// token that can call only the actions it was made for. Recipes say exactly how to build the Shortcut on the phone
// (Apple lets a Shortcut file be installed only if a Mac signed it, so the steps are written out, with copy buttons).
//
//   POST|GET /hooks/shortcut/<app>.<action>   Authorization: Bearer sc_…   (inputs as JSON, or the query for GET)
//
// Tokens are shown once and kept as a hash (state/shortcuts.json, 0600), say when they were last used, and are
// revoked from the Shortcuts page. Only actions marked safe for a token exist here: reads and small changes a person
// could make in a tap. Nothing that needs root, approval or a passkey is ever a Shortcut action.
// An agent can design a Shortcut from a description, but only by picking registered actions; the steps are always
// rendered here from each action's own template, so they are right whatever the agent writes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { record } from '../audit.js';

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const FILE = () => path.join(config.state, 'shortcuts.json');
const load = () => { try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return { tokens: [], recipes: [] }; } };
const save = v => { const t = FILE() + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2), { mode: 0o600 }); fs.renameSync(t, FILE()); };
const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const rid = p => `${p}${crypto.randomBytes(4).toString('hex')}`;

// ---------- the registry ----------
// action: { id, title, description, method: 'GET'|'POST', level: 'read'|'act', inputs: [{ name, title, from }],
//           output: 'text'|'json', available(): bool (e.g. the app is added), run(input, { token }) → { text, data } }
//   inputs[].from: what to put in it in Shortcuts, e.g. "Shortcut Input → Merchant" (Wallet trigger) or "Ask for Input".
const ACTIONS = new Map();
export function register(app, action) { ACTIONS.set(`${app}.${action.id}`, { ...action, key: `${app}.${action.id}`, app }); }
export async function actions() {
    const out = [];
    for (const a of ACTIONS.values()) { let ok = true; try { ok = a.available ? await a.available() : true; } catch { ok = false; } out.push({ key: a.key, app: a.app, title: a.title, description: a.description, method: a.method, level: a.level, inputs: a.inputs || [], output: a.output || 'text', triggers: a.triggers || null, available: ok }); }
    return out;
}

// ---------- triggers (how a Shortcut starts) ----------
export const TRIGGERS = {
    wallet: { title: 'When I pay with Apple Pay', steps: cards => [`Shortcuts → <b>Automation</b> → <b>+</b> → <b>Wallet</b> (older iOS: <b>Transaction</b>).`, `Pick ${cards ? `the cards (${cards})` : 'the cards'} and all categories. Choose <b>Run Immediately</b>; turn <b>Notify When Run</b> off.`, '<b>New Blank Automation</b>.'], vars: { merchant: 'Shortcut Input → Merchant', amount: 'Shortcut Input → Amount', card: 'Shortcut Input → Card or Pass' } },
    button: { title: 'A button (Siri, the Action button, a widget)', steps: name => ['Shortcuts → <b>+</b> (a new Shortcut).', `Name it <b>${name || 'My Shortcut'}</b>: say “Hey Siri, ${name || 'my shortcut'}”, put it on the Action button (Settings → Action Button → Shortcut) or add it as a widget.`] },
    time: { title: 'At a time of day', steps: when => ['Shortcuts → <b>Automation</b> → <b>+</b> → <b>Time of Day</b>.', `Set ${when || 'the time'}; choose <b>Run Immediately</b>.`, '<b>New Blank Automation</b>.'] },
    arrive: { title: 'When I arrive somewhere', steps: where => ['Shortcuts → <b>Automation</b> → <b>+</b> → <b>Arrive</b>.', `Choose ${where || 'the place'}; choose <b>Run Immediately</b>.`, '<b>New Blank Automation</b>.'] },
    leave: { title: 'When I leave somewhere', steps: where => ['Shortcuts → <b>Automation</b> → <b>+</b> → <b>Leave</b>.', `Choose ${where || 'the place'}; choose <b>Run Immediately</b>.`, '<b>New Blank Automation</b>.'] },
};
export const ENDINGS = { show: 'Add <b>Show Result</b> (it shows what came back).', speak: 'Add <b>Speak Text</b> with <b>Contents of URL</b>.', notify: 'Add <b>Show Notification</b> with <b>Contents of URL</b>.', none: null };

// The steps for one action call inside a Shortcut.
function callSteps(a, url, token, inputs = {}) {
    const steps = [`Add the action <b>Get Contents of URL</b>. URL: <code data-copy>${url}</code>`];
    const ins = a.inputs || [];
    steps.push(`Tap <b>›</b> (Show More): Method <b>${a.method}</b>. Headers: add <b>Authorization</b> = <code data-copy>Bearer ${token}</code>`);
    if (a.method === 'POST' && ins.length) steps.push(`Request Body <b>JSON</b>, ${ins.length === 1 ? 'one Text field' : `${ins.length} Text fields`}: ${ins.map(i => `<code>${i.name}</code> = ${clip(inputs[i.name] || i.from || 'your value', 80)}`).join('; ')}.`);
    if (a.method === 'GET' && ins.length) steps[0] = `Add the action <b>Get Contents of URL</b>. URL: <code data-copy>${url}?${ins.map(i => `${i.name}=…`).join('&')}</code> (put ${ins.map(i => `${i.name} = ${clip(inputs[i.name] || i.from || 'your value', 60)}`).join(', ')} in place of …)`;
    return steps;
}
// A recipe → HTML steps (escaped values only; the markup is ours). base: https://<box>.
export function render(r, base, token = '<your token>') {
    const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const t = TRIGGERS[r.trigger?.kind] || TRIGGERS.button;
    const steps = [...t.steps(esc(r.trigger?.detail || r.title))];
    for (const c of r.calls || []) {
        const a = ACTIONS.get(c.action); if (!a) { steps.push(`(The action ${esc(c.action)} is not on this box any more.)`); continue; }
        const vars = r.trigger?.kind === 'wallet' ? TRIGGERS.wallet.vars : {};
        const inputs = Object.fromEntries((a.inputs || []).map(i => [i.name, esc(c.inputs?.[i.name] || vars[i.name] || i.from || '')]));
        steps.push(...callSteps(a, esc(`${base}/hooks/shortcut/${a.key}`), esc(token), inputs));
    }
    const end = ENDINGS[r.ending || 'none']; if (end) steps.push(end);
    steps.push(r.trigger?.kind === 'button' ? 'Done. Run it once to check.' : 'Done. It runs by itself from now on.');
    return steps;
}

// ---------- tokens and recipes ----------
export function view() {
    const s = load();
    return { tokens: s.tokens.map(t => ({ id: t.id, label: t.label, actions: t.actions, created: t.created, lastUsed: t.lastUsed || null, uses: t.uses || 0, recipe: t.recipe || null })), recipes: s.recipes };
}
// A recipe: { title, trigger: { kind, detail }, calls: [{ action, inputs }], ending, note }. Makes its token (shown once).
export async function create(b = {}, by = 'phone') {
    const title = clip(b.title, 60); if (!title) throw httpError(400, 'Give the Shortcut a name.');
    const kind = String(b.trigger?.kind || 'button'); if (!TRIGGERS[kind]) throw httpError(400, 'Unknown trigger.');
    const calls = (Array.isArray(b.calls) ? b.calls : []).slice(0, 4).map(c => ({ action: String(c?.action || ''), inputs: Object.fromEntries(Object.entries(c?.inputs || {}).map(([k, v]) => [clip(k, 30), clip(v, 120)])) }));
    if (!calls.length) throw httpError(400, 'A Shortcut calls at least one action.');
    const avail = new Map((await actions()).map(a => [a.key, a]));
    for (const c of calls) { const a = avail.get(c.action); if (!a) throw httpError(400, `There is no action ${c.action} on this box.`); if (!a.available) throw httpError(409, `${a.title} needs its app first (Apps tab).`); }
    const s = load(); if (s.recipes.length >= 40) throw httpError(400, 'Forty Shortcuts at most; delete one first.');
    const token = `sc_${crypto.randomBytes(24).toString('base64url')}`;
    const tok = { id: rid('k'), label: title, hash: sha(token), actions: [...new Set(calls.map(c => c.action))], created: Date.now() };
    const recipe = { id: rid('s'), title, trigger: { kind, detail: clip(b.trigger?.detail, 80) }, calls, ending: ENDINGS[b.ending] !== undefined ? b.ending : 'none', note: clip(b.note, 300), by, created: Date.now(), token: tok.id };
    tok.recipe = recipe.id; s.tokens.push(tok); s.recipes.push(recipe); save(s);
    record('shortcuts', 'created', { by, detail: `${title}: ${tok.actions.join(', ')}` });
    return { recipe, token };
}
export function remove(sid, by = 'phone') {
    const s = load(); const r = s.recipes.find(x => x.id === sid); if (!r) throw httpError(404, 'No such Shortcut.');
    s.recipes = s.recipes.filter(x => x.id !== sid); s.tokens = s.tokens.filter(t => t.id !== r.token); save(s);
    record('shortcuts', 'removed', { by, detail: r.title }); return view();
}
// A new token for an existing Shortcut (the old one stops working): for a new phone, or a token that leaked.
export function rotate(sid, by = 'phone') {
    const s = load(); const r = s.recipes.find(x => x.id === sid); if (!r) throw httpError(404, 'No such Shortcut.');
    const old = s.tokens.find(t => t.id === r.token); const token = `sc_${crypto.randomBytes(24).toString('base64url')}`;
    const tok = { id: rid('k'), label: r.title, hash: sha(token), actions: old?.actions || [...new Set(r.calls.map(c => c.action))], created: Date.now(), recipe: r.id };
    s.tokens = s.tokens.filter(t => t.id !== r.token); s.tokens.push(tok); r.token = tok.id; save(s);
    record('shortcuts', 'token-rotated', { by, detail: r.title }); return { recipe: r, token };
}

// ---------- calls from a Shortcut ----------
const hits = new Map();
export async function call(key, header, input = {}) {
    const a = ACTIONS.get(String(key)); if (!a) throw httpError(404, 'Not found.');
    const m = String(header || '').match(/^Bearer\s+(sc_[A-Za-z0-9_-]{20,64})$/); if (!m) throw httpError(401, 'No token.');
    const s = load(); const h = sha(m[1]);
    const t = s.tokens.find(x => x.hash.length === h.length && crypto.timingSafeEqual(Buffer.from(x.hash), Buffer.from(h)));
    if (!t) throw httpError(401, 'Unknown token.');
    if (!t.actions.includes(a.key)) { record('shortcuts', 'refused', { by: `shortcut:${t.label}`, detail: `not allowed: ${a.key}` }); throw httpError(403, 'This Shortcut\'s token is not for that.'); }
    if (a.available && !(await a.available())) throw httpError(409, 'Not available on this box.');
    const now = Date.now(); const w = (hits.get(t.id) || []).filter(x => now - x < 60_000); if (w.length >= 30) throw httpError(429, 'Too many.'); w.push(now); hits.set(t.id, w);
    const clean = Object.fromEntries((a.inputs || []).map(i => [i.name, clip(input?.[i.name], 500)]));
    const out = await a.run(clean, { token: t });
    t.lastUsed = now; t.uses = (t.uses || 0) + 1; save(s);
    return typeof out === 'string' ? { text: out } : out;
}

// ---------- the designer's tools (an agent picks actions; the steps come from render) ----------
import * as kit from './tools.js';
let lastDesign = null;
export const designed = () => lastDesign;
kit.registerApp('shortcuts', {
    context(shell) { if (!shell?.name?.startsWith?.('sc-design')) { const e = new Error('Shortcut tools are for the Shortcut designer.'); e.status = 403; throw e; } return {}; },
    tools: [
        { name: 'list_actions', description: 'What Shortcuts on this box can call: each action with its inputs, what it returns, and whether it is available. Only these exist.', inputSchema: kit.obj({}), run: async () => (await actions()).filter(a => a.available) },
        { name: 'list_triggers', description: 'How a Shortcut can start: wallet (each Apple Pay payment), button (Siri, Action button, widget), time, arrive, leave.', inputSchema: kit.obj({}), run: () => Object.fromEntries(Object.entries(TRIGGERS).map(([k, v]) => [k, v.title])) },
        { name: 'propose_shortcut', description: 'Propose one Shortcut for the person to create: a name, a trigger (kind and detail, e.g. which cards or what time), up to 4 action calls (action key and, for each input, what to put in it in Shortcuts), and an ending (show, speak, notify or none). If nothing fits what they asked, set missing to what would be needed and leave calls empty.', inputSchema: kit.obj({ title: kit.str('Short name'), trigger: kit.obj({ kind: kit.str('wallet | button | time | arrive | leave'), detail: kit.str('e.g. "Curve and Amex", "21:00", "Home"') }), calls: kit.arr('Action calls', kit.obj({ action: kit.str('app.action key'), inputs: kit.obj({}) })), ending: kit.str('show | speak | notify | none'), note: kit.str('One line for the person: what it does'), missing: kit.str('If no action fits: what is missing') }, ['title']),
            run: async (c, a) => { lastDesign = { at: Date.now(), ...a }; return 'Proposed. The person reviews it and creates it from the Shortcuts page.'; } },
    ],
});
