// Finance and its agents: chat, sorting the "to check" list, and reading email (receipts, bill notices, pay-later
// agreements) through the agent's own connectors (Gmail, Outlook) when its Claude account has them.
//
// Agents run one-shot as the agent user in /Finance with the finance tools only, enforced (2.44), not just asked for:
// no built-in tools (no shell, no web), no bypassed permissions, and each job gets only its own tools (JOB_TOOLS),
// checked again by the server on every call. The email job reads text anyone can write, so it can only save what it
// found: it cannot search or summarise the ledger.
// They never see the ledger, the keys
// or the log (all the service's own, mode 0600): everything goes through the tools, which only read or make the small
// changes a person could make (place a merchant, tag a line, save a receipt). Nothing an agent does moves money.
//
// Jobs remember where they are (.platopypus/agent/<job>.json, the service's own): a job that stops before saying it
// is done (a usage limit, a crash) is marked paused and picked up later from its cursor, not started again from scratch.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

let ROOT = null, runner = null, alive = () => false;
export function setup({ root, run, isAlive }) { ROOT = root; if (run) runner = run; if (isAlive) alive = isAlive; }
export const isAlive = name => !!name && alive(name);
const A = (...x) => path.join(ROOT, '.platopypus', ...x);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2), { mode: 0o600 }); fs.renameSync(t, f); };
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const BACKOFF = [3600_000, 3 * 3600_000, 6 * 3600_000, 12 * 3600_000];

