// Tasks: "do this and give me the result", from the phone app, a Shortcut or the web page (doc 11, contract v0.7).
//
// A task is an agent in a throwaway folder (the agent user, never root: a root request inside goes through elevate as
// usual), told what counts as done. It reports results only through its `task` commands (bin/task, kit tools below):
//   task output --url <https URL> | --text "…" | --code "…" | --file <path>  [--label "…"]
//   task ask "<question>"      a question for the owner; the reply is typed into the session
//   task done                  ends it; refused while the goal is missing (want url: no working URL yet)
// Outputs count only from these commands, never from what the agent prints. A URL must answer 200 over https within
// 10 s and be this task's own link (a tunnel it opened, or one on a server it started) or a hostname on the owner's own
// domain. A watcher keeps it going: an idle agent without its goal is nudged (3 times), then the task is "stuck"; past
// its budget it is "stuck" too. Status: working | asking | stuck | done | stopped.
// The folder, its servers and links are kept for `keep` (1h, 24h, 72h), then removed; the record stays (last 100).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { log } from './log.js';
import * as audit from './audit.js';
import * as kit from './kit/tools.js';
import * as services from './services.js';
import * as tunnels from './tunnels.js';
import * as activity from './activity.js';

function httpError(status, message, code) { const e = new Error(message); e.status = status; if (code) e.code = code; return e; }
const dir = path.join(config.state, 'tasks');
const fileOf = id => path.join(dir, `${id}.json`);
const ID_RE = /^t_[a-z0-9]{6,12}$/;
const KEEP = { '1h': 3600_000, '24h': 86400_000, '72h': 3 * 86400_000 };
const WANTS = ['url', 'text', 'file', 'any'];
let shellsMod = null, notifyHook = () => {}, agentsAvailable = async () => ['claude'];
export function setup({ shells, notify, agents }) { shellsMod = shells; if (notify) notifyHook = notify; if (agents) agentsAvailable = agents; }

// ---------- records ----------
let changedHook = () => {};
export function onChange(fn) { changedHook = fn; }
function save(t) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const tmp = fileOf(t.id) + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(t, null, 1), { mode: 0o600 }); fs.renameSync(tmp, fileOf(t.id)); try { changedHook(t); } catch { /* listener */ } }
export function get(id) { if (!ID_RE.test(String(id))) return null; try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); } catch { return null; } }
export function list({ limit = 50 } = {}) {
    let names = []; try { names = fs.readdirSync(dir).filter(f => /^t_[a-z0-9]+\.json$/.test(f)); } catch { return []; }
    return names.map(f => get(f.slice(0, -5))).filter(Boolean).sort((a, b) => b.created - a.created).slice(0, limit);
}
function trim() { const all = list({ limit: 10000 }); for (const t of all.slice(100)) { try { fs.rmSync(fileOf(t.id), { force: true }); fs.rmSync(path.join(dir, t.id), { recursive: true, force: true }); } catch { /* gone */ } } }
const byShell = name => list({ limit: 200 }).find(t => t.shell === name && ['working', 'asking', 'stuck'].includes(t.status));
export const primaryOf = t => (t.want === 'any' ? t.outputs[0] : t.outputs.find(o => o.type === t.want)) || null;
export function view(t) {
    return { id: t.id, title: t.title, prompt: t.prompt, want: t.want, agent: t.agent, status: t.status, question: t.question || null, reason: t.reason || null,
        outputs: t.outputs.map(o => ({ ...o, file: o.file ? { name: o.file.name, mime: o.file.mime, size: o.file.size, id: o.file.id } : undefined })), primary: primaryOf(t) ? { ...primaryOf(t), file: undefined } : null,
        thread: t.thread.slice(-100), created: t.created, finished: t.finished || null, budgetMin: Math.round(t.budgetMs / 60000), keepUntil: t.keepUntil || null, from: t.from, kept: !!t.cleaned === false && !!t.folder };
}
const say = (t, who, text, extra = {}) => { t.thread.push({ at: Date.now(), who, text: String(text).slice(0, 4000), ...extra }); };

