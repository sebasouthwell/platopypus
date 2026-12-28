// Surfaces: the screens the phone app draws, generated on the box from what is running (contract v0.2, B3–B5).
//   home            box status, quick actions, what needs you, shells, services
//   approvals       one card per root request and hand-off waiting, with its two buttons
//   live/<project>  each PORTHOLE.md service: status, actions, groups, details, recent log
//   logs/<service>  a service's log (streams to sockets that subscribe)
// A document is {surface, version, title, back?, data?, body:[Node]}; version = the first 12 hex of SHA-256 of the JCS
// of the document without version. Nodes whose function this device cannot call are left out, so documents are per
// device. Sockets get RFC 6902 patches (or the whole document when that is smaller) for surfaces they have fetched.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { log } from './log.js';
import * as T from './devices.js';
import * as F from './functions.js';
import * as activity from './activity.js';
import * as services from './services.js';
import * as live from './live.js';
import * as elevate from './elevate.js';
import * as handoff from './handoff.js';
import * as tasks from './tasks.js';
import * as chat from './chat.js';
import * as finance from './finance/index.js';
import * as addons from './addons.js';

function httpError(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
let shellsMod = null, boxTitle = () => 'Box';
export function setup({ shells, title }) { shellsMod = shells; if (title) boxTitle = title; }
// Times as clock times (UTC), not "3 min ago": a surface must not change just because a minute passed.
const ago = t => { const d = new Date(t || Date.now()); const today = new Date().toISOString().slice(0, 10) === d.toISOString().slice(0, 10); return `${today ? '' : `${d.toUTCString().slice(5, 11)} `}${d.toUTCString().slice(17, 22)} UTC`; };
const tail = (s, n) => String(s || '').split('\n').filter(l => l.trim()).slice(-n).map(l => l.slice(0, 400));
export const versionOf = doc => { const { version, ...rest } = doc; return crypto.createHash('sha256').update(T.canonical(rest), 'utf8').digest('hex').slice(0, 12); };

// ---------- building ----------
async function ctx(device) { const fns = await F.all(); const by = new Map(fns.map(f => [f.id, f])); return { device, can: id => { const f = by.get(id); return !!f && F.canSee(device, f); } }; }
const projectId = p => String(p).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
// One snapshot of the box per update: every surface and every device built in the same moment share these reads.
const memo = new Map(); let memoAt = 0;
function once(key, fn) { if (Date.now() - memoAt > 1500) { memo.clear(); memoAt = Date.now(); } if (!memo.has(key)) memo.set(key, Promise.resolve().then(fn).catch(() => null)); return memo.get(key); }
async function liveProjects() { return (await once('live', () => live.list())) || []; }
async function serviceList() { return (await once('svcs', () => services.list())) || []; }
async function shellList() { return (await once('shells', () => (shellsMod ? shellsMod.list() : []))) || []; }
async function activityNow() { return once('activity', () => activity.status()); }

async function home(c) {
    const st = (await activityNow()) || { working: [], keepAlive: null, agents: [] }; const d = activity.decide(st);
    const owner = T.lastForeground();
    const detail = st.keepAlive ? `kept on until ${new Date(st.keepAlive.until).toUTCString().slice(17, 22)} UTC` : st.working.length ? `${st.working.length} agent${st.working.length === 1 ? '' : 's'} working` : owner && Date.now() - owner < 15 * 60_000 ? 'kept on while you use the app' : 'idle: may power off';
    const body = [{ id: 'home.status', type: 'status', state: st.working.length ? 'working' : d.stop ? 'idle' : 'running', label: 'Box on', detail }];
    const quick = ['box.keepAlive', 'shell.new', 'tunnel.open'].filter(c.can); if (quick.length) body.push({ id: 'home.actions', type: 'actions', items: quick });
    // Needs you
    const needs = [];
    for (const r of elevate.pending()) needs.push({ title: `Root request: ${String(r.cmd).slice(0, 80)}`, subtitle: `${r.shell ? `shell ${r.shell}` : 'a shell'} · ${ago(r.created || Date.now())}`, icon: 'lock.shield', badge: 'approve', open: 'approvals' });
    for (const h of handoff.list({ status: 'proposed' })) needs.push({ title: `Hand-off to ${h.app}: ${String(h.title).slice(0, 70)}`, subtitle: `from ${h.from.project || 'a folder'} · ${ago(h.created)}`, icon: 'arrow.triangle.branch', badge: 'approve', open: 'approvals' });
    if (needs.length) body.push({ id: 'home.needs', type: 'section', label: 'Needs you', body: [{ id: 'home.needs.list', type: 'list', rows: needs.slice(0, 20) }] });
    // Shells
    const shells = await shellList();
    const working = new Set(st.working);
    const srows = shells.filter(s => !/^(ho-|sc-|oneshot)/.test(s.name)).slice(0, 15).map(s => { const line = s.agent ? chat.statusLine(s.name, { working: working.has(s.name), screen: activity.paneText(s.name) }) : { state: 'idle', text: 'Shell' }; return { title: path.basename(s.cwd || '') || s.name, subtitle: `${s.agent ? s.agent[0].toUpperCase() + s.agent.slice(1) : 'Shell'} · ${line.text}`, icon: s.agent ? 'bubble.left.and.text.bubble.right' : 'terminal', state: line.state, open: s.agent ? `chat/${s.name}` : `shell/${s.name}` }; });
    if (srows.length) body.push({ id: 'home.shells', type: 'section', label: 'Shells', body: [{ id: 'home.shells.list', type: 'list', rows: srows }] });
    // Services: live projects first, then other servers
    const rows = [];
    for (const p of await liveProjects()) for (const s of p.services) rows.push({ title: s.title === s.key && p.services.length === 1 ? p.name : `${p.name} · ${s.title}`, subtitle: [s.running ? (s.port ? `port ${s.port}` : 'running') : 'stopped', s.host?.hostname].filter(Boolean).join(' · '), icon: 'server.rack', state: s.running ? 'running' : 'stopped', open: `live/${projectId(p.project)}` });
    const svcs = await serviceList();
    const liveSlugs = new Set((await liveProjects()).flatMap(p => p.services.map(s => s.slug)));
    for (const s of svcs.filter(x => !liveSlugs.has(x.slug)).slice(0, 15)) rows.push({ title: s.name || s.slug, subtitle: [s.alive ? (s.port ? `port ${s.port}` : 'running') : 'stopped', s.tunnel?.url].filter(Boolean).join(' · '), icon: 'server.rack', state: s.alive ? 'running' : 'stopped', open: `logs/${s.slug}` });
    if (rows.length) body.push({ id: 'home.services', type: 'section', label: 'Services', body: [{ id: 'home.services.list', type: 'list', rows: rows.slice(0, 30) }] });
    const recent = tasks.list({ limit: 6 }).filter(t => !t.deviceId || t.deviceId === c.device.id);
    if (recent.length) body.push({ id: 'home.tasks', type: 'section', label: 'Tasks', body: [{ id: 'home.tasks.list', type: 'list', rows: recent.map(t => ({ title: t.title, subtitle: `${t.status}${tasks.primaryOf(t)?.url ? ` · ${tasks.primaryOf(t).url}` : ''}`, icon: 'wand.and.stars', state: { working: 'working', asking: 'waiting', stuck: 'error', done: 'running', stopped: 'stopped' }[t.status] || 'idle', open: `task/${t.id}` })) }] });
    if (body.length === 1 && !quick.length) body.push({ id: 'home.empty', type: 'empty', text: 'Nothing running yet.' });
    return { surface: 'home', title: boxTitle(), body };
}

async function approvals(c) {
    const body = [];
    for (const r of elevate.pending()) {
        const id = String(r.id).replace(/[^\w-]/g, '');
        const kids = [{ id: `${id}.cmd`, type: 'text', style: 'mono', text: String(r.cmd).slice(0, 2000) }, { id: `${id}.kv`, type: 'keyValue', rows: [{ k: 'From', v: r.shell ? `shell ${r.shell}` : 'a shell' }, ...(r.cwd ? [{ k: 'Folder', v: r.cwd }] : []), ...(r.reason ? [{ k: 'Reason', v: String(r.reason).slice(0, 300) }] : []), { k: 'Asked', v: ago(r.created || Date.now()) }] }];
        if (c.can('elevate.decide')) kids.push({ id: `${id}.deny`, type: 'button', fn: 'elevate.decide', title: 'Deny', inputs: { id: r.id, decision: 'deny' } }, { id: `${id}.allow`, type: 'button', fn: 'elevate.decide', title: 'Allow', inputs: { id: r.id, decision: 'allow' } });
        else kids.push({ id: `${id}.note`, type: 'text', style: 'footnote', text: 'This device was not allowed to approve root requests: decide on the box.' });
        body.push({ id: `elv_${id}`, type: 'card', title: 'Root request', body: kids });
    }
    for (const h of handoff.list({ status: 'proposed' })) {
        const kids = [{ id: `${h.id}.t`, type: 'text', text: String(h.title).slice(0, 200) }, { id: `${h.id}.kv`, type: 'keyValue', rows: [{ k: 'From', v: h.from.project || h.from.cwd || '?' }, { k: 'Asked', v: ago(h.created) }] }, { id: `${h.id}.brief`, type: 'markdown', md: String(h.brief || '').slice(0, 1500) }];
        if (c.can('handoff.approve')) kids.push({ id: `${h.id}.no`, type: 'button', fn: 'handoff.approve', title: 'Decline', inputs: { id: h.id, decision: 'decline' } }, { id: `${h.id}.ok`, type: 'button', fn: 'handoff.approve', title: 'Approve', inputs: { id: h.id, decision: 'approve' } });
        body.push({ id: h.id, type: 'card', title: `Hand-off to ${{ research: 'Research', case: 'Conspiracy', jobs: 'Job Hunt', lab: 'Security Lab' }[h.app] || h.app}`, body: kids });
    }
    if (!body.length) body.push({ id: 'approvals.empty', type: 'empty', text: 'Nothing waiting for you.' });
    return { surface: 'approvals', title: 'Approvals', back: 'home', body };
}

async function liveSurface(c, pid) {
    const p = (await liveProjects()).find(x => projectId(x.project) === pid); if (!p) throw httpError(404, 'surface_unknown', `No live project ${pid}.`);
    const body = []; const data = { commit: p.commit ? String(p.commit).slice(0, 12) : '' };
    for (const s of p.services) {
        const k = String(s.key).replace(/[^\w-]/g, ''); const base = `live.${pid}.${String(s.key).toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}`;
        const kids = [{ id: `${k}.status`, type: 'status', state: s.running ? (s.listening === false ? 'starting' : 'running') : 'stopped', label: s.title, ...(s.port || s.host ? { detail: [s.port ? `port ${s.port}` : null, s.host?.hostname].filter(Boolean).join(' · ') } : {}) }];
        const acts = [`${base}.${s.running ? 'restart' : 'start'}`, ...(s.running ? [`${base}.stop`] : []), ...s.actions.map(a => `${base}.action.${a.i}`), `${base}.logs`].filter(c.can);
        if (acts.length) kids.push({ id: `${k}.actions`, type: 'actions', items: acts });
        for (const g of s.groups) for (const a of g.actions || []) { const fn = `${base}.group.${g.i}.${a.i}`; if (c.can(fn)) kids.push({ id: `${k}.group${g.i}.${a.i}`, type: 'group', fn, list: `${base}.group.${g.i}`, label: `${g.label}: ${a.label}` }); }
        const kv = [...(p.commit ? [{ k: 'Version', v: '{{commit}}' }] : []), ...(s.startedAt ? [{ k: 'Up since', v: new Date(s.startedAt).toUTCString().slice(5, 22) }] : []), ...(s.image ? [{ k: 'Image', v: s.image }] : [])];
        if (kv.length) kids.push({ id: `${k}.kv`, type: 'keyValue', rows: kv });
        if (s.host?.url) kids.push({ id: `${k}.link`, type: 'link', url: s.host.url, title: s.host.hostname });
        let initial = []; try { initial = tail(services.logs(s.slug, 40), 20); } catch { /* no log yet */ }
        kids.push({ id: `${k}.log`, type: 'log', source: `svc.${s.slug}`, lines: 50, initial });
        body.push(p.services.length === 1 ? kids : { id: `${k}.section`, type: 'section', label: s.title, body: kids });
    }
    return { surface: `live/${pid}`, title: p.name, back: 'home', data, body: body.flat() };
}

async function logsSurface(c, slug) {
    const s = (await serviceList()).find(x => x.slug === slug); if (!s) throw httpError(404, 'surface_unknown', `No service ${slug}.`);
    const body = [{ id: 'logs.status', type: 'status', state: s.alive ? 'running' : 'stopped', label: s.name || s.slug, ...(s.port ? { detail: `port ${s.port}` } : {}) }];
    const acts = [s.alive ? 'svc.restart' : 'svc.start'].filter(c.can);
    if (acts.length) body.push({ id: 'logs.restart', type: 'button', fn: acts[0], title: s.alive ? 'Restart' : 'Start', inputs: { name: s.slug } });
    body.push({ id: 'logs.log', type: 'log', source: `svc.${s.slug}`, lines: 200, initial: tail(services.logs(s.slug, 200), 100) });
    return { surface: `logs/${slug}`, title: `${s.name || s.slug} logs`, back: 'home', body };
}

function taskSurface(c, id) {
    const t = tasks.get(id); if (!t || (t.deviceId && t.deviceId !== c.device.id)) throw httpError(404, 'surface_unknown', `No task ${id}.`);
    const v = tasks.view(t); const running = ['working', 'asking', 'stuck'].includes(t.status);
    const body = [{ id: 'task.status', type: 'status', state: { working: 'working', asking: 'waiting', stuck: 'error', done: 'running', stopped: 'stopped' }[t.status] || 'idle', label: { working: 'Working', asking: 'Waiting for you', stuck: 'Stuck', done: 'Done', stopped: 'Stopped' }[t.status] || t.status, detail: t.status === 'asking' ? t.question : t.status === 'stuck' ? t.reason : `${t.agent} · want ${t.want}` }];
    const p = v.primary;
    if (p) body.push({ id: 'task.primary', type: 'card', title: p.label, body: [p.url ? { id: 'task.primary.link', type: 'link', url: p.url, title: p.url } : { id: 'task.primary.text', type: 'text', style: 'mono', text: String(p.text || p.code || '').slice(0, 4000) }] });
    const others = t.outputs.map((o, i) => ({ o, i })).filter(({ o }) => o !== tasks.primaryOf(t));
    if (others.length) body.push({ id: 'task.outputs', type: 'section', label: 'Outputs', body: others.map(({ o, i }) => o.file ? { id: `task.out${i}`, type: 'link', url: `/api/app/v1/file/${t.id}.${o.file.id}`, title: `${o.label} (${Math.max(1, Math.round(o.file.size / 1024))} KB)` } : o.url ? { id: `task.out${i}`, type: 'link', url: o.url, title: o.label } : { id: `task.out${i}`, type: 'keyValue', rows: [{ k: o.label, v: String(o.text || o.code || '').slice(0, 2000) }] }) });
    if (t.status === 'asking' && c.can('task.reply')) body.push({ id: 'task.reply', type: 'form', fn: 'task.reply', submit: 'Reply', fields: [{ name: 'text', label: t.question.slice(0, 200), type: 'text', required: true }], inputs: { id: t.id } });
    body.push({ id: 'task.thread', type: 'section', label: 'Thread', body: [{ id: 'task.thread.list', type: 'list', rows: t.thread.slice(-40).map(m => ({ title: m.text.slice(0, 300), subtitle: `${m.who} · ${ago(m.at)}`, icon: m.who === 'you' ? 'person' : m.who === 'agent' ? 'cpu' : 'info.circle' })) }] });
    if (running && t.status !== 'asking' && c.can('task.reply')) body.push({ id: 'task.message', type: 'form', fn: 'task.reply', submit: 'Send', fields: [{ name: 'text', label: 'Message the agent', type: 'text', required: true }], inputs: { id: t.id } });
    const acts = [running ? ['task.extend', 'More time'] : ['task.extend', 'Keep 24 h longer'], ...(running ? [['task.stop', 'Stop']] : []), ['task.delete', 'Delete']].filter(([fn]) => c.can(fn));
    for (const [fn, title] of acts) body.push({ id: `task.${fn.split('.')[1]}`, type: 'button', fn, title, inputs: { id: t.id } });
    body.push({ id: 'task.details', type: 'keyValue', rows: [{ k: 'Started', v: ago(t.created) }, { k: 'Budget', v: `${Math.round(t.budgetMs / 60000)} min` }, ...(t.keepUntil ? [{ k: 'Kept until', v: ago(t.keepUntil) }] : []), { k: 'From', v: t.from }] });
    return { surface: `task/${t.id}`, title: t.title, back: 'home', body };
}
async function chatSurface(c, name) {
    let ch; try { ch = await chat.get(name, { limit: 30, working: ((await activityNow())?.working || []).includes(name) }); } catch { throw httpError(404, 'surface_unknown', `No shell ${name}.`); }
    const body = [{ id: 'chat.status', type: 'status', state: ch.state === 'waiting' ? 'waiting' : ch.state, label: ch.state === 'waiting' ? 'Waiting for you' : ch.state === 'working' ? 'Working' : 'Idle', detail: `${ch.agent} · ${ch.runAs === 'agent' ? 'agent user' : 'root'}` }];
    const nodes = ch.items.map(it => it.kind === 'user' ? { id: `m.${it.id}`, type: 'text', text: clip(it.text, 2000) } : it.kind === 'assistant' ? { id: `m.${it.id}`, type: 'markdown', md: clip(it.text, 6000) } : it.kind === 'tool' ? { id: `m.${it.id}`, type: 'text', style: 'footnote', text: `${it.status === 'error' ? '✗' : it.status === 'running' ? '…' : '✓'} ${it.summary}${it.added || it.removed ? ` +${it.added || 0} −${it.removed || 0}` : ''}` } : { id: `m.${it.id}`, type: 'text', style: 'mono', text: clip(it.text, 6000) });
    body.push({ id: 'chat.items', type: 'section', label: 'Conversation', body: nodes.length ? nodes : [{ id: 'chat.empty', type: 'empty', text: 'Nothing yet.' }] });
    if (ch.prompt && c.can('chat.key')) body.push({ id: 'chat.prompt', type: 'card', title: ch.prompt.text || 'The agent asks', body: ch.prompt.options.map(o => ({ id: `chat.key.${o.key}`, type: 'button', fn: 'chat.key', title: `${o.key === 'esc' ? '' : `${o.key}. `}${o.label}`, inputs: { shell: name, key: o.key } })) });
    if (c.can('chat.send')) body.push({ id: 'chat.send', type: 'form', fn: 'chat.send', submit: 'Send', fields: [{ name: 'text', label: 'Message', type: 'text', required: true }], inputs: { shell: name } });
    return { surface: `chat/${name}`, title: path.basename(shellsMod?.shellMeta(name)?.cwd || '') || name, back: 'home', body };
}
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// finance, finance/tonight: the Finance app's figures for the phone (a Live Activity reads finance/tonight).
async function financeSurface(name) {
    if (!(await addons.isAdded('finance')) || !finance.ready() || !finance.settings().configured) throw httpError(404, 'surface_unknown', 'Finance is not set up on this box.');
    await finance.openDb(); const d = finance.surfaceData(); const gbp = v => (v === null || v === undefined ? '–' : `£${(v / 100).toFixed(2)}`);
    if (name === 'finance/tonight') {
        const t = d.tonight;
        return { surface: name, title: 'Night out', back: 'finance', data: t, body: t ? [{ id: 'fin.tonight', type: 'status', state: 'running', label: `${gbp(t.total)} tonight`, detail: `${gbp(t.lastHour)} in the last hour${t.usual ? ` · a usual night is about ${gbp(t.usual)}` : ''}${t.limitLeft !== null ? ` · ${gbp(t.limitLeft)} left of the nights-out limit` : ''}` }] : [{ id: 'fin.tonight.none', type: 'empty', text: 'No night out going.' }] };
    }
    const s = d.summary;
    return { surface: name, title: 'Finance', back: 'home', data: { ...s, tonight: d.tonight }, body: [
        { id: 'fin.left', type: 'status', state: s.left !== null && s.left < 0 ? 'error' : 'running', label: s.left === null ? `Spent ${gbp(s.spent)}` : `${gbp(s.left)} left until payday`, detail: `${s.daysLeft} days · about ${gbp(s.perDay)} a day${s.billsDue ? ` · bills to go ${gbp(s.billsDue)}` : ''}` },
        ...(s.objective ? [{ id: 'fin.save', type: 'text', text: `Saving: ${gbp(s.saved)} of ${gbp(s.objective)}` }] : []),
        ...(s.warnings ? [{ id: 'fin.warn', type: 'text', text: `${s.warnings} warning${s.warnings === 1 ? '' : 's'} in Finance` }] : []),
        ...(d.tonight ? [{ id: 'fin.night', type: 'link', url: 'surface:finance/tonight', title: `Night out: ${gbp(d.tonight.total)} so far` }] : []),
    ] };
}
export const NAME_RE = /^(home|approvals|finance|finance\/tonight|live\/[a-z0-9_-]{1,40}|logs\/[\w.:-]{1,80}|task\/t_[a-z0-9]{6,12}|chat\/[\w.-]{1,80})$/;
export async function build(device, name) {
    if (!NAME_RE.test(String(name))) throw httpError(404, 'surface_unknown', `No surface ${String(name).slice(0, 80)}.`);
    const c = await ctx(device);
    const doc = name === 'finance' || name === 'finance/tonight' ? await financeSurface(name) : name === 'home' ? await home(c) : name === 'approvals' ? await approvals(c) : name.startsWith('live/') ? await liveSurface(c, name.slice(5)) : name.startsWith('task/') ? taskSurface(c, name.slice(5)) : name.startsWith('chat/') ? await chatSurface(c, name.slice(5)) : await logsSurface(c, name.slice(5));
    return { ...doc, version: versionOf(doc) };
}
export async function manifest(device, seq) {
    const surfaces = {};
    for (const n of ['home', 'approvals', ...(await liveProjects()).map(p => `live/${projectId(p.project)}`)]) { try { surfaces[n] = (await build(device, n)).version; } catch { /* gone */ } }
    const fns = await F.list(device);
    return { box: T.boxPublic().fingerprint, seq, functions: fns.hash, surfaces, tabs: [{ surface: 'home', title: 'Home', icon: 'house' }, { surface: 'approvals', title: 'Approvals', icon: 'checkmark.shield' }] };
}

// ---------- RFC 6902 patches ----------
const esc = k => String(k).replace(/~/g, '~0').replace(/\//g, '~1');
export function diff(a, b, at = '', ops = []) {
    if (a === b) return ops;
    const obj = x => x && typeof x === 'object' && !Array.isArray(x);
    if (Array.isArray(a) && Array.isArray(b)) {
        // Nodes and rows: patch element by element while lengths agree; otherwise patch the common part and add or remove the tail.
        const n = Math.min(a.length, b.length);
        for (let i = 0; i < n; i++) diff(a[i], b[i], `${at}/${i}`, ops);
        for (let i = a.length - 1; i >= n; i--) ops.push({ op: 'remove', path: `${at}/${i}` });
        for (let i = n; i < b.length; i++) ops.push({ op: 'add', path: `${at}/${i}`, value: b[i] });
        return ops;
    }
    if (obj(a) && obj(b)) {
        for (const k of Object.keys(a)) if (!(k in b)) ops.push({ op: 'remove', path: `${at}/${esc(k)}` });
        for (const k of Object.keys(b)) { if (!(k in a)) ops.push({ op: 'add', path: `${at}/${esc(k)}`, value: b[k] }); else diff(a[k], b[k], `${at}/${esc(k)}`, ops); }
        return ops;
    }
    ops.push({ op: 'replace', path: at, value: b });
    return ops;
}
// Apply (for tests): plain JSON Pointers, add/remove/replace only.
export function apply(doc, ops) {
    const out = JSON.parse(JSON.stringify(doc));
    for (const o of ops) {
        const parts = o.path.split('/').slice(1).map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'));
        if (!parts.length) return JSON.parse(JSON.stringify(o.value));
        let cur = out; for (const p of parts.slice(0, -1)) cur = cur[Array.isArray(cur) ? Number(p) : p];
        const last = parts.at(-1);
        if (Array.isArray(cur)) { const i = last === '-' ? cur.length : Number(last); if (o.op === 'add') cur.splice(i, 0, o.value); else if (o.op === 'remove') cur.splice(i, 1); else cur[i] = o.value; }
        else if (o.op === 'remove') delete cur[last]; else cur[last] = o.value;
    }
    return out;
}

// ---------- the stream: change-driven, not polled ----------
// Nothing is rebuilt while nothing changes. A change is announced with changed(topic): every successful request that
// changes something (the app, the web page, the box CLIs agents use: server.js calls changed() from send()), a
// long-running call finishing, the activity sampler seeing agents start or stop working. Changes are collected for
// 400 ms, then each socket's fetched surfaces that depend on them are rebuilt from one shared snapshot (once()), and
// only real differences go out. Things nobody announces (a server dying on its own) are caught by a check once a minute.
// Logs: only subscribed ones, by file size every 2 s, reading just the new bytes.
let seq = 0;
export const nextSeq = () => ++seq;
const socks = new Set();   // { ws, device, docs: Map(name → doc), logs: Map(source → { file, offset }), fnHash }
function sendTo(s, frame) { try { s.ws.send(JSON.stringify({ ...frame, seq: nextSeq() })); } catch { /* closing */ } }
export async function open(ws, device) {
    const s = { ws, device, docs: new Map(), logs: new Map(), fnHash: null };
    socks.add(s); ws.on('close', () => socks.delete(s));
    if (!lastSig) signature().then(x => { lastSig = x; }).catch(() => {});   // the minute check compares with now, not with nothing
    const seqNow = nextSeq(); const m = await manifest(device, seqNow); s.fnHash = m.functions;
    try { ws.send(JSON.stringify({ t: 'hello', seq: seqNow, deviceId: device.id, ts: Date.now(), manifest: m })); } catch { /* closing */ }
    return s;
}
// The app fetched a surface over HTTP: this device's sockets now follow it (at most 12 surfaces per socket).
export function fetched(device, doc) {
    for (const s of socks) if (s.device.id === device.id) {
        s.docs.delete(doc.surface); s.docs.set(doc.surface, doc);
        while (s.docs.size > 12) s.docs.delete(s.docs.keys().next().value);
    }
}
export function message(s, m) {
    if (m.t === 'sub' && Array.isArray(m.logs)) for (const src of m.logs.slice(0, 10)) {
        const slug = String(src).match(/^svc\.([\w.:-]{1,80})$/)?.[1]; const file = slug ? services.logFile(slug) : null; if (!file) continue;
        let offset = 0; try { offset = fs.statSync(file).size; } catch { /* not there yet */ }
        s.logs.set(String(src), { file, offset });
    }
    if (m.t === 'unsub' && Array.isArray(m.logs)) for (const src of m.logs) s.logs.delete(String(src));
    if (s.logs.size) startLogs();
}
const follows = new Map();   // socket → Map(shell → { lastPrompt })
export function followChat(device, shell) { for (const s of socks) if (s.device.id === device.id) { if (!follows.has(s)) follows.set(s, new Map()); const m = follows.get(s); m.set(shell, m.get(shell) || { lastPrompt: null }); while (m.size > 6) m.delete(m.keys().next().value); } startChats(); }
let chatTimer = null;
function startChats() {
    if (chatTimer) return;
    chatTimer = setInterval(async () => {
        for (const [s, m] of [...follows]) { if (!socks.has(s)) follows.delete(s); }
        if (!follows.size) { clearInterval(chatTimer); chatTimer = null; return; }
        const shells = new Set([...follows.values()].flatMap(m => [...m.keys()]));
        for (const name of shells) {
            const r = chat.read(name); if (!r) continue;
            let screen = ''; try { screen = shellsMod ? String(await shellsMod.tmux('capture-pane', '-p', '-t', `${name}:`, '-S', '-40')) : ''; } catch { /* gone */ }
            const prompt = chat.detectPrompt(screen); const pkey = prompt ? JSON.stringify(prompt) : null;
            const items = r.changed.slice(-50).map(({ toolId, result, ...x }) => x);
            for (const [s, m] of follows) {
                const f = m.get(name); if (!f) continue;
                const extra = pkey !== f.lastPrompt ? [prompt ? { id: `prompt.${Date.now()}`, at: Date.now(), kind: 'prompt', ...prompt } : { id: `status.${Date.now()}`, at: Date.now(), kind: 'status', state: 'working', text: 'Answered' }] : [];
                f.lastPrompt = pkey;
                if (items.length || extra.length) sendTo(s, { t: 'event', kind: 'chat', shell: name, items: [...items, ...extra] });
            }
        }
    }, 2000);
    chatTimer.unref?.();
}
export function event(deviceId, ev) { for (const s of socks) if (!deviceId || s.device.id === deviceId) sendTo(s, { t: 'event', ...ev }); }

// Which surfaces a change touches.
function touches(name, topics) {
    if (topics.has('any') || name === 'home') return true;
    if (name === 'approvals') return topics.has('approvals');
    if (name.startsWith('task/')) return topics.has('tasks');
    if (name.startsWith('chat/')) return topics.has('chat');
    if (name === 'finance' || name.startsWith('finance/')) return topics.has('finance');
    return topics.has('services');   // live/<project>, logs/<service>
}
// What a request changed, from its path (server.js: every successful non-GET request).
export function topicOf(url) {
    const p = String(url || '').split('?')[0];
    if (/^\/api\/(elevate|handoffs?|schedules)/.test(p) || /^\/api\/app\/v1\/fn\/(elevate|handoff)\./.test(p)) return 'approvals';
    if (/^\/api\/(servers|services|live|svc|portholerun|tunnels)/.test(p) || /^\/api\/app\/v1\/fn\/(svc|live|run|tunnel)\./.test(p)) return 'services';
    if (/^\/api\/finance/.test(p)) return 'finance';
    if (/^\/api\/(shells|keepalive|power|activity)/.test(p) || /^\/api\/app\/v1\/fn\/(shell|box)\./.test(p)) return 'box';
    if (/^\/api\/app\/v1\/(challenge|session|pair|signout)/.test(p) || /^\/api\/(login|logout|prefs|security)/.test(p)) return null;   // nothing a surface shows
    return 'any';
}
let dirty = new Set(), flushTimer = null, flushing = false;
export function changed(topic = 'any') {
    if (!topic) return;
    memo.clear(); memoAt = 0;   // a change makes the shared snapshot stale, whoever reads it next
    if (!socks.size) return;
    dirty.add(topic);
    if (!flushTimer) flushTimer = setTimeout(flush, 400);
}
async function flush() {
    flushTimer = null;
    if (flushing) { flushTimer = setTimeout(flush, 1000); return; }
    const topics = dirty; dirty = new Set(); if (!topics.size || !socks.size) return;
    flushing = true; const t0 = Date.now(); let built = 0;
    try {
        for (const s of [...socks]) {
            const dev = T.get(s.device.id); if (!dev) { socks.delete(s); continue; } s.device = dev;
            for (const [name, old] of [...s.docs]) {
                if (!touches(name, topics)) continue;
                let doc; try { doc = await build(dev, name); built++; } catch { s.docs.delete(name); continue; }
                if (doc.version === old.version) continue;
                const ops = diff(old, doc);
                if (JSON.stringify(ops).length < JSON.stringify(doc).length) sendTo(s, { t: 'patch', surface: name, from: old.version, to: doc.version, ops });
                else sendTo(s, { t: 'surface', surface: name, version: doc.version, doc });
                s.docs.set(name, doc);
            }
            if (topics.has('any') || topics.has('services')) { try { const h = (await F.list(dev)).hash; if (h !== s.fnHash) { s.fnHash = h; sendTo(s, { t: 'functions', hash: h }); } } catch { /* next time */ } }
        }
    } finally {
        flushing = false;
        const ms = Date.now() - t0; if (ms > 1500) log('app', `surface update took ${ms} ms (${built} built, topics ${[...topics].join(',')})`);
    }
}
// Logs: by file size, new bytes only (at most 64 KB a round), every 2 s while someone subscribes.
let logTimer = null;
function startLogs() {
    if (logTimer) return;
    logTimer = setInterval(() => {
        let any = false;
        for (const s of socks) for (const [src, st] of s.logs) {
            any = true; let size = 0; try { size = fs.statSync(st.file).size; } catch { continue; }
            if (size < st.offset) { st.offset = size; continue; }   // rotated or truncated
            if (size === st.offset) continue;
            const from = Math.max(st.offset, size - 64 * 1024); const buf = Buffer.alloc(size - from);
            try { const fd = fs.openSync(st.file, 'r'); try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); } } catch { continue; }
            st.offset = size;
            const lines = buf.toString('utf8').split('\n').filter(l => l.trim()).map(l => l.slice(0, 400)).slice(-200);
            if (lines.length) sendTo(s, { t: 'event', kind: 'log', source: src, lines });
        }
        if (!any) { clearInterval(logTimer); logTimer = null; }
    }, 2000);
    logTimer.unref?.();
}
// Once a minute, only while a phone is connected: a cheap signature of what nobody announces (servers dying, shells
// ending, keep-alive running out). A full rebuild happens only if it changed, and at most every 10 minutes regardless.
let safety = null, lastSig = '', lastFull = 0;
async function signature() {
    let sessions = ''; try { sessions = shellsMod ? String(await shellsMod.tmux('list-sessions', '-F', '#{session_name}')).split('\n').sort().join(',') : ''; } catch { /* no tmux server */ }
    const k = activity.keepAlive();
    return [services.aliveSignature(), sessions, elevate.pending().map(r => r.id).join(','), handoff.list({ status: 'proposed' }).map(h => h.id).join(','), k ? k.until : 0].join('|');
}
export function start() {
    if (safety) return;
    activity.onWorkingChange?.(() => changed('box'));
    safety = setInterval(async () => {
        if (!socks.size) return;
        let sig = ''; try { sig = await signature(); } catch { sig = String(Date.now()); }
        if (sig !== lastSig) { lastSig = sig; changed('any'); }
        else if (Date.now() - lastFull > 10 * 60_000) { lastFull = Date.now(); changed('any'); }
    }, 60_000);
    safety.unref?.();
}
export const _socks = socks;
