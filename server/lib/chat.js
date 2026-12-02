// Agent chat: talk to Claude Code, Codex and the other agents from the phone app (contract v0.7).
//
// The conversation comes from the agent's own session log, parsed on the box and read incrementally by file size:
//   Claude Code  <home>/.claude/projects/<cwd with every non-alphanumeric as "-">/<session>.jsonl (also per profile)
//   Codex        <home>/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl, matched on the cwd in its session_meta line
//   others       the screen, as one "terminal" item
// <home> is the shell's user (the agent user or root). Items:
//   {id, at, kind:"user", text} | {kind:"assistant", text (markdown)} | {kind:"tool", name, summary, status, detail?,
//   added?, removed?} | {kind:"prompt", text, options:[{key,label}]} | {kind:"status", state, text} | {kind:"terminal", text}
// A prompt (permission or choice) is read from the visible screen: the numbered options the agent shows.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import * as agentUser from './agentuser.js';

let shellsMod = null;
export function setup({ shells }) { shellsMod = shells; }
const MAX_ITEMS = 400, FIRST_READ = 768 * 1024, MAX_READ = 2 * 1024 * 1024;
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const homeOf = meta => (meta?.runAs === 'agent' && agentUser.info()?.home) ? agentUser.info().home : config.home;

// ---------- finding the log ----------
function newest(files) { let best = null; for (const f of files) { try { const m = fs.statSync(f).mtimeMs; if (!best || m > best.m) best = { f, m }; } catch { /* gone */ } } return best?.f || null; }
function claudeLog(meta) {
    const enc = String(meta.cwd || '').replace(/[^a-zA-Z0-9]/g, '-'); const home = homeOf(meta);
    const roots = [path.join(home, '.claude', 'projects')];
    try { for (const p of fs.readdirSync(path.join(home, '.agent-profiles', 'claude'))) roots.push(path.join(home, '.agent-profiles', 'claude', p, 'projects')); } catch { /* none */ }
    const files = []; for (const r of roots) { try { for (const f of fs.readdirSync(path.join(r, enc))) if (f.endsWith('.jsonl')) files.push(path.join(r, enc, f)); } catch { /* none */ } }
    return newest(files);
}
function codexLog(meta) {
    const base = path.join(homeOf(meta), '.codex', 'sessions'); const files = [];
    const walk = (d, depth) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory() && depth < 3) walk(p, depth + 1); else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) files.push(p); } };
    walk(base, 0);
    files.sort((a, b) => { try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch { return 0; } });
    for (const f of files.slice(0, 20)) { try { const head = fs.readFileSync(f, 'utf8').slice(0, 4000).split('\n')[0]; const j = JSON.parse(head); const cwd = j.payload?.cwd || j.cwd; if (!meta.cwd || cwd === meta.cwd) return f; } catch { /* not this one */ } }
    return null;
}
export function logFor(meta) { if (!meta) return null; if (meta.agent === 'codex') return { kind: 'codex', file: codexLog(meta) }; if (meta.agent === 'claude' || meta.kind === 'claude') return { kind: 'claude', file: claudeLog(meta) }; return { kind: 'screen', file: null }; }