// ---------- jobs ----------
// Shell name prefix → the finance tools that job may call (the server refuses the rest, whatever the agent asks).
export const JOB_TOOLS = {
    'fin-mail': ['save_receipt', 'save_bill_notice', 'save_paylater', 'save_bill_link', 'connectors', 'job_progress', 'job_done'],
    'fin-sort': ['categories', 'to_check', 'place_merchant', 'tag', 'search', 'job_progress', 'job_done'],
    // The price checker: web search, and only the names and identifiers of funds held by units. It never sees the ledger.
    'fin-price': ['price_list', 'save_price', 'job_progress', 'job_done'],
    // Writing up lines from the person's own words: only those lines, the categories, and saving the write-up.
    'fin-desc': ['notes_to_tidy', 'categories', 'describe_line', 'job_progress', 'job_done'],
    // Looking up shops it does not know: their names only (no amounts, dates or people), web search but no web fetch
    // (a search cannot send anything to a site someone chose), and it can only place those shops.
    'fin-look': ['unknown_merchants', 'categories', 'place_merchant', 'job_progress', 'job_done'],
    // Finding where to manage or cancel bills: their names and sites only, web search only, and it can only save links
    // (kept only on the service's own site when that is known).
    'fin-link': ['bills_without_links', 'save_bill_link', 'job_progress', 'job_done'],
    // Finding shops' own websites for their logos: shop names only, web search only, and it can only save a host name
    // (checked: no social, review or map pages; the box then fetches only from public addresses).
    'fin-logo': ['shops_without_logos', 'save_shop_site', 'job_progress', 'job_done'],
    // Reading receipt photos the person added: the waiting photos and their lines only, no web, and it can only save items.
    'fin-rcpt': ['receipts_to_read', 'receipt_photo', 'categories', 'save_receipt_items', 'job_progress', 'job_done'],
    'fin-chat': ['summary', 'search', 'items', 'categories', 'patterns', 'plans', 'tags', 'bills', 'limits', 'investments', 'what_if', 'tag', 'chat_reply', 'day_lines', 'label_line', 'to_check', 'place_merchant', 'job_progress', 'job_done'],
};
export const jobOfShell = name => Object.keys(JOB_TOOLS).find(p => String(name || '').startsWith(p + '-')) || null;
// Read-only tools of the Claude app's Gmail connector: the only connector tools the email job is allowed.
export const MAIL_READ_TOOLS = ['search_threads', 'get_thread', 'get_message', 'list_labels'].map(t => `mcp__claude_ai_Gmail__${t}`);
export const MAIL_WRITE_TOOLS = ['send_message', 'create_draft', 'update_draft', 'delete_draft', 'reply', 'forward', 'trash_message', 'trash_thread', 'label_message', 'label_thread', 'create_label', 'delete_label', 'update_label', 'update_message_labels', 'mark_message_spam', 'mark_thread_spam', 'download_gmail_attachment'].map(t => `mcp__claude_ai_Gmail__${t}`);
// Flags for a Finance one-shot (Claude Code): replaces --dangerously-skip-permissions. In print mode a tool that is
// not allowed is refused (there is no one to ask). --tools '' removes every built-in tool (Bash, WebFetch, WebSearch,
// file tools). Only the email job and the chat load other MCP servers (for the mail connector), and of those only the
// Gmail read tools are allowed; its write tools are refused outright.
export function lockedFlags(name) {
    const job = jobOfShell(name); if (!job) return null;
    // The chat may read mail too (a receipt, an order, a bill) when the person has a mail connector: read tools only, no web.
    const mail = job === 'fin-mail' || job === 'fin-chat', web = job === 'fin-price' ? ['WebSearch', 'WebFetch'] : job === 'fin-look' || job === 'fin-link' || job === 'fin-logo' ? ['WebSearch'] : [];
    const allow = [...JOB_TOOLS[job].map(t => `mcp__finance__${t}`), ...(mail ? MAIL_READ_TOOLS : []), ...web];
    return `--permission-mode default --tools '${web.join(',')}' --mcp-config '{"mcpServers":{"finance":{"command":"plato-mcp","args":["finance"]}}}'${mail ? '' : ' --strict-mcp-config'} --allowedTools '${allow.join(',')}'${mail ? ` --disallowedTools '${MAIL_WRITE_TOOLS.join(',')}'` : ''}`;
}
export const JOBS = {
    categorise: { title: 'Sort the lines Finance could not place', resumable: true },
    email: { title: 'Read email for receipts, bills and pay-later agreements', resumable: true },
    chat: { title: 'Answer in the chat', resumable: false },
    prices: { title: 'Check fund and share prices', resumable: false },
    describe: { title: 'Write up lines from your notes', resumable: true },
    lookup: { title: 'Look up shops Finance does not know', resumable: false },
    links: { title: 'Find where to manage your bills', resumable: false },
    logos: { title: 'Find shops\' websites for their logos', resumable: false },
    receipts: { title: 'Read receipt photos', resumable: true },
};
export const job = kind => readJson(A('agent', `${kind}.json`), { kind, status: 'idle' });
const saveJob = j => writeJson(A('agent', `${j.kind}.json`), j);
export function jobs() { return Object.keys(JOBS).map(k => ({ ...job(k), title: JOBS[k].title })); }
export async function start(kind, prompt, { by = 'phone', fresh = false } = {}) {
    if (!JOBS[kind]) throw httpError(400, 'Unknown job.');
    if (!runner) throw httpError(503, 'Agents are not available on this box (the agent user is not set up).');
    const j = job(kind);
    if (j.status === 'running' && j.shell && alive(j.shell)) throw httpError(409, 'That is already running.');
    const shell = await runner(prompt, { categorise: 'fin-sort', email: 'fin-mail', prices: 'fin-price', describe: 'fin-desc', lookup: 'fin-look', links: 'fin-link', logos: 'fin-logo', receipts: 'fin-rcpt' }[kind] || 'fin-chat');
    const next = { kind, status: 'running', shell, started: Date.now(), by, cursor: fresh ? null : j.cursor ?? null, attempts: j.status === 'paused' ? (j.attempts || 0) + 1 : 0, summary: null, note: null };
    saveJob(next); return next;
}
export function progress(kind, { cursor, note } = {}) { const j = job(kind); if (cursor !== undefined) j.cursor = String(cursor).slice(0, 200); if (note) j.note = String(note).slice(0, 500); j.at = Date.now(); saveJob(j); return j; }
export function done(kind, { summary } = {}) { const j = job(kind); j.status = 'done'; j.finished = Date.now(); j.summary = String(summary || '').slice(0, 2000); j.attempts = 0; saveJob(j); return j; }
// Called every two minutes: a running job whose shell has gone without saying it was done is paused, with a later try.
export function watch() {
    const out = [];
    for (const kind of Object.keys(JOBS)) {
        const j = job(kind); if (j.status !== 'running' || !j.shell || alive(j.shell)) continue;
        if (Date.now() - (j.started || 0) < 90_000) continue;   // starting up
        if (JOBS[kind].resumable) { j.status = 'paused'; j.reason = 'It stopped before finishing (often a usage limit). It carries on from where it got to.'; j.nextTry = Date.now() + BACKOFF[Math.min(BACKOFF.length - 1, j.attempts || 0)]; }
        else { j.status = 'failed'; j.reason = 'The agent stopped before answering (often a usage limit). Ask again later.'; }
        saveJob(j); out.push(j);
    }
    return out;
}
export const due = () => Object.keys(JOBS).map(job).filter(j => j.status === 'paused' && j.nextTry && Date.now() >= j.nextTry);

