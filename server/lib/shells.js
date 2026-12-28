// Shells: tmux sessions the user opens from the phone. Kind is "claude" (runs Claude Code in the
// folder) or "shell" (plain login shell). Metadata lives in state/shells.json; the tmux server is
// the source of truth for what is actually alive.

import { lockedFlags } from './finance/agent.js';
import fs from 'node:fs';
import path from 'node:path';
import pty from 'node-pty';
import { config } from './config.js';
import { tmux, tmuxBase, listSessions, hasSession, newSession, killSession, capture, validName } from './tmux.js';
import { resolveInRoot } from './files.js';
import { envFor } from './vault.js';
import * as agents from './agents.js';
import crypto from 'node:crypto';
import * as agentUser from './agentuser.js';
import * as research from './research.js';
import * as labLib from './lab.js';
import * as clineLib from './cline.js';
import * as casesLib from './cases.js';
import * as jobsLib from './jobs.js';
import * as financeLib from './finance/index.js';
import * as secProfile from './profile.js';
import { trustFolder } from './trust.js';
import { tmux as tmuxCmd } from './tmux.js';
import { log } from './log.js';
import { record } from './audit.js';
import { ensureIgnored } from './gitignore.js';

const metaFile = path.join(config.state, 'shells.json');
let meta = {};
try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { /* first run */ }

function persist() {
    fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2), { mode: 0o600 });
}

const RESERVED_PREFIXES = ['tunnel-', 'svc-', 'zoned-'];

export async function list() {
    const live = await listSessions();
    const shells = [];
    for (const s of live) {
        if (RESERVED_PREFIXES.some(p => s.name.startsWith(p))) continue;
        const m = meta[s.name] || {};
        let preview = [];
        try { preview = await capture(s.name, 3); } catch { /* racing a kill */ }
        shells.push({
            name: s.name,
            kind: m.kind === 'claude' ? 'agent' : (m.kind || 'shell'),
            agent: m.agent || (m.kind === 'claude' ? 'claude' : null),
            yolo: !!m.yolo, resume: !!m.resume, profile: m.profile || null, scratch: !!m.scratch, runAs: m.runAs || 'root', session: m.session || null, security: m.security || null,
            cwd: m.cwd || config.root,
            created: m.created || s.created,
            attached: s.attached,
            preview,
        });
    }
    // Forget metadata for sessions that no longer exist.
    const liveNames = new Set(live.map(s => s.name));
    let dirty = false;
    for (const name of Object.keys(meta)) {
        if (!liveNames.has(name)) { if (meta[name].oneshot) finishOneshot(name, meta[name]); delete meta[name]; dirty = true; }
    }
    if (dirty) persist();
    shells.sort((a, b) => b.created - a.created);
    return shells;
}

export const scratchRoot = path.join(config.home, 'scratch');