// ---------- parsing ----------
const idOf = (...p) => crypto.createHash('sha1').update(p.join('|')).digest('hex').slice(0, 12);
function toolSummary(name, input = {}) {
    const f = input.file_path || input.path || input.notebook_path || '';
    if (/^(Read|View)$/.test(name)) return `Read ${path.basename(f)}`;
    if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) return `${name === 'Write' ? 'Write' : 'Edit'} ${path.basename(f)}`;
    if (name === 'Bash') return clip(input.command || '', 120);
    if (/^(Grep|Glob)$/.test(name)) return `${name} ${clip(input.pattern || '', 80)}`;
    if (/^(WebFetch|WebSearch)$/.test(name)) return `${name} ${clip(input.url || input.query || '', 80)}`;
    if (name === 'Task' || name === 'Agent') return clip(input.description || 'Sub-agent', 80);
    return clip(`${name} ${Object.values(input).filter(v => typeof v === 'string').join(' ')}`, 120);
}
const lines = s => (s ? String(s).split('\n').length : 0);
function parseClaude(st, line) {
    let j; try { j = JSON.parse(line); } catch { return; }
    const at = Date.parse(j.timestamp || '') || Date.now(); const msg = j.message; if (!msg || !['user', 'assistant'].includes(j.type)) return;
    const content = typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : Array.isArray(msg.content) ? msg.content : [];
    for (const [i, c] of content.entries()) {
        if (c.type === 'text' && c.text?.trim()) {
            if (j.type === 'user' && /^<(command-|local-command|system-reminder)/.test(c.text.trim())) continue;
            st.add({ id: idOf(j.uuid || at, i), at, kind: j.type === 'user' ? 'user' : 'assistant', text: clip(c.text, 20000) });
        } else if (c.type === 'tool_use') {
            const inp = c.input || {}; const t = { id: idOf(c.id || j.uuid, 'tool'), at, kind: 'tool', name: c.name, summary: toolSummary(c.name, inp), status: 'running', toolId: c.id };
            if (c.name === 'Edit') { t.added = lines(inp.new_string); t.removed = lines(inp.old_string); }
            if (c.name === 'Write') t.added = lines(inp.content);
            if (c.name === 'Bash') t.detail = clip(inp.command, 4000);
            st.add(t);
        } else if (c.type === 'tool_result') {
            const t = st.byTool.get(c.tool_use_id); if (!t) continue;
            t.status = c.is_error ? 'error' : 'ok';
            const out = Array.isArray(c.content) ? c.content.map(x => x.text || '').join('\n') : String(c.content || '');
            if (t.name === 'Read' && !c.is_error) t.summary = `${t.summary} (${lines(out)} lines)`;
            t.result = clip(out, 4000); st.touched.add(t.id);
        }
    }
}
function parseCodex(st, line) {
    let j; try { j = JSON.parse(line); } catch { return; }
    const at = Date.parse(j.timestamp || '') || Date.now(); const p = j.payload || {};
    if (j.type === 'response_item' && p.type === 'message') {
        const text = (p.content || []).map(c => c.text || '').join('\n').trim(); if (!text || /^<(environment_context|user_instructions)/.test(text)) return;
        st.add({ id: idOf(line.length, at, p.role), at, kind: p.role === 'user' ? 'user' : 'assistant', text: clip(text, 20000) });
    } else if (j.type === 'response_item' && p.type === 'function_call') {
        let args = {}; try { args = JSON.parse(p.arguments || '{}'); } catch { /* raw */ }
        const cmd = Array.isArray(args.command) ? args.command.join(' ') : args.command || '';
        st.add({ id: idOf(p.call_id || at, 'tool'), at, kind: 'tool', name: p.name, summary: clip(cmd || p.name, 120), status: 'running', toolId: p.call_id, detail: clip(cmd, 4000) });
    } else if (j.type === 'response_item' && p.type === 'function_call_output') {
        const t = st.byTool.get(p.call_id); if (!t) return; let out = p.output; try { out = JSON.parse(out); } catch { /* text */ }
        const code = out?.metadata?.exit_code; t.status = code && code !== 0 ? 'error' : 'ok'; t.result = clip(typeof out === 'string' ? out : out?.output || '', 4000); st.touched.add(t.id);
    }
}

// ---------- incremental reading, per shell ----------
const states = new Map();   // shell → { file, kind, offset, items, byTool, touched, add }
function stateFor(name, meta) {
    const lg = logFor(meta); let st = states.get(name);
    if (!st || st.file !== lg?.file) {
        st = { file: lg?.file || null, kind: lg?.kind || 'screen', offset: 0, items: [], byTool: new Map(), touched: new Set() };
        st.add = it => { if (st.items.some(x => x.id === it.id)) return; st.items.push(it); if (it.toolId) st.byTool.set(it.toolId, it); if (st.items.length > MAX_ITEMS) { const gone = st.items.splice(0, st.items.length - MAX_ITEMS); for (const g of gone) if (g.toolId) st.byTool.delete(g.toolId); } st.touched.add(it.id); };
        states.set(name, st);
    }
    return st;
}
// Read what was added to the log since last time. Returns the items new or changed in this read.
export function read(name) {
    const meta = shellsMod?.shellMeta(name); if (!meta) return null;
    const st = stateFor(name, meta); st.touched = new Set();
    if (st.file) {
        let size = 0; try { size = fs.statSync(st.file).size; } catch { return { st, changed: [] }; }
        if (size < st.offset) { st.offset = 0; st.items = []; st.byTool.clear(); }
        if (size > st.offset) {
            const from = st.offset === 0 ? Math.max(0, size - FIRST_READ) : Math.max(st.offset, size - MAX_READ);
            const buf = Buffer.alloc(size - from); try { const fd = fs.openSync(st.file, 'r'); try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); } } catch { return { st, changed: [] }; }
            // Bytes, not characters: skip a partial first line when the read started mid-file, keep a partial last line for next time.
            const skip = from > st.offset && from > 0 ? buf.indexOf(0x0a) + 1 : 0; const lastNl = buf.lastIndexOf(0x0a);
            if (lastNl < skip) { st.offset = from + skip; return { st, changed: [] }; }
            const whole = buf.subarray(skip, lastNl).toString('utf8'); st.offset = from + lastNl + 1;
            for (const l of whole.split('\n')) if (l.trim()) (st.kind === 'codex' ? parseCodex : parseClaude)(st, l);
        }
    }
    return { st, changed: st.items.filter(x => st.touched.has(x.id)) };
}

