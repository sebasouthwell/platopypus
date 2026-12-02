// Surfaces: the screens the phone app draws, generated on the box from what is running (contract v0.2, B3–B5).
//   home            box status, quick actions, what needs you, shells, services
//   approvals       one card per root request and hand-off waiting, with its two buttons
//   live/<project>  each PORTHOLE.md service: status, actions, groups, details, recent log
//   logs/<service>  a service's log (streams to sockets that subscribe)
// A document is {surface, version, title, back?, data?, body:[Node]}; version = the first 12 hex of SHA-256 of the JCS
// of the document without version. Nodes whose function this device cannot call are left out, so documents are per
// device. Sockets get RFC 6902 patches (or the whole document when that is smaller) for surfaces they have fetched.
import crypto from 'node:crypto';
import path from 'node:path';
import * as T from './devices.js';
import * as F from './functions.js';
import * as activity from './activity.js';
import * as services from './services.js';
import * as live from './live.js';
import * as elevate from './elevate.js';
import * as handoff from './handoff.js';

function httpError(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
let shellsMod = null, boxTitle = () => 'Box';
export function setup({ shells, title }) { shellsMod = shells; if (title) boxTitle = title; }
const ago = t => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };
const tail = (s, n) => String(s || '').split('\n').filter(l => l.trim()).slice(-n).map(l => l.slice(0, 400));
export const versionOf = doc => { const { version, ...rest } = doc; return crypto.createHash('sha256').update(T.canonical(rest), 'utf8').digest('hex').slice(0, 12); };

// ---------- building ----------
async function ctx(device) { const fns = await F.all(); const by = new Map(fns.map(f => [f.id, f])); return { device, can: id => { const f = by.get(id); return !!f && F.canSee(device, f); } }; }
const projectId = p => String(p).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
async function liveProjects() { try { return await live.list(); } catch { return []; } }

async function home(c) {
    const st = await activity.status(); const d = activity.decide(st);
    const owner = T.lastForeground();
    const detail = st.keepAlive ? `kept on until ${new Date(st.keepAlive.until).toUTCString().slice(17, 22)} UTC` : st.working.length ? `${st.working.length} agent${st.working.length === 1 ? '' : 's'} working` : owner && Date.now() - owner < 15 * 60_000 ? `kept on: you used the app ${ago(owner)} ago` : 'idle: may power off';
    const body = [{ id: 'home.status', type: 'status', state: st.working.length ? 'working' : d.stop ? 'idle' : 'running', label: 'Box on', detail }];
    const quick = ['box.keepAlive', 'shell.new', 'tunnel.open'].filter(c.can); if (quick.length) body.push({ id: 'home.actions', type: 'actions', items: quick });
    // Needs you
    const needs = [];
    for (const r of elevate.pending()) needs.push({ title: `Root request: ${String(r.cmd).slice(0, 80)}`, subtitle: `${r.shell ? `shell ${r.shell}` : 'a shell'} · ${ago(r.created || Date.now())}`, icon: 'lock.shield', badge: 'approve', open: 'approvals' });
    for (const h of handoff.list({ status: 'proposed' })) needs.push({ title: `Hand-off to ${h.app}: ${String(h.title).slice(0, 70)}`, subtitle: `from ${h.from.project || 'a folder'} · ${ago(h.created)}`, icon: 'arrow.triangle.branch', badge: 'approve', open: 'approvals' });
    if (needs.length) body.push({ id: 'home.needs', type: 'section', label: 'Needs you', body: [{ id: 'home.needs.list', type: 'list', rows: needs.slice(0, 20) }] });
    // Shells
    let shells = []; try { shells = shellsMod ? await shellsMod.list() : []; } catch { /* none */ }
    const working = new Set(st.working);
    const srows = shells.filter(s => !/^(ho-|sc-|oneshot)/.test(s.name)).slice(0, 15).map(s => ({ title: path.basename(s.cwd || '') || s.name, subtitle: `${s.agent ? s.agent[0].toUpperCase() + s.agent.slice(1) : 'Shell'} · ${working.has(s.name) ? 'working' : 'idle'}`, icon: 'terminal', state: working.has(s.name) ? 'working' : 'idle', open: `shell/${s.name}` }));
    if (srows.length) body.push({ id: 'home.shells', type: 'section', label: 'Shells', body: [{ id: 'home.shells.list', type: 'list', rows: srows }] });
    // Services: live projects first, then other servers
    const rows = [];
    for (const p of await liveProjects()) for (const s of p.services) rows.push({ title: s.title === s.key && p.services.length === 1 ? p.name : `${p.name} · ${s.title}`, subtitle: [s.running ? (s.port ? `port ${s.port}` : 'running') : 'stopped', s.host?.hostname].filter(Boolean).join(' · '), icon: 'server.rack', state: s.running ? 'running' : 'stopped', open: `live/${projectId(p.project)}` });
    let svcs = []; try { svcs = await services.list(); } catch { /* none */ }
    const liveSlugs = new Set((await liveProjects()).flatMap(p => p.services.map(s => s.slug)));
    for (const s of svcs.filter(x => !liveSlugs.has(x.slug)).slice(0, 15)) rows.push({ title: s.name || s.slug, subtitle: [s.alive ? (s.port ? `port ${s.port}` : 'running') : 'stopped', s.tunnel?.url].filter(Boolean).join(' · '), icon: 'server.rack', state: s.alive ? 'running' : 'stopped', open: `logs/${s.slug}` });
    if (rows.length) body.push({ id: 'home.services', type: 'section', label: 'Services', body: [{ id: 'home.services.list', type: 'list', rows: rows.slice(0, 30) }] });
    if (body.length === 1 && !quick.length) body.push({ id: 'home.empty', type: 'empty', text: 'Nothing running yet.' });
    return { surface: 'home', title: boxTitle(), body };
}

