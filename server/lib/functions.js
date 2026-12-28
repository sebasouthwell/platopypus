// Functions: everything the phone app can do on the box, as named functions with typed inputs and a scope (contract
// v0.2, B1/B2; docs/APP-API.md). GET /api/app/v1/functions lists them; POST /api/app/v1/fn/<id> calls one;
// GET /api/app/v1/options/<dynamic> fills an enum whose choices change (services, shells, folders, a group's items).
//
// Sources: the box's own (box.*, svc.*, shell.*, tunnel.*, elevate.*, handoff.*), each live project's PORTHOLE.md
// services, actions and groups (live.<project>.<key>.*), and servers started from a .platorun (run.<slug>.*).
// The box validates every call against the descriptor: unknown inputs refused, types, choices and ranges checked, and an
// option must be one the box lists now. The app never sends a command line.
//
// Scopes: read, act, act.confirm (signed with the confirm key), approve (signed with the biometry-bound key; root also
// needs the device to have been allowed to approve root). A deny or decline needs only the confirm key.
// Rule: nothing the app does may end up running as root without approve + root. Shells from the app run as the agent
// user; a call aimed at something that runs as root (a root shell, a root server) escalates to approve + root.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { config } from './config.js';
import * as T from './devices.js';
import * as activity from './activity.js';
import * as services from './services.js';
import * as live from './live.js';
import * as tunnels from './tunnels.js';
import * as elevate from './elevate.js';
import * as handoff from './handoff.js';
import * as portholerun from './portholerun.js';
import * as audit from './audit.js';
import { available as agentUserAvailable } from './agentuser.js';
import { safePattern } from './live.js';
import { agentWarning as memoryWarning } from './oomguard.js';
import * as tasks from './tasks.js';
import * as chat from './chat.js';
import * as alerts from './alerts.js';
import { log } from './log.js';

// Errors carry a code the app acts on (B1): bad_input (+field), scope, approve_root_off, sig, nonce, fn_unknown, busy,
// state, failed.
export function fnError(status, code, message, field = null) { const e = new Error(message); e.status = status; e.code = code; if (field) e.field = field; return e; }
let shellsMod = null, agentsMod = null, versionOf = () => '';
export function setup({ shells, agents, version }) { shellsMod = shells; agentsMod = agents; if (version) versionOf = version; }

const runsAsRoot = svc => !svc || !svc.runAs || svc.runAs === 'root';
// A shell counts as root if it runs as root, or if it is an agent-user shell holding a standing root grant ("Allow for
// 30 minutes"): anything typed into it may run `elevate …` and go straight through. So typing into it, attaching a
// terminal or messaging its agent needs approve + root, like a root shell. One check for every shell function.
export function shellActsAsRoot(shell) {
    const name = String(shell || ''); const meta = shellsMod?.shellMeta(name);
    if ((meta?.runAs || 'root') !== 'agent') return true;
    return (elevate.grantUntil(name) || 0) > Date.now();
}
// Who holds a port: root (or unknown, which counts as root) unless the process's real uid is someone else.
// The kernel records who owns each listening socket (/proc/net/tcp, uid column): no ss, no ptrace needed.
function portUids(port) {
    const hex = Number(port).toString(16).toUpperCase().padStart(4, '0'); const uids = new Set();
    for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
        let text = ''; try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
        for (const line of text.split('\n').slice(1)) { const c = line.trim().split(/\s+/); if (c.length > 7 && c[3] === '0A' && c[1].endsWith(`:${hex}`)) uids.add(Number(c[7])); }
    }
    return [...uids];
}
async function portIsRoot(port) {
    const uids = portUids(port);
    if (!uids.length) return false;   // nothing listening: the tunnel shows nothing yet
    return uids.includes(0);
}
async function svcBySlug(slug) { try { return (await services.list()).find(s => s.slug === slug) || null; } catch { return null; } }
const slugPart = s => String(s).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
const I = (name, label, type = 'string', extra = {}) => ({ name, label, type, required: extra.required !== false, ...extra });
const ago = ms => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : `${Math.round(m / 60)} h`; };

// ---------- terminal tickets: one use, 30 s, for one device and one shell ----------
const tickets = new Map();
function issueTicket(deviceId, shell) { const now = Date.now(); for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k); const ticket = crypto.randomBytes(32).toString('base64url'); const exp = now + 30_000; tickets.set(ticket, { deviceId, shell: String(shell), exp }); return { ticket, exp }; }
export function takeTicket(ticket, deviceId, shell) { const t = tickets.get(String(ticket || '')); tickets.delete(String(ticket || '')); return !!t && t.exp >= Date.now() && t.deviceId === deviceId && t.shell === String(shell); }