// ---------- starting ----------
const BRIEF = want => `You are running a task for the owner from their phone. Work in this folder only; it is a throwaway folder.
Report results only with these commands (nothing you print counts):
  task output --url <public https URL> [--label "…"]   (a working public link; serve with \`svc run\`, share with \`tunnel <port>\`)
  task output --text "…" [--label "…"]                 (a value the owner can copy)
  task output --code "…" [--label "…"]                 (a command or snippet)
  task output --file <path> [--label "…"]              (a file from this folder)
  task ask "<question>"                                 (when you need a decision; then wait: the answer is typed here)
  task done                                             (when it is finished)
${want === 'url' ? 'The task is done only when `task output --url` has accepted a public https URL that serves the result.' : want === 'text' ? 'The task is done when you have given the answer with `task output --text`.' : want === 'file' ? 'The task is done when you have given the result with `task output --file`.' : 'Give what you made with `task output`, then `task done`.'}
Never ask for root unless there is no other way; a root request may not be answered.`;
export async function create({ prompt, want = 'any', agent = '', minutes = 30, keep = '24h', from = 'app', deviceId = null, title = '' } = {}) {
    if (!shellsMod) throw httpError(503, 'Tasks are not ready yet.', 'busy');
    const text = String(prompt || '').trim(); if (text.length < 3) throw httpError(400, 'Say what the task is.', 'bad_input');
    if (text.length > 8000) throw httpError(400, 'The task is too long (8000 characters at most).', 'bad_input');
    if (!WANTS.includes(want)) throw httpError(400, `want: ${WANTS.join(', ')}.`, 'bad_input');
    if (!KEEP[keep]) throw httpError(400, 'keep: 1h, 24h or 72h.', 'bad_input');
    const avail = await agentsAvailable(); const ag = agent && avail.includes(agent) ? agent : avail[0]; if (!ag) throw httpError(409, 'No agent is installed and signed in on this box.', 'state');
    const running = list({ limit: 200 }).filter(t => ['working', 'asking'].includes(t.status));
    if (running.length >= 3) throw httpError(429, 'Three tasks are already running; wait for one to finish.', 'rate');
    const id = `t_${crypto.randomBytes(5).toString('hex').slice(0, 8)}`; const name = `task-${id.slice(2)}`;
    await shellsMod.create({ name, kind: 'agent', agent: ag, scratch: true, runAs: 'agent', firstPrompt: `${BRIEF(want)}\n\nThe task:\n${text}` });
    const meta = shellsMod.shellMeta(name);
    if (meta?.runAs !== 'agent') { try { await shellsMod.kill(name); } catch { /* gone */ } throw httpError(409, 'Tasks need the agent user (AI agents page: move logins to the agent user).', 'state'); }
    const t = { id, title: String(title || text.split('\n')[0]).slice(0, 80), prompt: text, want, agent: ag, status: 'working', outputs: [], thread: [], created: Date.now(), budgetMs: Math.min(Math.max(Number(minutes) || 30, 5), 180) * 60_000, keep, keepMs: KEEP[keep], from: String(from).slice(0, 60), deviceId, shell: name, folder: meta?.cwd || null, nudges: 0, idleSince: null };
    say(t, 'you', text); save(t); trim();
    audit.record('activity', 'task-start', { actor: from, id, via: 'tasks', what: `${t.title} (want ${want}, ${ag})` });
    log('tasks', `${id} started (${ag}, want ${want}) from ${from}`);
    return view(t);
}