// Unattended agent runs (schedules, hand-offs, self-check) do not ask about memory; server.js reports them instead.
let lowMemoryNote = null;
export function onLowMemoryStart(fn) { lowMemoryNote = fn; }
export async function create({ name, kind = 'shell', cwd = '', agent, yolo = false, resume = false, profile = 'default', login = false, scratch = false, runAs = null, session = null, firstPrompt = null, oneshot = false, model = '', ackClaude = false }) {
    if (oneshot && lowMemoryNote) { try { lowMemoryNote(name, session); } catch { /* best effort */ } }
    if (oneshot) {
        if (kind !== 'agent' || !['claude', 'codex', 'cline', 'antigravity'].includes(agent)) throw httpError(400, 'One-shot runs need Claude Code, Codex, Cline or Antigravity.');
        if (!firstPrompt || !String(firstPrompt).trim()) throw httpError(400, 'One-shot runs need a message.');
        // A one-shot normally gets a throwaway folder. A research one answers a question inside its topic instead.
        // A Conspiracy run works its case (as the agent user only: it is auto-approved; checked below).
        if (session !== 'research' && session !== 'case' && session !== 'jobs' && session !== 'finance' && session !== 'selfcheck') scratch = true;
    }
    // Default: agents and Remote Control run without root once their logins live with the agent user; plain shells as root.
    if (runAs === null) runAs = (kind === 'agent' || kind === 'claude' || kind === 'remote-control') && agentUser.available() && agentUser.loginsMoved() ? 'agent' : 'root';
    if (session === 'finance' && (!oneshot || kind !== 'agent')) throw httpError(400, 'Finance agents only run as one-shots started by Finance (locked to its tools).');
    if (oneshot && (session === 'case' || session === 'jobs' || session === 'finance' || session === 'selfcheck') && runAs !== 'agent') throw httpError(400, 'This one-shot runs as the agent user (it is auto-approved, so never as root).');
    if (firstPrompt !== null && (typeof firstPrompt !== 'string' || firstPrompt.length > 20000)) throw httpError(400, 'firstPrompt: text up to 20 000 characters.');
    if (!['root', 'agent'].includes(runAs)) throw httpError(400, 'runAs: root or agent.');
    if (oneshot && session === 'research' && runAs !== 'agent') throw httpError(412, 'Unattended research runs need the agent user (AI agents page: move logins to the agent user).');
    if (session !== null && !['control', 'project', 'research', 'lab', 'case', 'jobs', 'finance', 'shortcuts', 'selfcheck'].includes(session)) throw httpError(400, 'session: control, project, research, lab, case, jobs, finance, shortcuts or selfcheck.');
    if (session === 'shortcuts' && (!oneshot || runAs !== 'agent' || !String(name || '').startsWith('sc-design'))) throw httpError(400, 'The Shortcut designer is started by PlatOpypus only.');
    if (session === 'selfcheck' && !oneshot) throw httpError(400, 'Self-check sessions are started by PlatOpypus only.');
    // Autonomous testing with Claude: allowed, after the user has read the warning (the app asks; this enforces it).
    if (session === 'lab' && kind === 'agent' && (agent || 'claude') === 'claude' && !ackClaude) { const e = httpError(428, 'Using Claude as a Security Lab agent needs your confirmation first.'); e.needAck = 'claude-lab'; throw e; }
    if (!validName(name)) throw httpError(400, 'Name: letters, numbers, dash or underscore, up to 40 characters.');
    if (RESERVED_PREFIXES.some(p => name.startsWith(p))) throw httpError(400, `Names starting with ${RESERVED_PREFIXES.map(p => `"${p}"`).join(', ')} are reserved.`);
    if (await hasSession(name)) throw httpError(409, 'A shell with that name already exists.');
    if (kind === 'claude') { kind = 'agent'; agent = agent || 'claude'; }   // backwards compatible
    if (!['shell', 'agent', 'remote-control'].includes(kind)) throw httpError(400, 'Unknown shell kind.');

    // Scratch: a throwaway folder that is deleted when the shell ends.
    let dir;
    if (scratch) {
        const base = runAs === 'agent' && agentUser.info() ? path.join(agentUser.info().home, 'scratch') : scratchRoot;
        dir = path.join(base, `${new Date().toISOString().slice(0, 10)}-${name}`);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (runAs === 'agent') { const a = agentUser.info(); fs.chownSync(base, a.uid, a.gid); fs.chownSync(dir, a.uid, a.gid); }
    } else {
        // No folder given → the home folder (not the files root, which may be "/"); the agent user's own home for it.
        dir = !cwd || cwd === '.' ? (runAs === 'agent' && agentUser.info() ? agentUser.info().home : config.home) : resolveInRoot(cwd);
    }
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw httpError(400, 'That folder does not exist.');

    let command, agentEnv = {}, agentInfo = null;
    if (kind === 'agent') {
        const built = agents.command({ agent, yolo: !!yolo, resume: !!resume, profile, login: !!login, model });
        command = built.cmd; agentEnv = built.env;
        agentInfo = { agent, yolo: !!yolo, resume: !!resume, profile: profile || 'default' };
        // Conspiracy and Research sessions: their tools as an MCP server too (typed tools; the shell token is passed through).
        const mcpFlags = !login ? agents.mcpArgs(agent, session) : '';   // case → sleuth tools, research → research tools
        if (mcpFlags) command += ` ${mcpFlags}`;
        // First message: Claude Code and Codex take it as an argument (from the environment, so no quoting issues);
        // Antigravity gets it typed in once it is up.
        if (firstPrompt && firstPrompt.trim() && !login) { agentEnv.PORTHOLE_FIRST_PROMPT = firstPrompt.trim(); if (agent === 'claude' || agent === 'codex' || agent === 'cline') command += agent === 'claude' ? ' -- "$PORTHOLE_FIRST_PROMPT"' : ' "$PORTHOLE_FIRST_PROMPT"'; }   // claude: "--" ends --allowedTools/--mcp-config, which take several values and would swallow the prompt
        if (oneshot) {
            // Run once, non-interactively, then end: Claude print mode / codex exec, auto-approved because it has no root and a
            // throwaway folder. Output is tee'd to /tmp so PlatOpypus can keep it after the shell and folder are gone.
            const bin = agents.catalog[agent].bin;
            const mf = agents.modelArgs(agent, model).map(a => `'${String(a).replace(/'/g, `'\\''`)}'`).join(' ');
            // Finance agents: locked down (no built-in tools, only their job's finance tools, no bypassed permissions).
            const locked = session === 'finance' ? lockedFlags(name) : null;
            if (session === 'finance' && (agent !== 'claude' || !locked)) throw httpError(400, 'Finance agents run as Claude Code one-shots started by Finance.');
            const run1 = agent === 'claude' ? (locked ? `${bin} -p ${mf} ${locked} -- "$PORTHOLE_FIRST_PROMPT"` : `${bin} -p --dangerously-skip-permissions ${mf} ${mcpFlags} -- "$PORTHOLE_FIRST_PROMPT"`) : agent === 'cline' ? `${bin} --auto-approve true ${mf} "$PORTHOLE_FIRST_PROMPT"` : agent === 'antigravity' ? `${bin} -p "$PORTHOLE_FIRST_PROMPT" --dangerously-skip-permissions ${mf}` : `${bin} exec --dangerously-bypass-approvals-and-sandbox ${mf} ${mcpFlags} "$PORTHOLE_FIRST_PROMPT"`;
            const out = `/tmp/porthole-oneshot-${name}.log`;
            command = `${run1} 2>&1 | tee ${out}; echo; echo "[porthole] one-shot finished — this shell closes in 60 s (output is kept under Home → Temp ▾ → Results)"; sleep 60`;
            if (agent === 'claude' && runAs === 'root') agentEnv.IS_SANDBOX = '1';
            agentInfo.oneshot = true;
        }
    }
    if (kind === 'remote-control') {
        command = 'claude remote-control';
        if (profile && profile !== 'default') agentEnv.CLAUDE_CONFIG_DIR = agents.profileDir(profile);
    }

    // Session type and security brief (agents read $PORTHOLE_SECURITY_FILE first; see deploy/AGENT.global.md).
    let sessionEnv = {}, security = null, caseStart = null;
    if (kind === 'agent' && session) {
        if (session === 'lab') {
            const lslug = labLib.engagementOf(dir); if (!lslug) throw httpError(400, 'A Security Lab session starts inside an engagement: open one under Apps, Security Lab.');
            const ldir = path.join(labLib.ROOT, lslug);
            security = 'lab'; sessionEnv = { PORTHOLE_SESSION: 'lab', PORTHOLE_SECURITY_LEVEL: 'lab', PORTHOLE_SECURITY_FILE: path.join(ldir, '.platopypus', 'lab.md'), PORTHOLE_PROJECT_ROOT: ldir };
        } else if (session === 'case') {
            const cslug = casesLib.caseOf(dir); if (!cslug) throw httpError(400, 'A Conspiracy session starts inside a case: open one under Apps, Conspiracy.');
            const cdir = path.join(casesLib.ROOT, cslug);
            security = 'case'; sessionEnv = { PORTHOLE_SESSION: 'case', PORTHOLE_SECURITY_LEVEL: 'case', PORTHOLE_SECURITY_FILE: path.join(cdir, '.platopypus', 'case.md'), PORTHOLE_PROJECT_ROOT: cdir };
            caseStart = { slug: cslug, label: `${agents.catalog[agent]?.title || agent}${model ? ` (${model})` : ''}${oneshot ? ', one run' : ''}` };
        } else if (session === 'jobs') {
            if (!jobsLib.inJobs(dir)) throw httpError(400, 'A Job Hunt session starts in the Job Hunt folder: open it under Apps, Job Hunt.');
            security = 'jobs'; sessionEnv = { PORTHOLE_SESSION: 'jobs', PORTHOLE_SECURITY_LEVEL: 'jobs', PORTHOLE_SECURITY_FILE: path.join(jobsLib.ROOT, '.platopypus', 'jobs.md'), PORTHOLE_PROJECT_ROOT: jobsLib.ROOT };
        } else if (session === 'shortcuts') {
            sessionEnv = { PORTHOLE_SESSION: 'shortcuts' };
        } else if (session === 'finance') {
            if (!financeLib.inFinance(dir)) throw httpError(400, 'A Finance session starts in the Finance folder: open it under Apps, Finance.');
            security = 'finance'; sessionEnv = { PORTHOLE_SESSION: 'finance', PORTHOLE_SECURITY_LEVEL: 'finance', PORTHOLE_SECURITY_FILE: path.join(financeLib.ROOT, '.platopypus', 'finance.md'), PORTHOLE_PROJECT_ROOT: financeLib.ROOT };
        } else if (session === 'research') {
            const slug = research.topicOf(dir); if (!slug) throw httpError(400, 'A research session starts inside a topic: open one under Research first.');
            const tdir = path.join(research.ROOT, slug);
            security = 'research'; sessionEnv = { PORTHOLE_SESSION: 'research', PORTHOLE_SECURITY_LEVEL: 'research', PORTHOLE_SECURITY_FILE: path.join(tdir, '.platopypus', 'research.md'), PORTHOLE_PROJECT_ROOT: tdir };
        } else if (session === 'selfcheck') {
            // A self-check fix run (server/lib/selfcheck.js): the project, a staged copy of PlatOpypus, or the agent user's home for box fixes.
            security = 'selfcheck'; sessionEnv = { PORTHOLE_SESSION: 'selfcheck', PORTHOLE_SECURITY_LEVEL: 'selfcheck', PORTHOLE_PROJECT_ROOT: dir };
        } else if (session === 'control') { security = 'control'; sessionEnv = { PORTHOLE_SESSION: 'control', PORTHOLE_SECURITY_LEVEL: 'control', PORTHOLE_SECURITY_FILE: secProfile.controlDoc() }; }
        else {
            const g = secProfile.get(dir);
            if (g.root && g.profile) ensureIgnored(g.root);
            if (g.root && !g.profile) { const e = httpError(428, `Choose a security level for ${g.name} first.`); e.needProfile = true; throw e; }
            security = g.profile?.key || (scratch ? 'throwaway' : null);
            sessionEnv = { PORTHOLE_SESSION: 'project', ...(g.profile ? { PORTHOLE_SECURITY_LEVEL: g.profile.key, PORTHOLE_SECURITY_FILE: g.securityFile, PORTHOLE_PROJECT_ROOT: g.root } : scratch ? { PORTHOLE_SECURITY_LEVEL: 'throwaway', PORTHOLE_SECURITY_FILE: secProfile.docPath('throwaway') } : {}) };
        }
    }

    // Antigravity reads MCP servers from ~/.gemini/config/mcp_config.json (no per-run flag): add this session's app server
    // there (each server checks the calling shell, so an entry left in place does nothing outside its app's folder).
    if (kind === 'agent' && agent === 'antigravity' && !login && agents.MCP_FOR[session]) {
        const m = agents.MCP_FOR[session]; const au = runAs === 'agent' ? agentUser.info() : null; const home = au ? au.home : config.home;
        const f = path.join(home, '.gemini', 'config', 'mcp_config.json');
        try {
            let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* new */ }
            cfg.mcpServers ||= {}; cfg.mcpServers[m.name] = { command: m.command, args: m.args || [], disabled: false };
            fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(cfg, null, 2), { mode: 0o600 });
            if (au) for (const x of [path.join(home, '.gemini'), path.join(home, '.gemini', 'config'), f]) { try { fs.chownSync(x, au.uid, au.gid); } catch { /* best effort */ } }
        } catch (e) { log('shell', `antigravity MCP config not written: ${e.message}`); }
    }
    // Codex on your Ollama server (model "oss:<name>"): it talks to the same server Cline is set up with.
    if (kind === 'agent' && agents.ossModel(agent, model)) { const ep = clineLib.settings().endpoint; if (!ep) throw httpError(412, 'Set your Ollama server first (More → AI agents → Cline); Codex uses the same one for local models.'); agentEnv.CODEX_OSS_BASE_URL = `${ep}/v1`; }
    // Cline: write its Ollama provider settings for the user who runs it.
    // Its session brief goes into its own rules folder, because Cline reads rules into its prompt, not env-named files.
    if (kind === 'agent' && agent === 'cline' && !login) {
        const au = runAs === 'agent' ? agentUser.info() : null; const home = au ? au.home : config.home; const owner = au ? { uid: au.uid, gid: au.gid } : null;
        clineLib.prepare(home, owner);
        Object.assign(agentEnv, clineLib.sessionRules(home, name, sessionEnv, owner));
    }
    // Agent user: no root, its own API token, project folder made group-writable.
    let tokenHash = null, shellEnv = {};
    if (runAs === 'agent') {
        await agentUser.prepareFolder(dir);
        const token = crypto.randomBytes(24).toString('base64url');
        tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        shellEnv = { PORTHOLE_TOKEN: token, PORTHOLE_RUN_AS: 'agent' };
        // A profile must live with the agent user (moved logins); root's profiles are unreadable to it.
        if (agentEnv.CLAUDE_CONFIG_DIR && !agentEnv.CLAUDE_CONFIG_DIR.startsWith(agentUser.info().home + path.sep)) throw httpError(409, 'That Claude profile still lives with root. Move logins to the agent user (AI agents page) or run as root.');
        command = agentUser.wrap(command || '');
    }
    // Skip each agent's "trust this folder?" prompt for the folder the user picked here.
    if (runAs === 'root' && agentEnv.CLAUDE_CONFIG_DIR && agentUser.loginsMoved()) throw httpError(409, 'Profiles live with the agent user now; run this agent as the agent user.');
    if (kind === 'agent' || kind === 'remote-control') {
        const a = runAs === 'agent' ? agentUser.info() : null;
        trustFolder(kind === 'remote-control' ? 'claude' : agent, dir, { home: a ? a.home : config.home, configDir: agentEnv.CLAUDE_CONFIG_DIR || null, owner: a ? { uid: a.uid, gid: a.gid } : null });
    }
    // Only general Vault values marked "put into new shells" become environment variables. The rest are fetched when
    // needed (`vault run NAME -- cmd`, `vault get NAME`), and each fetch is logged with the command it was for.
    const secrets = await envFor(dir, { project: 'none', shells: true });
    await newSession(name, dir, command, { TERM: 'xterm-256color', COLORTERM: 'truecolor', PORTHOLE_SHELL_NAME: name, ...secrets, ...agentEnv, ...sessionEnv, ...shellEnv });
    if (caseStart) casesLib.agentStarted(caseStart.slug, name, caseStart.label);   // the case's oversight log
    if (Object.keys(secrets).length) { log('vault', `exported ${Object.keys(secrets).join(', ')} into shell "${name}"`); record('credential', 'shell-export', { actor: `shell "${name}"`, via: `${kind}${runAs === 'agent' ? ' (agent user)' : ''}`, cwd: dir, names: Object.keys(secrets) }); }
    if (agent === 'antigravity' && agentEnv.PORTHOLE_FIRST_PROMPT) {
        const text = agentEnv.PORTHOLE_FIRST_PROMPT;
        setTimeout(() => { tmuxCmd('send-keys', '-t', `${name}:`, '-l', text).then(() => tmuxCmd('send-keys', '-t', `${name}:`, 'Enter')).catch(() => {}); }, 9000);
    }
    meta[name] = { kind, cwd: dir, created: Date.now(), scratch: !!scratch, runAs, ...(oneshot ? { oneshot: true, prompt: String(firstPrompt).slice(0, 2000) } : {}), ...(session ? { session } : {}), ...(security ? { security } : {}), ...(tokenHash ? { tokenHash } : {}), ...(agentInfo || {}) };
    persist();
    log('shell', `created ${kind}${agentInfo ? ` (${agentInfo.agent}${agentInfo.yolo ? ', auto-approve' : ''}${agentInfo.resume ? ', resume' : ''}${agentInfo.profile !== 'default' ? ', profile ' + agentInfo.profile : ''})` : ''} "${name}" in ${dir}`);
    return { name, kind, cwd: dir, created: meta[name].created, runAs, ...(agentInfo || {}) };
}

// ---- one-shot runs: results outlive the shell and its scratch folder ----
const oneshotDir = path.join(config.state, 'oneshot');
function finishOneshot(name, m) {
    try {
        fs.mkdirSync(oneshotDir, { recursive: true, mode: 0o700 });
        const tmp = `/tmp/porthole-oneshot-${name}.log`;
        let output = ''; try { output = fs.readFileSync(tmp, 'utf8'); fs.rmSync(tmp, { force: true }); } catch { /* nothing printed */ }
        fs.writeFileSync(path.join(oneshotDir, `${name}.json`), JSON.stringify({ name, agent: m.agent, prompt: m.prompt, started: m.created, finished: Date.now(), output: output.slice(-200_000) }), { mode: 0o600 });
        const agentScratch = agentUser.info() ? path.join(agentUser.info().home, 'scratch') : null;
        const scratch = m.cwd && (m.cwd.startsWith(scratchRoot + path.sep) || (agentScratch && m.cwd.startsWith(agentScratch + path.sep)));
        if (scratch) fs.rmSync(m.cwd, { recursive: true, force: true });
        // keep the 30 most recent results
        const all = fs.readdirSync(oneshotDir).filter(f => f.endsWith('.json')).map(f => ({ f, t: fs.statSync(path.join(oneshotDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
        for (const old of all.slice(30)) fs.rmSync(path.join(oneshotDir, old.f), { force: true });
        log('shell', `one-shot "${name}" finished; output kept${scratch ? ', scratch folder removed' : ''}`);
    } catch (e) { log('shell', `one-shot "${name}" cleanup failed: ${e.message}`); }
}
export async function reapOneshots() { if (Object.values(meta).some(m => m.oneshot)) await list(); }
export function oneshotResults() {
    try { return fs.readdirSync(oneshotDir).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(oneshotDir, f), 'utf8'))).sort((a, b) => b.finished - a.finished); } catch { return []; }
}

// Which live agent-user shell a token belongs to (null for anything else).
export async function shellForToken(token) {
    if (!token || typeof token !== 'string') return null;
    const h = crypto.createHash('sha256').update(token).digest('hex');
    for (const [name, m] of Object.entries(meta)) {
        if (m.tokenHash && m.tokenHash.length === h.length && crypto.timingSafeEqual(Buffer.from(m.tokenHash), Buffer.from(h))) return (await hasSession(name)) ? { name, ...m } : null;
    }
    return null;
}
export function shellMeta(name) { return meta[name] || null; }
export async function panePid(name) { try { return Number((await tmux('display-message', '-p', '-t', `${name}:`, '#{pane_pid}')).trim()) || null; } catch { return null; } }

export async function kill(name, { deleteScratch = true } = {}) {
    if (!validName(name)) throw httpError(400, 'Bad shell name.');
    if (!(await hasSession(name))) throw httpError(404, 'No such shell.');
    await killSession(name);
    const m = meta[name];
    if (m?.oneshot) { finishOneshot(name, m); delete meta[name]; persist(); return; }   // keep what it printed
    delete meta[name];
    persist();
    log('shell', `killed "${name}"`);
    // Scratch shells take their folder with them (only ever under ~/scratch).
    const agentScratch = agentUser.info() ? path.join(agentUser.info().home, 'scratch') : null;
    if (m?.scratch && deleteScratch && m.cwd && (m.cwd.startsWith(scratchRoot + path.sep) || (agentScratch && m.cwd.startsWith(agentScratch + path.sep)))) {
        fs.rmSync(m.cwd, { recursive: true, force: true });
        log('shell', `deleted scratch folder ${m.cwd}`);
    }
}

// Attach a pty to a tmux session for a WebSocket client. Returns the pty process.
export async function attach(name, cols, rows) {
    if (!validName(name)) throw httpError(400, 'Bad shell name.');
    if (!(await hasSession(name))) throw httpError(404, 'No such shell.');
    const proc = pty.spawn('tmux', [...tmuxBase, 'attach-session', '-t', `=${name}`], {
        name: 'xterm-256color',
        cols: clampInt(cols, 20, 500, 80),
        rows: clampInt(rows, 5, 300, 24),
        cwd: config.root,
        env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: process.env.LANG || 'C.UTF-8' },
    });
    return proc;
}

// Per-shell tmux mouse mode. Off = the browser selects text and apps that want the mouse (vim, htop) still
// get it; on = wheel scrolls tmux history and clicks go to tmux.
export async function mouse(name, on) {
    if (!validName(name)) throw httpError(400, 'Bad shell name.');
    if (!(await hasSession(name))) throw httpError(404, 'No such shell.');
    // Note: set-option/show-options do not accept the "=name" exact-match target (tmux 3.4: "no such session"); "name:" does.
    if (typeof on === 'boolean') await tmux('set-option', '-t', `${name}:`, 'mouse', on ? 'on' : 'off');
    const out = await tmux('show-options', '-t', `${name}:`, '-v', 'mouse');
    return { mouse: out.trim() === 'on' };
}

// Full scrollback of a session as plain text (joined wrapped lines), for the phone's copy view.
export async function scrollback(name, lines = 2000) {
    if (!validName(name)) throw httpError(400, 'Bad shell name.');
    if (!(await hasSession(name))) throw httpError(404, 'No such shell.');
    const n = clampInt(lines, 50, 20000, 2000);
    const out = await tmux('capture-pane', '-p', '-J', '-t', `${name}:`, '-S', `-${n}`);
    return out.replace(/\s+$/, '') + '\n';
}

export function clampInt(v, min, max, fallback) {
    const n = parseInt(v, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

export function httpError(status, message) {
    const e = new Error(message);
    e.status = status;
    return e;
}

export { tmux };