// ---------- dynamic options ----------
const OPTIONS = {
    'svc.list': async () => (await services.list()).map(s => ({ value: s.slug, label: `${s.name || s.slug}${s.alive ? '' : ' (stopped)'}` })),
    'shell.list': async () => (shellsMod ? await shellsMod.list() : []).filter(s => !s.oneshot).map(s => ({ value: s.name, label: s.title || s.name })),
    'shell.folders': async () => {
        const out = [{ value: '', label: 'Home' }];
        for (const top of ['Projects', 'Research']) { try { for (const e of fs.readdirSync(path.join(config.root, top), { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.')) out.push({ value: `${top}/${e.name}`, label: `${top}/${e.name}` }); } catch { /* none */ } }
        return out.slice(0, 300);
    },
    'tunnel.list': async () => (await tunnels.list()).map(t => ({ value: String(t.port), label: `${t.name || `port ${t.port}`}${t.url ? ` · ${t.url}` : ''}` })),
};
const groupOptions = new Map();   // dynamic id → async () => options (one per PORTHOLE.md group; rebuilt with the registry)
export async function options(id) {
    await all();
    const f = OPTIONS[id] || groupOptions.get(id); if (!f) throw fnError(404, 'fn_unknown', `No options list ${String(id).slice(0, 80)}.`);
    return { options: await f(), ttl: id.startsWith('live.') ? 10 : 30 };
}

// ---------- the box's own (B2) ----------
async function builtins() {
    let agents = []; try { agents = (await agentsMod?.status() || []).filter(a => a.installed && ['claude', 'codex', 'cline', 'antigravity'].includes(a.key)); } catch { /* none */ }
    const liveSlugs = new Set(); try { for (const p of await live.list()) for (const s of p.services) liveSlugs.add(s.slug); } catch { /* none */ }
    return [
        { id: 'box.status', title: 'Box status', icon: 'server.rack', source: 'box', scope: 'read', inputs: [], result: 'toast',
            run: async () => { const st = await activity.status(); const d = activity.decide(st); return { toast: d.message, data: { state: d.stop ? 'idle' : d.why, keepAlive: st.keepAlive, working: st.working, version: versionOf(), uptime: Math.round(process.uptime()) } }; } },
        { id: 'box.keepAlive', title: 'Keep the box on', icon: 'clock.badge.checkmark', source: 'box', scope: 'act', result: 'toast', inputs: [I('hours', 'Hours', 'integer', { min: 1, max: 24, default: 1 })],
            run: async ({ hours = 1 }) => { const k = activity.setKeepAlive({ hours, reason: 'app' }); return { toast: `Kept on until ${new Date(k.until).toUTCString().slice(17, 22)} UTC`, data: { keepAlive: k } }; } },
        { id: 'box.keepAliveClear', title: 'Stop keeping the box on', icon: 'clock.badge.xmark', source: 'box', scope: 'act', result: 'toast', inputs: [], run: async () => { activity.clearKeepAlive(); return { toast: 'No longer kept on' }; } },
        { id: 'box.powerOff', title: 'Power off the box', icon: 'power', source: 'box', scope: 'act.confirm', destructive: true, confirm: 'Power the box off now? Shells and servers stop; start it again from the Start page.', result: 'toast', inputs: [],
            run: async () => {
                if (!fs.existsSync('/run/systemd/system')) throw fnError(409, 'state', 'This box cannot power itself off (no systemd here).');
                await alerts.notifyNow('autostop', 'The box is powering off now: you asked from the app. Start it again from the Start page.').catch(() => {});
                setTimeout(() => { try { spawn('systemctl', ['poweroff'], { detached: true, stdio: 'ignore' }).unref(); } catch { /* the box going away reports it */ } }, 2500);
                return { toast: 'Powering off in a few seconds' };
            } },
        ...['start', 'stop', 'restart'].map(verb => ({
            id: `svc.${verb}`, title: `${verb[0].toUpperCase()}${verb.slice(1)} a service`, icon: { start: 'play.fill', stop: 'stop.fill', restart: 'arrow.clockwise' }[verb], source: 'box',
            scope: verb === 'stop' ? 'act.confirm' : 'act', confirmFor: name => (verb === 'stop' || liveSlugs.has(name)), longRunning: verb !== 'stop', result: 'toast',
            // Starting or restarting a server that runs as root runs its command as root: approve + root.
            ...(verb !== 'stop' ? { rootFor: async ({ name }) => runsAsRoot(await svcBySlug(name)) } : {}),
            inputs: [I('name', 'Service', 'enum', { dynamic: 'svc.list' })],
            run: async ({ name }) => { await services[verb](name); return { toast: `${name}: ${verb === 'stop' ? 'stopped' : verb === 'start' ? 'started' : 'restarted'}` }; },
        })),
        { id: 'svc.logs', title: 'Service logs', icon: 'doc.plaintext', source: 'box', scope: 'read', result: 'surface', inputs: [I('name', 'Service', 'enum', { dynamic: 'svc.list' })], run: async ({ name }) => ({ surface: `logs/${name}` }) },
        { id: 'shell.new', title: 'New shell', icon: 'terminal', source: 'box', scope: 'act.confirm', result: 'open',
            inputs: [I('agent', 'Agent', 'enum', { required: false, options: [{ value: 'shell', label: 'Plain shell' }, ...agents.map(a => ({ value: a.key, label: a.title }))], default: agents[0]?.key || 'shell' }), I('folder', 'Folder', 'enum', { required: false, dynamic: 'shell.folders', default: '' }), I('scratch', 'Throwaway folder', 'boolean', { required: false, default: false }), I('force', 'Start even if memory is low', 'boolean', { required: false, default: false }), I('firstPrompt', 'First message (agents)', 'text', { required: false, maxLength: 20000 })],
            run: async ({ agent = 'shell', folder = '', scratch = false, force = false, firstPrompt = '' }) => {
                if (agent !== 'shell' && !force) { const w = memoryWarning(); if (w) throw fnError(409, 'low_memory', w.message, 'force'); }
                if (!shellsMod) throw fnError(503, 'busy', 'Shells are not ready yet.');
                // Never a root shell from the app: always the agent user, plain shells included.
                if (!agentUserAvailable()) throw fnError(409, 'state', 'This box has no agent user, so the app cannot start shells (they would run as root). Set it up on the AI agents page.');
                const name = `app-${Date.now().toString(36)}`;
                await shellsMod.create({ name, kind: agent === 'shell' ? 'shell' : 'agent', cwd: scratch ? '' : folder, scratch: scratch === true, runAs: 'agent', ...(agent !== 'shell' ? { agent, ...(firstPrompt ? { firstPrompt: String(firstPrompt) } : {}) } : {}) });
                if (shellsMod.shellMeta(name)?.runAs !== 'agent') { try { await shellsMod.kill(name); } catch { /* gone */ } throw fnError(500, 'failed', 'The shell did not start as the agent user, so it was closed.'); }
                return { toast: `Shell ${name} started`, open: `shell/${name}` };
            } },
        { id: 'shell.send', title: 'Send to a shell', icon: 'text.cursor', source: 'box', scope: 'act.confirm', result: 'toast', rootFor: async ({ shell }) => shellActsAsRoot(shell), inputs: [I('shell', 'Shell', 'enum', { dynamic: 'shell.list' }), I('text', 'Text', 'text', { maxLength: 8000 })],
            run: async ({ shell, text }) => { if (!shellsMod) throw fnError(503, 'busy', 'Shells are not ready yet.'); await shellsMod.tmux('send-keys', '-t', `${shell}:`, '-l', String(text)); await shellsMod.tmux('send-keys', '-t', `${shell}:`, 'Enter'); return { toast: `Sent to ${shell}` }; } },
        // A terminal in the app: the call (signed like shell.send: confirm for an agent-user shell, approve + root for a
        // root one) returns a one-time ticket; /ws/app/v1/shell/<name> opens with it (server.js appTerminal).
        { id: 'shell.attach', title: 'Open a terminal', icon: 'terminal', source: 'box', scope: 'act.confirm', result: 'open', rootFor: async ({ shell }) => shellActsAsRoot(shell),
            inputs: [I('shell', 'Shell', 'enum', { dynamic: 'shell.list' })],
            run: async ({ shell }, device) => { const t = issueTicket(device.id, shell); return { open: `shell/${shell}`, data: { ticket: t.ticket, expires: t.exp, socket: `/ws/app/v1/shell/${encodeURIComponent(shell)}` } }; } },
        // Tasks (doc 11): an agent in a throwaway folder until it has the result.
        { id: 'task.run', title: 'Run a task', icon: 'wand.and.stars', source: 'box', scope: 'act', result: 'open', longRunning: false,
            inputs: [I('prompt', 'What to do', 'text', { maxLength: 8000 }), I('want', 'What you want back', 'enum', { required: false, default: 'any', options: [{ value: 'url', label: 'A link' }, { value: 'text', label: 'Text' }, { value: 'file', label: 'A file' }, { value: 'any', label: 'Anything' }] }),
                I('agent', 'Agent', 'enum', { required: false, options: agents.map(a => ({ value: a.key, label: a.title })), ...(agents[0] ? { default: agents[0].key } : {}) }), I('minutes', 'Time budget (minutes)', 'integer', { required: false, default: 30, min: 5, max: 180 }),
                I('keep', 'Keep the result for', 'enum', { required: false, default: '24h', options: [{ value: '1h', label: '1 hour' }, { value: '24h', label: '24 hours' }, { value: '72h', label: '3 days' }] }), I('force', 'Start even if memory is low', 'boolean', { required: false, default: false })],
            run: async ({ prompt, want = 'any', agent = '', minutes = 30, keep = '24h', force = false }, device) => {
                if (!force) { const w = memoryWarning(); if (w) throw fnError(409, 'low_memory', w.message, 'force'); }
                const t = await tasks.create({ prompt, want, agent, minutes, keep, from: device ? `device ${device.name}` : 'app', deviceId: device?.id || null });
                const job = startJob(device, t.title, tasks.whenFinished(t.id).then(x => ({ toast: `${x.title}: ${x.status}`, data: tasks.result(x) })));
                return { job, open: `task/${t.id}`, toast: 'Task started', data: { id: t.id } };
            } },
        { id: 'task.reply', title: 'Reply to a task', icon: 'arrowshape.turn.up.left', source: 'box', scope: 'act.confirm', result: 'toast', inputs: [I('id', 'Task', 'string', { maxLength: 20 }), I('text', 'Reply', 'text', { maxLength: 4000 })], run: async ({ id, text }) => { await tasks.reply(id, text, 'app'); return { toast: 'Sent' }; } },
        { id: 'task.extend', title: 'Give a task more time', icon: 'clock.arrow.circlepath', source: 'box', scope: 'act', result: 'toast', inputs: [I('id', 'Task', 'string', { maxLength: 20 }), I('minutes', 'Minutes', 'integer', { required: false, default: 15, min: 5, max: 120 })], run: async ({ id, minutes = 15 }) => { const t = await tasks.extend(id, minutes); return { toast: t.status === 'working' || t.status === 'asking' ? `${minutes} more minutes` : 'Kept 24 hours longer' }; } },
        { id: 'task.stop', title: 'Stop a task', icon: 'stop.circle', source: 'box', scope: 'act', result: 'toast', inputs: [I('id', 'Task', 'string', { maxLength: 20 })], run: async ({ id }) => { await tasks.stop(id); return { toast: 'Stopped' }; } },
        { id: 'task.delete', title: 'Delete a task and its files', icon: 'trash', source: 'box', scope: 'act.confirm', destructive: true, confirm: 'Delete this task, its folder, servers and links?', result: 'toast', inputs: [I('id', 'Task', 'string', { maxLength: 20 })], run: async ({ id }) => { await tasks.remove(id); return { toast: 'Deleted' }; } },
        // Agent chat: type a message, or answer the agent's prompt; confirm for an agent-user shell, approve + root for a root one.
        { id: 'chat.send', title: 'Message an agent', icon: 'bubble.left', source: 'box', scope: 'act.confirm', result: 'toast', rootFor: async ({ shell }) => shellActsAsRoot(shell),
            inputs: [I('shell', 'Agent', 'enum', { dynamic: 'shell.list' }), I('text', 'Message', 'text', { maxLength: 8000 })],
            run: async ({ shell, text }) => { await shellsMod.tmux('send-keys', '-t', `${shell}:`, '-l', String(text)); await shellsMod.tmux('send-keys', '-t', `${shell}:`, 'Enter'); return { toast: 'Sent' }; } },
        { id: 'chat.key', title: 'Answer an agent\'s prompt', icon: 'checkmark.bubble', source: 'box', scope: 'act.confirm', result: 'toast', rootFor: async ({ shell }) => shellActsAsRoot(shell),
            inputs: [I('shell', 'Agent', 'enum', { dynamic: 'shell.list' }), I('key', 'Answer', 'enum', { options: Object.keys(chat.KEYS).map(k => ({ value: k, label: k })) })],
            run: async ({ shell, key }) => { await shellsMod.tmux('send-keys', '-t', `${shell}:`, chat.KEYS[key]); return { toast: key === 'esc' ? 'Cancelled' : `Answered ${key}` }; } },
        { id: 'tunnel.open', title: 'Open a public tunnel', icon: 'globe', source: 'box', scope: 'act.confirm', confirm: 'Open this port to the internet?', result: 'toast', rootFor: async ({ port }) => portIsRoot(port), inputs: [I('port', 'Port', 'integer', { min: 1, max: 65535 })],
            run: async ({ port }) => { const t = await tunnels.create({ port }); return { toast: t.url ? `Open at ${t.url}` : 'Tunnel opening', data: { url: t.url || null } }; } },
        { id: 'tunnel.close', title: 'Close a tunnel', icon: 'xmark.circle', source: 'box', scope: 'act', result: 'toast', inputs: [I('port', 'Tunnel', 'enum', { dynamic: 'tunnel.list' })], run: async ({ port }) => { await tunnels.close(Number(port)); return { toast: `Tunnel on port ${port} closed` }; } },
        { id: 'elevate.decide', title: 'Root request', icon: 'lock.shield', source: 'box', scope: 'approve', root: true, result: 'toast', lighterFor: v => v.decision === 'deny',
            inputs: [I('id', 'Request', 'string', { maxLength: 40 }), I('decision', 'Decision', 'enum', { options: [{ value: 'allow', label: 'Allow' }, { value: 'deny', label: 'Deny' }] })],
            run: async ({ id, decision }) => { const r = elevate.decide(id, { allow: decision === 'allow' }); return { toast: decision === 'allow' ? 'Allowed: running as root' : 'Denied', data: { id: r.id, status: r.status } }; } },
        { id: 'handoff.approve', title: 'Hand-off', icon: 'arrow.triangle.branch', source: 'box', scope: 'approve', result: 'toast', lighterFor: v => v.decision === 'decline',
            inputs: [I('id', 'Hand-off', 'string', { maxLength: 40 }), I('decision', 'Decision', 'enum', { options: [{ value: 'approve', label: 'Approve and start' }, { value: 'decline', label: 'Decline' }] })],
            run: async ({ id, decision }) => { if (decision === 'decline') { handoff.decline(id, 'declined in the app'); return { toast: 'Declined; the asking project is told' }; } const h = await handoff.approve(id, {}); return { toast: h.status === 'scope' ? 'Engagement made: verify its targets on the box' : 'Approved and started' }; } },
    ];
}

// ---------- live projects (PORTHOLE.md) and .platorun servers ----------
async function projectFns() {
    const out = []; groupOptions.clear();
    let projects = []; try { projects = await live.list(); } catch { /* none */ }
    const used = new Map();
    for (const p of projects) {
        let pid = slugPart(p.project); if (used.has(pid) && used.get(pid) !== p.project) pid = `${pid}-${crypto.createHash('sha256').update(p.project).digest('hex').slice(0, 4)}`; used.set(pid, p.project);
        for (const s of p.services) {
            const base = `live.${pid}.${slugPart(s.key)}`; const source = `project:${p.project}`;
            const root = !!(s.wantsRoot || s.runAs === 'root');
            const sc = (confirm) => (root ? 'approve' : confirm ? 'act.confirm' : 'act');
            out.push({ id: `${base}.start`, title: `Start ${s.title}`, subtitle: p.name, icon: 'play.fill', source, project: p.project, scope: sc(false), root, longRunning: true, result: 'toast', inputs: [], run: async () => { await live.start(p.project, s.key); return { toast: `${s.title} started` }; } });
            out.push({ id: `${base}.stop`, title: `Stop ${s.title}`, subtitle: p.name, icon: 'stop.fill', source, project: p.project, scope: 'act.confirm', confirm: `Stop ${s.title}?`, result: 'toast', inputs: [], run: async () => { await live.stop(p.project, s.key); return { toast: `${s.title} stopped` }; } });
            out.push({ id: `${base}.restart`, title: `Restart ${s.title}`, subtitle: p.name, icon: 'arrow.clockwise', source, project: p.project, scope: sc(true), root, longRunning: true, confirm: `Restart ${s.title}?`, result: 'toast', inputs: [], run: async () => { await live.restart(p.project, s.key); return { toast: `${s.title} restarted` }; } });
            out.push({ id: `${base}.logs`, title: 'Logs', subtitle: `${p.name} · ${s.title}`, icon: 'doc.text', source, project: p.project, scope: 'read', result: 'surface', inputs: [], run: async () => ({ surface: `logs/${s.slug}` }) });
            for (const a of s.actions) {
                const confirm = a.confirm || a.restarts;
                out.push({ id: `${base}.action.${a.i}`, title: a.label, subtitle: `${p.name} · ${s.title}`, icon: 'bolt', source, project: p.project, scope: sc(confirm), root, ...(confirm ? { confirm: `${a.label}?${a.restarts ? ` ${s.title} restarts.` : ''}` } : {}), longRunning: a.restarts, result: 'toast', inputs: a.inputs.map(liveInput), run: async v => actionResult(a.label, await live.action(p.project, s.key, a.i, v)) });
            }
            for (const gr of s.groups) {
                const dyn = `${base}.group.${gr.i}`;
                groupOptions.set(dyn, async () => { const r = await live.groupItems(p.project, s.key, gr.i); if (r.error && !r.items.length) throw fnError(502, 'failed', r.error); return r.items.map(it => ({ value: it.id, label: it.label || it.id })); });
                for (const a of gr.actions || []) {
                    const confirm = a.confirm || a.restart || a.stop_first;
                    out.push({ id: `${base}.group.${gr.i}.${a.i}`, title: `${a.label}`, subtitle: `${p.name} · ${gr.label}`, icon: 'list.bullet', source, project: p.project, scope: sc(confirm), root, ...(confirm ? { confirm: `${a.label}?` } : {}), result: 'toast', allowAll: a.all !== false,
                        inputs: [I('item', gr.item || 'Item', 'enum', { dynamic: dyn }), ...(a.inputs || []).map(liveInput)],
                        run: async ({ item, ...v }) => actionResult(a.label, await live.groupAction(p.project, s.key, gr.i, a.i, item === '__all' ? '*' : item, v)) });
                }
            }
        }
    }
    let svcs = []; try { svcs = await services.list(); } catch { /* none */ }
    for (const s of svcs.filter(x => portholerun.isRunSlug(x.slug))) {
        const base = `run.${slugPart(s.slug.replace(/^run-/, ''))}`; const cmd = Array.isArray(s.cmd) ? s.cmd.join(' ') : String(s.cmd || '');
        const what = `${cmd.slice(0, 200)}${s.runAs || s.account ? ` as ${s.account || s.runAs}` : ''}`; const root = runsAsRoot(s);
        out.push({ id: `${base}.start`, title: `${s.alive ? 'Restart' : 'Start'} ${s.name || s.slug}`, icon: 'play.fill', source: `app:${s.name || s.slug}`, scope: root ? 'approve' : 'act.confirm', root, confirm: `Run ${what}?`, longRunning: true, result: 'toast', inputs: [], run: async () => { await portholerun.startSlug(s.slug, { restart: s.alive }); return { toast: `${s.name || s.slug} ${s.alive ? 'restarted' : 'started'}` }; } });
        out.push({ id: `${base}.stop`, title: `Stop ${s.name || s.slug}`, icon: 'stop.fill', source: `app:${s.name || s.slug}`, scope: 'act.confirm', confirm: `Stop ${what}?`, result: 'toast', inputs: [], run: async () => { await services.stop(s.slug); return { toast: `${s.name || s.slug} stopped` }; } });
    }
    return out;
}
function actionResult(label, r) {
    const last = String(r.output || '').trim().split('\n').filter(Boolean).pop() || '';
    if (r.code !== 0) throw fnError(502, 'failed', last || `${label} failed (exit ${r.code}).`);
    return { toast: `${label}: done`, data: { code: r.code, ms: r.ms, output: String(r.output || '').slice(-4000) } };
}
function liveInput(f) {
    const type = f.type === 'number' || f.type === 'integer' ? 'integer' : f.type === 'boolean' || f.type === 'bool' ? 'boolean' : f.choices ? 'enum' : f.type === 'secret' ? 'secret' : f.type === 'text' ? 'text' : 'string';
    return { name: f.name, label: f.label, type, required: f.required !== false, ...(f.choices ? { options: f.choices.map(c => ({ value: c, label: c })) } : {}), ...(f.min != null ? { min: f.min } : {}), ...(f.max != null ? { max: f.max } : {}), ...(f.default != null ? { default: f.default } : {}), ...(f.pattern ? { pattern: f.pattern } : {}) };
}

// ---------- the registry ----------
let cache = { at: 0, list: [], hash: '' };
export async function all({ fresh = false } = {}) {
    if (!fresh && Date.now() - cache.at < 5000) return cache.list;
    const list = [...await builtins(), ...await projectFns()];
    cache = { at: Date.now(), list, hash: crypto.createHash('sha256').update(T.canonical(list.map(describe))).digest('hex').slice(0, 12) };
    return list;
}
const KEYS = ['id', 'title', 'subtitle', 'icon', 'source', 'scope', 'confirm', 'destructive', 'inputs', 'result', 'longRunning', 'root'];
export function describe(f) {
    const d = {}; for (const k of KEYS) if (f[k] !== undefined && f[k] !== false && f[k] !== null) d[k] = f[k];
    d.inputs = f.inputs.map(i => Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined && v !== null)));
    // The app may skip the challenge only when no input can make this call need a signature.
    if (f.scope === 'read' || (f.scope === 'act' && !f.confirmFor && !f.rootFor && !f.root && !f.lighterFor)) d.challenge = false;
    return d;
}
export const canSee = (device, f) => device.scopes.includes(f.scope) && (!f.root || device.approveRoot);
export async function list(device) { const fns = await all(); return { hash: hashFor(device, fns), functions: fns.filter(f => canSee(device, f)).map(describe) }; }
// Per device, since what a device sees depends on its scopes.
export function hashFor(device, fns = cache.list) { return crypto.createHash('sha256').update(T.canonical(fns.filter(f => canSee(device, f)).map(describe))).digest('hex').slice(0, 12); }
export async function find(id) { let f = (await all()).find(x => x.id === id); if (!f) f = (await all({ fresh: true })).find(x => x.id === id); if (!f) throw fnError(404, 'fn_unknown', `No function ${String(id).slice(0, 120)}.`); return f; }

async function checkInputs(f, inputs) {
    if (inputs === null || typeof inputs !== 'object' || Array.isArray(inputs)) throw fnError(400, 'bad_input', 'inputs is an object.');
    const known = new Set(f.inputs.map(i => i.name)); for (const k of Object.keys(inputs)) if (!known.has(k)) throw fnError(400, 'bad_input', `Unknown input ${k.slice(0, 40)}.`, k);
    const out = {};
    for (const i of f.inputs) {
        let v = inputs[i.name];
        if (v === undefined || v === null || v === '') { if (i.default !== undefined && i.default !== null) v = i.default; else if (i.required && !(i.type === 'enum' && v === '' && i.dynamic === 'shell.folders')) throw fnError(400, 'bad_input', `${i.label} is needed.`, i.name); else continue; }
        const bad = m => fnError(400, 'bad_input', `${i.label}: ${m}`, i.name);
        if (i.type === 'integer') { if (!Number.isSafeInteger(v)) throw bad('a whole number.'); if ((i.min != null && v < i.min) || (i.max != null && v > i.max)) throw bad(`from ${i.min ?? '…'} to ${i.max ?? '…'}.`); }
        else if (i.type === 'boolean') { if (typeof v !== 'boolean') throw bad('true or false.'); }
        else if (i.type === 'enum') {
            if (typeof v !== 'string') throw bad('one of the choices.');
            if (i.options) { if (!i.options.some(o => o.value === v)) throw bad('one of the choices.'); }
            else if (i.dynamic) { if (!(v === '__all' && f.allowAll)) { const { options: opts } = await options(i.dynamic); if (!opts.some(o => o.value === v)) throw fnError(409, 'state', `${String(v).slice(0, 60)} is not there any more.`, i.name); } }
        } else { if (typeof v !== 'string') throw bad('text.'); if (v.length > (i.maxLength || 20000)) throw bad(`at most ${i.maxLength || 20000} characters.`); if (i.pattern) { if (!safePattern(i.pattern)) throw bad('its pattern is not allowed (PORTHOLE.md: fix it).'); if (!new RegExp(`^(?:${i.pattern})$`).test(v)) throw bad('not in the right form.'); } }
        out[i.name] = v;
    }
    return out;
}

// ---------- calling ----------
// Which key signs this call (v0.3; the challenge answers it): none, confirm (act.confirm) or approve. Decided from the
// raw inputs, the same way for the challenge and the call.
async function needKey(f, inputs = {}) {
    let need = f.scope === 'approve' ? (f.lighterFor?.(inputs) ? 'act.confirm' : 'approve') : f.scope;
    if (need === 'act' && f.confirmFor?.(inputs.name)) need = 'act.confirm';
    const root = !!f.root || (f.rootFor ? await f.rootFor(inputs) : false);
    if (root && need !== 'read' && !(f.scope === 'approve' && f.lighterFor?.(inputs))) need = 'approve';
    return { key: need === 'approve' ? 'approve' : need === 'act.confirm' ? 'confirm' : 'none', root };
}
export async function signKey(device, id, inputs) { const f = await find(String(id)); if (!canSee(device, f)) throw fnError(403, 'scope', `This device cannot call ${f.id}.`); return (await needKey(f, inputs && typeof inputs === 'object' ? inputs : {})).key; }
const jobs = new Map();   // job id → { device, fn, title, state, at, text?, result? }
const waiters = new Map(); // job id → [resolve]
function jobUpdate(id, patch) { const j = jobs.get(id); if (!j) return; Object.assign(j, patch); for (const w of waiters.get(id) || []) w(); waiters.delete(id); }
// GET /api/app/v1/job/<id>?wait=25: the job's state now, or as soon as it changes (for Shortcuts, which cannot hold the socket).
function startJob(device, title, promise) {
    const job = { id: `j${crypto.randomBytes(5).toString('hex')}`, title };
    jobs.set(job.id, { device: device?.id || null, fn: 'task.run', title, state: 'running', at: Date.now() });
    jobEvents(device?.id || null, { kind: 'job', job: job.id, state: 'running', text: title });
    promise.then(r => { jobUpdate(job.id, { state: r?.data?.status === 'done' ? 'done' : 'failed', text: r?.toast || 'Done', result: r || null }); jobEvents(device?.id || null, { kind: 'job', job: job.id, state: r?.data?.status === 'done' ? 'done' : 'failed', text: r?.toast || 'Done', result: r || null }); setTimeout(() => jobs.delete(job.id), 3600_000).unref?.(); },
        e => { jobUpdate(job.id, { state: 'failed', text: String(e.message).slice(0, 300) }); jobEvents(device?.id || null, { kind: 'job', job: job.id, state: 'failed', text: String(e.message).slice(0, 300) }); });
    return job;
}
export async function job(device, id, wait = 0) {
    const j = jobs.get(String(id)); if (!j || j.device !== device.id) throw fnError(404, 'state', 'No such job (they are kept for an hour).');
    if (j.state === 'running' && wait > 0) await new Promise(r => { const list = waiters.get(id) || []; list.push(r); waiters.set(id, list); setTimeout(r, Math.min(wait, 25) * 1000).unref?.(); });
    const k = jobs.get(String(id)); return { id, state: k.state, ...(k.text ? { text: k.text } : {}), ...(k.result ? { result: k.result } : {}) };
}
let jobEvents = () => {};
export function onJob(fn) { jobEvents = fn; }
// POST /api/app/v1/fn/<id> {inputs, nonce?, ts?, sig?}
export async function call(device, id, body = {}) {
    const f = await find(String(id));
    if (!canSee(device, f)) throw f.root && device.scopes.includes(f.scope) ? fnError(403, 'approve_root_off', 'This device was not allowed to approve root requests (connect it again and turn that on).') : fnError(403, 'scope', `This device cannot call ${f.id} (${f.scope}).`);
    const inputs = body.inputs ?? {};
    const v = await checkInputs(f, inputs);
    // Signatures: approve needs the approval key, except a deny or decline (the confirm key is enough); act.confirm the confirm key.
    const { key, root } = await needKey(f, inputs);
    if (key === 'approve' && !device.scopes.includes('approve')) throw fnError(403, 'scope', 'This device has no approval key.');
    if (key === 'approve' && root && !device.approveRoot) throw fnError(403, 'approve_root_off', 'That runs as root, and this device was not allowed to approve root requests.');
    if (key !== 'none') T.verifyCall(device, f.id, inputs, body, key);
    const t0 = Date.now(); const note = what => audit.record('activity', what, { actor: `device ${device.name}`, id: device.id, via: 'app', what: `${f.id}${Object.keys(v).length ? ` ${JSON.stringify(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f.inputs.find(i => i.name === k)?.type === 'secret' ? '***' : x])) ).slice(0, 160)}` : ''}`, project: f.project });
    const finish = r => { if (f.scope !== 'read') { note('app-call'); cache.at = 0; } return { ok: true, ...(r || {}) }; };
    if (f.longRunning) {
        const job = { id: `j${crypto.randomBytes(5).toString('hex')}`, title: f.title };
        jobs.set(job.id, { device: device.id, fn: f.id, title: f.title, state: 'running', at: t0 });
        jobEvents(device.id, { kind: 'job', job: job.id, state: 'running', text: f.title });
        f.run(v, device).then(r => { jobUpdate(job.id, { state: 'done', text: r?.toast || 'Done', result: r || null }); finish(r); jobEvents(device.id, { kind: 'job', job: job.id, state: 'done', text: r?.toast || 'Done', result: r || null }); },
            e => { jobUpdate(job.id, { state: 'failed', text: String(e.message).split('\n').pop().slice(0, 300) }); note('app-call-failed'); log('app', `${f.id} failed: ${e.message}`); jobEvents(device.id, { kind: 'job', job: job.id, state: 'failed', text: String(e.message).split('\n').pop().slice(0, 300) }); });
        setTimeout(() => jobs.delete(job.id), 3600_000).unref?.();
        return { ok: true, job, toast: `${f.title}…` };
    }
    try { return finish(await f.run(v, device)); }
    catch (e) { if (f.scope !== 'read') note('app-call-failed'); if (!e.code) { e.code = e.status === 409 ? 'state' : e.status && e.status < 500 ? (e.status === 404 ? 'state' : 'bad_input') : 'failed'; if (!e.status || e.status >= 500) e.status = 502; } throw e; }
}
export { ago };