// ---------- what the agent can do (bin/task → kit tools) ----------
async function ownLink(t, url) {
    let u; try { u = new URL(url); } catch { return 'not a URL'; }
    if (u.protocol !== 'https:') return 'it must be https';
    const host = u.hostname.toLowerCase();
    const tl = await tunnels.list().catch(() => []); const svcs = await services.list().catch(() => []);
    const mineSvc = new Set(svcs.filter(s => s.owner === t.shell).map(s => s.port).filter(Boolean));
    const ok = tl.some(x => x.url && new URL(x.url).hostname.toLowerCase() === host && (x.owner === t.shell || mineSvc.has(x.port) || x.kind === 'zoned' || x.hostname));
    const ownDomains = [process.env.PLATO_DOMAIN, ...String(process.env.PLATO_ALIAS_DOMAINS || '').split(/[\s,]+/)].filter(Boolean).map(d => d.toLowerCase());
    if (!ok && !ownDomains.some(d => host === d || host.endsWith(`.${d.split('.').slice(-2).join('.')}`))) return 'it is not a link this task opened (use `tunnel <port>` on the server you started) or a hostname on the owner\'s domain';
    try { const r = await fetch(u, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(10_000) }); if (r.status !== 200) return `it answered ${r.status}, not 200`; } catch (e) { return `it did not answer within 10 s (${e.cause?.code || e.name})`; }
    return null;
}
async function output(t, a, callerCwd) {
    const label = a.label ? String(a.label).slice(0, 80) : '';
    const kinds = ['url', 'text', 'code', 'file'].filter(k => a[k] !== undefined && a[k] !== '');
    if (kinds.length !== 1) throw httpError(400, 'Give exactly one of --url, --text, --code or --file.');
    const k = kinds[0]; let o = null;
    if (k === 'url') { const why = await ownLink(t, String(a.url)); if (why) { say(t, 'box', `URL refused: ${why}.`); save(t); throw httpError(400, `Not accepted: ${why}.`); } o = { type: 'url', url: String(a.url), label: label || 'Link' }; }
    if (k === 'text') o = { type: 'text', text: String(a.text).slice(0, 20000), label: label || 'Text' };
    if (k === 'code') o = { type: 'code', code: String(a.code).slice(0, 20000), label: label || 'Code' };
    if (k === 'file') {
        const base = t.folder || callerCwd; const p = path.resolve(callerCwd || base, String(a.file));
        const real = fs.realpathSync(p); if (!t.folder || !(real === t.folder || real.startsWith(t.folder + path.sep))) throw httpError(403, 'Only files in this task\'s folder.');
        const st = fs.statSync(real); if (!st.isFile()) throw httpError(400, 'Not a file.'); if (st.size > 50 * 1024 * 1024) throw httpError(413, 'At most 50 MB.');
        if (t.outputs.filter(x => x.type === 'file').length >= 8) throw httpError(400, 'At most 8 files.');
        // A copy, so a later change in the folder cannot alter what was returned.
        const fid = crypto.randomBytes(16).toString('base64url'); const fd = path.join(dir, t.id); fs.mkdirSync(fd, { recursive: true, mode: 0o700 });
        fs.copyFileSync(real, path.join(fd, fid)); const name = path.basename(real).replace(/[^\w.-]/g, '_').slice(0, 120) || 'file';
        o = { type: 'file', label: label || name, file: { id: fid, name, size: st.size, mime: mimeOf(name) } };
    }
    o.at = Date.now(); t.outputs.push(o); say(t, 'agent', `Output: ${o.label}${o.url ? ` ${o.url}` : ''}`, { output: t.outputs.length - 1 }); t.nudges = 0; t.idleSince = null; save(t);
    return `Accepted: ${o.label}.${t.want !== 'any' && primaryOf(t) ? ' The goal is met: run `task done` when finished.' : ''}`;
}
const MIME = { pdf: 'application/pdf', zip: 'application/zip', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', txt: 'text/plain', md: 'text/markdown', html: 'text/html', csv: 'text/csv', json: 'application/json' };
const mimeOf = n => MIME[(n.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
export function filePath(t, fid) { const o = t.outputs.find(x => x.file?.id === fid); if (!o) return null; const p = path.join(dir, t.id, fid); return fs.existsSync(p) ? { path: p, ...o.file } : null; }

function ask(t, q) { const text = String(q || '').trim(); if (!text) throw httpError(400, 'Ask something.'); t.status = 'asking'; t.question = text.slice(0, 1000); say(t, 'agent', text, { ask: true }); save(t); notifyHook(t, 'asking'); return 'Asked. Wait: the answer will be typed here.'; }
async function done(t) {
    if (t.want !== 'any' && !primaryOf(t)) { const why = t.want === 'url' ? 'no working URL yet (task output --url)' : t.want === 'text' ? 'no answer yet (task output --text)' : 'no file yet (task output --file)'; say(t, 'box', `Not done: ${why}.`); save(t); throw httpError(409, `Not done: ${why}.`); }
    if (t.want === 'any' && !t.outputs.length) { throw httpError(409, 'Not done: give the result with task output first.'); }
    await finish(t, 'done'); return 'Done. Thank you.';
}
async function finish(t, status, reason = '') {
    t.status = status; t.finished = Date.now(); if (reason) t.reason = reason; delete t.question;
    t.keepUntil = Date.now() + t.keepMs; say(t, 'box', status === 'done' ? 'Done.' : status === 'stopped' ? 'Stopped.' : `Stuck: ${reason}`); save(t);
    // The agent session ends (it would hold 100–250 MB); the folder, servers and links stay until keepUntil.
    if (status !== 'stuck') { try { await shellsMod.kill(t.shell, { deleteScratch: false }); } catch { /* gone */ } }
    audit.record('activity', `task-${status}`, { actor: t.from, id: t.id, via: 'tasks', what: `${t.title}${reason ? `: ${reason}` : ''}` });
    notifyHook(t, status); for (const fn of listeners) { try { fn(t); } catch { /* listener */ } }
}
const listeners = [];
export function onFinish(fn) { listeners.push(fn); }
export function whenFinished(id) { return new Promise(resolve => { const t0 = get(id); if (t0 && !['working', 'asking'].includes(t0.status)) return resolve(t0); const fn = t => { if (t.id === id && t.status !== 'stuck') { listeners.splice(listeners.indexOf(fn), 1); resolve(t); } else if (t.id === id) resolve(t); }; listeners.push(fn); }); }
export const result = t => ({ kind: 'task', id: t.id, status: t.status, outputs: view(t).outputs, primary: view(t).primary });

kit.registerApp('task', {
    context(shell) { const t = shell?.name ? byShell(shell.name) : null; if (!t) throw httpError(403, 'This shell is not running a task.'); return { t, shell }; },
    tools: [
        { name: 'output', description: 'Give a result of this task: exactly one of url (a working public https link this task opened), text, code or file (a path in this folder), with an optional label.', inputSchema: kit.obj({ url: kit.str('Public https URL'), text: kit.str('Text to copy'), code: kit.str('Command or code'), file: kit.str('A file in this folder'), label: kit.str('Short label') }), run: (c, a) => output(c.t, a, c.shell.callerCwd || c.shell.cwd) },
        { name: 'ask', description: 'Ask the owner a question; the answer is typed into this session.', inputSchema: kit.obj({ question: kit.str('The question') }, ['question']), run: (c, a) => ask(c.t, a.question) },
        { name: 'done', description: 'End the task (refused while its goal is missing).', inputSchema: kit.obj({}), run: c => done(c.t) },
        { name: 'status', description: 'This task: its goal, outputs so far, and time left.', inputSchema: kit.obj({}), run: c => { const t = c.t; return `${t.id} [${t.status}] want ${t.want}; ${t.outputs.length} output(s)${t.outputs.length ? `: ${t.outputs.map(o => o.label).join(', ')}` : ''}; ${Math.max(0, Math.round((t.created + t.budgetMs - Date.now()) / 60000))} min left.`; } },
    ],
});

// ---------- what the owner can do ----------
export async function reply(id, text, by = 'you') {
    const t = get(id); if (!t) throw httpError(404, 'No such task.', 'state');
    if (!['asking', 'working', 'stuck'].includes(t.status)) throw httpError(409, `The task is ${t.status}.`, 'state');
    const msg = String(text || '').trim(); if (!msg) throw httpError(400, 'Say something.', 'bad_input');
    await shellsMod.tmux('send-keys', '-t', `${t.shell}:`, '-l', msg.slice(0, 4000)); await shellsMod.tmux('send-keys', '-t', `${t.shell}:`, 'Enter');
    if (t.status !== 'working') { t.status = 'working'; delete t.question; delete t.reason; }
    if (by !== 'box') { t.nudges = 0; t.idleSince = null; } say(t, by === 'box' ? 'box' : 'you', msg); save(t);
    audit.record('activity', 'task-reply', { actor: by, id: t.id, via: 'tasks', what: msg.slice(0, 160) });
    return view(t);
}
export async function extend(id, minutes = 15) {
    const t = get(id); if (!t) throw httpError(404, 'No such task.', 'state');
    if (['working', 'asking', 'stuck'].includes(t.status)) { t.budgetMs += Math.min(Math.max(Number(minutes) || 15, 5), 120) * 60_000; if (t.status === 'stuck') { t.status = 'working'; delete t.reason; t.nudges = 0; t.idleSince = null; try { await reply(id, 'You have more time. Continue the task.', 'box'); return view(get(id)); } catch { /* the session ended */ } } }
    else if (t.keepUntil) t.keepUntil += 24 * 3600_000;
    save(t); return view(t);
}
export async function stop(id) { const t = get(id); if (!t) throw httpError(404, 'No such task.', 'state'); if (['working', 'asking', 'stuck'].includes(t.status)) await finish(t, 'stopped'); return view(get(id)); }
export async function remove(id) {
    const t = get(id); if (!t) throw httpError(404, 'No such task.', 'state');
    if (['working', 'asking', 'stuck'].includes(t.status)) await finish(t, 'stopped');
    await cleanup(get(id)); return { removed: id };
}
async function cleanup(t) {
    if (!t || t.cleaned) return;
    try { await shellsMod.kill(t.shell, { deleteScratch: true }); } catch { /* gone */ }
    for (const s of await services.list().catch(() => [])) if (s.owner === t.shell) { try { await services.stop(s.slug); await services.remove(s.slug); } catch { /* gone */ } }
    for (const x of await tunnels.list().catch(() => [])) if (x.owner === t.shell && x.kind !== 'zoned') { try { await tunnels.close(x.port); } catch { /* gone */ } }
    if (t.folder && /\/scratch\//.test(t.folder)) { try { fs.rmSync(t.folder, { recursive: true, force: true }); } catch { /* gone */ } }
    try { fs.rmSync(path.join(dir, t.id), { recursive: true, force: true }); } catch { /* gone */ }
    t.cleaned = Date.now(); save(t); log('tasks', `${t.id}: folder, servers and links removed`);
}

// ---------- keeping it going ----------
async function tick() {
    const open = list({ limit: 200 }).filter(t => ['working', 'asking', 'stuck'].includes(t.status) || (t.keepUntil && !t.cleaned));
    if (!open.length) return;
    let st = null; try { st = await activity.status(); } catch { /* no sample */ }
    const alive = new Set(((shellsMod ? await shellsMod.list().catch(() => []) : [])).map(s => s.name));
    for (const t of open) {
        if (t.keepUntil && !t.cleaned && Date.now() > t.keepUntil && !['working', 'asking'].includes(t.status)) { await cleanup(t); continue; }
        if (!['working', 'asking'].includes(t.status)) continue;
        if (!alive.has(t.shell)) { await finish(t, primaryOf(t) ? 'done' : 'stuck', 'the agent session ended'); continue; }
        if (Date.now() - t.created > t.budgetMs) { await finish(t, 'stuck', `the ${Math.round(t.budgetMs / 60000)}-minute budget ran out`); continue; }
        if (t.status === 'asking') continue;
        const working = st ? st.working.includes(t.shell) : true;
        if (working) { if (t.idleSince) { t.idleSince = null; save(t); } continue; }
        if (!t.idleSince) { t.idleSince = Date.now(); save(t); continue; }
        if (Date.now() - t.idleSince < 3 * 60_000) continue;
        if (t.nudges >= 3) { await finish(t, 'stuck', 'the agent stopped without finishing (3 nudges)'); continue; }
        const goal = t.want === 'url' ? 'it needs a working public URL (task output --url)' : t.want === 'text' ? 'it needs the answer (task output --text)' : t.want === 'file' ? 'it needs the file (task output --file)' : 'give the result with task output, then task done';
        t.nudges++; t.idleSince = Date.now(); save(t);
        try { await reply(t.id, `The task is not finished: ${goal}. Continue.`, 'box'); } catch { /* ended */ }
    }
}
let timer = null;
export function start() { if (timer) return; timer = setInterval(() => tick().catch(e => log('tasks', `tick: ${e.message}`)), 60_000); timer.unref?.(); }
