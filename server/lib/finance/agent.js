// Finance and its agents: chat, sorting the "to check" list, and reading email (receipts, bill notices, pay-later
// agreements) through the agent's own connectors (Gmail, Outlook) when its Claude account has them.
//
// Agents run one-shot as the agent user in /Finance with the finance tools only. They never see the ledger, the keys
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
const A = (...x) => path.join(ROOT, '.platopypus', ...x);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2), { mode: 0o600 }); fs.renameSync(t, f); };
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const BACKOFF = [3600_000, 3 * 3600_000, 6 * 3600_000, 12 * 3600_000];

// ---------- jobs ----------
export const JOBS = {
    categorise: { title: 'Sort the lines Finance could not place', resumable: true },
    email: { title: 'Read email for receipts, bills and pay-later agreements', resumable: true },
    chat: { title: 'Answer in the chat', resumable: false },
};
export const job = kind => readJson(A('agent', `${kind}.json`), { kind, status: 'idle' });
const saveJob = j => writeJson(A('agent', `${j.kind}.json`), j);
export function jobs() { return Object.keys(JOBS).map(k => ({ ...job(k), title: JOBS[k].title })); }
export async function start(kind, prompt, { by = 'phone', fresh = false } = {}) {
    if (!JOBS[kind]) throw httpError(400, 'Unknown job.');
    if (!runner) throw httpError(503, 'Agents are not available on this box (the agent user is not set up).');
    const j = job(kind);
    if (j.status === 'running' && j.shell && alive(j.shell)) throw httpError(409, 'That is already running.');
    const shell = await runner(prompt, kind === 'categorise' ? 'fin-sort' : kind === 'email' ? 'fin-mail' : 'fin-chat');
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
export function clearChat() { saveChat({ messages: [] }); return { ok: true }; }
export function cardDone(mid, status) { const c = chat(); const m = c.messages.find(x => x.id === mid); if (!m?.plan) throw httpError(404, 'No such plan card.'); m.planStatus = status; saveChat(c); return m; }
export const history = (n = 12) => chat().messages.slice(-n).map(m => `${m.role === 'me' ? 'Person' : m.role === 'agent' ? 'You' : 'Note'}: ${m.text}${m.plan ? ` [plan card: ${m.plan.name}, ${m.planStatus || 'not confirmed yet'}]` : ''}`).join('\n');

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