// ---------- connectors (what the agent says it has) ----------
export function setConnectors(c = {}) { const v = { mail: !!c.mail, which: String(c.which || '').slice(0, 80), at: Date.now() }; writeJson(A('agent', 'connectors.json'), v); return v; }
export const connectors = () => readJson(A('agent', 'connectors.json'), null);

// ---------- chat ----------
const CHAT = () => A('chat.json');
export function chat() { return readJson(CHAT(), { messages: [] }); }
const saveChat = c => { c.messages = c.messages.slice(-200); writeJson(CHAT(), c); };
export function say(role, text, extra = {}) { const c = chat(); const m = { id: `m${crypto.randomBytes(4).toString('hex')}`, role, text: String(text || '').slice(0, 4000), at: Date.now(), ...extra }; c.messages.push(m); saveChat(c); return m; }
// The lines an answer was about (the agent names them in chat_reply), for the list to show.
export function chatLines(mid) { const m = chat().messages.find(x => x.id === mid); return Array.isArray(m?.lines) ? m.lines : []; }
export function clearChat() { saveChat({ messages: [] }); return { ok: true }; }
export function cardDone(mid, status) { const c = chat(); const m = c.messages.find(x => x.id === mid); if (!m?.plan) throw httpError(404, 'No such plan card.'); m.planStatus = status; saveChat(c); return m; }
// The chat so far, for the next answer's prompt: the last n messages other than the ones being sent (`except`, ids)
// and any still waiting, each cut to 600 characters and the oldest dropped past 5000 in all, so the prompt stays well
// inside what tmux takes.
export function history(n = 12, { except = [] } = {}) {
    const out = chat().messages.filter(m => !m.queued && !except.includes(m.id)).slice(-n).map(m => { const t = String(m.text || ''); return `${m.role === 'me' ? 'Person' : m.role === 'agent' ? 'You' : 'Note'}: ${t.length > 600 ? `${t.slice(0, 600)}…` : t}${m.plan ? ` [plan card: ${m.plan.name}, ${m.planStatus || 'not confirmed yet'}]` : ''}`; });
    while (out.length > 1 && out.join('\n').length > 5000) out.shift();
    return out.join('\n');
}
// Messages sent while an answer was on its way wait here, then go to the next agent together.
export const queued = () => chat().messages.filter(m => m.role === 'me' && m.queued);
export function markQueued(ids, on) { const c = chat(); for (const m of c.messages) if (ids.includes(m.id)) { if (on) m.queued = true; else delete m.queued; } saveChat(c); }

// ---------- check-ins (no agent: the box notices, the person answers in a tap) ----------
const CHK = () => A('checkins.json');
export function checkins() { return readJson(CHK(), { items: [] }); }
const saveChk = c => { c.items = c.items.slice(-100); writeJson(CHK(), c); };
export function addCheckin(q) {
    const c = checkins(); if (c.items.some(x => x.key === q.key)) return null;
    if (c.items.filter(x => !x.answered && !x.skipped).length >= 3) return null;   // never more than three open
    const it = { id: `c${crypto.randomBytes(4).toString('hex')}`, at: Date.now(), ...q }; c.items.push(it); saveChk(c); return it;
}
export function answerCheckin(cid, patch) { const c = checkins(); const it = c.items.find(x => x.id === cid); if (!it) throw httpError(404, 'No such question.'); Object.assign(it, patch, { answeredAt: Date.now() }); saveChk(c); return it; }