// ---------- prompts on screen ----------
// Claude Code and Codex show a choice as numbered lines ("❯ 1. Yes", "2. Yes, and don't ask again", "3. No (esc)").
export function detectPrompt(screen) {
    const ls = String(screen || '').split('\n').map(l => l.replace(/[│╭╮╰╯─]/g, ' ').trimEnd()).filter(l => l.trim());
    const tail = ls.slice(-18); const opts = [];
    let firstIdx = -1;
    for (let i = 0; i < tail.length; i++) { const m = tail[i].match(/^\s*(?:[❯>›]\s*)?(\d)[.)]\s+(.{1,100})$/); if (m) { if (firstIdx < 0) firstIdx = i; opts.push({ key: m[1], label: m[2].trim() }); } }
    if (opts.length < 2 || opts[0].key !== '1') return null;
    const question = tail.slice(0, firstIdx).reverse().find(l => /\?\s*$/.test(l.trim()) || /Do you want|Allow|proceed|permission/i.test(l)) || tail[Math.max(0, firstIdx - 1)] || '';
    return { text: clip(question.trim(), 300), options: [...opts.slice(0, 9), { key: 'esc', label: 'Cancel (esc)' }] };
}
async function screenOf(name) { try { return String(await shellsMod.tmux('capture-pane', '-p', '-t', `${name}:`, '-S', '-40')); } catch { return ''; } }

// ---------- what the app asks for ----------
export async function get(name, { before = null, limit = 60, working = false } = {}) {
    const meta = shellsMod?.shellMeta(name); if (!meta) { const e = new Error('No such shell.'); e.status = 404; e.code = 'state'; throw e; }
    const r = read(name); const screen = await screenOf(name); const prompt = detectPrompt(screen);
    let items = r.st.items;
    if (r.st.kind === 'screen' || !r.st.file) items = [{ id: idOf(name, 'screen'), at: Date.now(), kind: 'terminal', text: clip(screen.trimEnd(), 6000) }];
    const end = before ? items.findIndex(x => x.id === before) : items.length;
    const page = items.slice(Math.max(0, (end < 0 ? items.length : end) - Math.min(Math.max(Number(limit) || 60, 1), 200)), end < 0 ? items.length : end).map(({ toolId, result, ...x }) => x);
    const state = prompt ? 'waiting' : working ? 'working' : 'idle';
    return { shell: name, agent: meta.agent || meta.kind, runAs: meta.runAs || 'root', source: r.st.kind, state, prompt, items: page, cursor: page.length && end > page.length ? page[0].id : null };
}
export function toolDetail(name, id) { const st = states.get(name); const t = st?.items.find(x => x.id === id && x.kind === 'tool'); return t ? { id, name: t.name, summary: t.summary, status: t.status, detail: t.detail || null, result: t.result || null } : null; }
// For home and the shells list: one line per agent.
export function statusLine(name, { working = false, screen = '' } = {}) {
    const p = screen ? detectPrompt(screen) : null; if (p) return { state: 'waiting', text: `Waiting for you · ${clip(p.text, 60) || 'a choice'}` };
    const st = states.get(name); const lastTool = st ? [...st.items].reverse().find(x => x.kind === 'tool') : null;
    return working ? { state: 'working', text: `Working${lastTool ? ` · ${clip(lastTool.summary, 60)}` : ''}` } : { state: 'idle', text: 'Idle' };
}
// Keys the app may send to answer a prompt.
export const KEYS = { esc: 'Escape', 'ctrl-c': 'C-c', enter: 'Enter', ...Object.fromEntries('123456789'.split('').map(d => [d, d])) };