async function approvals(c) {
    const body = [];
    for (const r of elevate.pending()) {
        const id = String(r.id).replace(/[^\w-]/g, '');
        const kids = [{ id: `${id}.cmd`, type: 'text', style: 'mono', text: String(r.cmd).slice(0, 2000) }, { id: `${id}.kv`, type: 'keyValue', rows: [{ k: 'From', v: r.shell ? `shell ${r.shell}` : 'a shell' }, ...(r.cwd ? [{ k: 'Folder', v: r.cwd }] : []), ...(r.reason ? [{ k: 'Reason', v: String(r.reason).slice(0, 300) }] : []), { k: 'Asked', v: `${ago(r.created || Date.now())} ago` }] }];
        if (c.can('elevate.decide')) kids.push({ id: `${id}.deny`, type: 'button', fn: 'elevate.decide', title: 'Deny', inputs: { id: r.id, decision: 'deny' } }, { id: `${id}.allow`, type: 'button', fn: 'elevate.decide', title: 'Allow', inputs: { id: r.id, decision: 'allow' } });
        else kids.push({ id: `${id}.note`, type: 'text', style: 'footnote', text: 'This device was not allowed to approve root requests: decide on the box.' });
        body.push({ id: `elv_${id}`, type: 'card', title: 'Root request', body: kids });
    }
    for (const h of handoff.list({ status: 'proposed' })) {
        const kids = [{ id: `${h.id}.t`, type: 'text', text: String(h.title).slice(0, 200) }, { id: `${h.id}.kv`, type: 'keyValue', rows: [{ k: 'From', v: h.from.project || h.from.cwd || '?' }, { k: 'Asked', v: `${ago(h.created)} ago` }] }, { id: `${h.id}.brief`, type: 'markdown', md: String(h.brief || '').slice(0, 1500) }];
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
    const s = (await services.list()).find(x => x.slug === slug); if (!s) throw httpError(404, 'surface_unknown', `No service ${slug}.`);
    const body = [{ id: 'logs.status', type: 'status', state: s.alive ? 'running' : 'stopped', label: s.name || s.slug, ...(s.port ? { detail: `port ${s.port}` } : {}) }];
    const acts = [s.alive ? 'svc.restart' : 'svc.start'].filter(c.can);
    if (acts.length) body.push({ id: 'logs.restart', type: 'button', fn: acts[0], title: s.alive ? 'Restart' : 'Start', inputs: { name: s.slug } });
    body.push({ id: 'logs.log', type: 'log', source: `svc.${s.slug}`, lines: 200, initial: tail(services.logs(s.slug, 200), 100) });
    return { surface: `logs/${slug}`, title: `${s.name || s.slug} logs`, back: 'home', body };
}

export const NAME_RE = /^(home|approvals|live\/[a-z0-9_-]{1,40}|logs\/[\w.:-]{1,80})$/;
export async function build(device, name) {
    if (!NAME_RE.test(String(name))) throw httpError(404, 'surface_unknown', `No surface ${String(name).slice(0, 80)}.`);
    const c = await ctx(device);
    const doc = name === 'home' ? await home(c) : name === 'approvals' ? await approvals(c) : name.startsWith('live/') ? await liveSurface(c, name.slice(5)) : await logsSurface(c, name.slice(5));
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

// ---------- the stream ----------
let seq = 0;
export const nextSeq = () => ++seq;
const socks = new Set();   // { ws, device, docs: Map(name → doc), logs: Map(source → last line count), fnHash }
function sendTo(s, frame) { try { s.ws.send(JSON.stringify({ ...frame, seq: nextSeq() })); } catch { /* closing */ } }
export async function open(ws, device) {
    const s = { ws, device, docs: new Map(), logs: new Map(), fnHash: null };
    socks.add(s); ws.on('close', () => socks.delete(s));
    const seqNow = nextSeq(); const m = await manifest(device, seqNow); s.fnHash = m.functions;
    try { ws.send(JSON.stringify({ t: 'hello', seq: seqNow, deviceId: device.id, ts: Date.now(), manifest: m })); } catch { /* closing */ }
    return s;
}
// The app fetched a surface over HTTP: this device's sockets now follow it.
export function fetched(device, doc) { for (const s of socks) if (s.device.id === device.id) s.docs.set(doc.surface, doc); }
export function message(s, m) {
    if (m.t === 'sub' && Array.isArray(m.logs)) for (const src of m.logs.slice(0, 10)) if (/^svc\.[\w.:-]{1,80}$/.test(String(src))) s.logs.set(String(src), null);
    if (m.t === 'unsub' && Array.isArray(m.logs)) for (const src of m.logs) s.logs.delete(String(src));
}
export function event(deviceId, ev) { for (const s of socks) if (!deviceId || s.device.id === deviceId) sendTo(s, { t: 'event', ...ev }); }
async function tick() {
    for (const s of [...socks]) {
        const dev = T.get(s.device.id); if (!dev) { socks.delete(s); continue; } s.device = dev;
        for (const [name, old] of [...s.docs]) {
            let doc; try { doc = await build(dev, name); } catch { s.docs.delete(name); continue; }
            if (doc.version === old.version) continue;
            const ops = diff(old, doc);
            if (JSON.stringify(ops).length < JSON.stringify(doc).length) sendTo(s, { t: 'patch', surface: name, from: old.version, to: doc.version, ops });
            else sendTo(s, { t: 'surface', surface: name, version: doc.version, doc });
            s.docs.set(name, doc);
        }
        try { const h = (await F.list(dev)).hash; if (h !== s.fnHash) { s.fnHash = h; sendTo(s, { t: 'functions', hash: h }); } } catch { /* next time */ }
        for (const [src, seen] of [...s.logs]) {
            let lines = []; try { lines = String(services.logs(src.slice(4), 300)).split('\n'); } catch { s.logs.delete(src); continue; }
            const lastLine = lines.filter(Boolean).at(-1) || '';
            if (seen === null) { s.logs.set(src, lastLine); continue; }
            if (lastLine === seen) continue;
            const i = lines.lastIndexOf(seen); const fresh = (i >= 0 ? lines.slice(i + 1) : lines.slice(-50)).filter(Boolean).map(l => l.slice(0, 400));
            s.logs.set(src, lastLine); if (fresh.length) sendTo(s, { t: 'event', kind: 'log', source: src, lines: fresh.slice(-200) });
        }
    }
}
let timer = null;
export function start() { if (timer) return; let busy = false; timer = setInterval(async () => { if (busy || !socks.size) return; busy = true; try { await tick(); } finally { busy = false; } }, 3000); timer.unref?.(); }
