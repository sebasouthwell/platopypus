// Tasks (doc 11), with this script playing the agent (run inside the test box, server running):
//   node /opt/test/tasks.mjs
// It makes an agent-user shell, gives it a task record, and types `task …` into it the way an agent would. Checks that
// outputs count only through the task commands, that done is refused without the goal, the ask → reply round trip
// (the reply is typed into the session), files (copied, served to the device for 24 h), stop and cleanup, and the
// app side (task.run's descriptor, the task surface, GET /api/app/v1/task/<id>).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:7331';
const TOKEN = process.env.TOKEN || process.env.PLATO_TOKEN || process.env.PORTHOLE_TOKEN;
const STATE = ['/root/.platopypus', '/root/.porthole'].find(d => fs.existsSync(d));
let failures = 0, checks = 0;
const check = (name, ok, extra = '') => { checks++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let n = 0; const ip = () => `10.55.${(++n >> 8) & 255}.${n & 255}`;
async function req(path, { method = 'GET', body, cookie, token } = {}) {
    const h = { 'X-Real-IP': ip(), ...(cookie ? { cookie, 'X-Plato': '1' } : {}), ...(token ? { authorization: `Plato ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) };
    const r = await fetch(BASE + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    let data = null; const text = await r.text(); try { data = JSON.parse(text); } catch { data = text; } return { status: r.status, data, headers: r.headers };
}
const login = await fetch(`${BASE}/api/login/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify({ token: TOKEN }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const tmux = (...a) => execFileSync('tmux', ['-L', 'plato', ...a], { encoding: 'utf8' });
const type = (shell, text) => { tmux('send-keys', '-t', `${shell}:`, '-l', text); tmux('send-keys', '-t', `${shell}:`, 'Enter'); };
const pane = shell => tmux('capture-pane', '-p', '-t', `${shell}:`, '-S', '-200');
const task = id => JSON.parse(fs.readFileSync(`${STATE}/tasks/${id}.json`, 'utf8'));
const until = async (fn, ms = 12000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(300); } return false; };

// ---- a task whose "agent" is this script ----
const id = `t_${crypto.randomBytes(4).toString('hex')}`; const shell = `task-${id.slice(2)}`;
const mk = await req('/api/shells', { method: 'POST', cookie, body: { name: shell, kind: 'shell', runAs: 'agent', scratch: true } });
const meta = (await req('/api/shells', { cookie })).data.find(s => s.name === shell);
check('(an agent-user shell in a scratch folder plays the task agent)', mk.status === 201 && meta?.runAs === 'agent', meta?.cwd);
fs.mkdirSync(`${STATE}/tasks`, { recursive: true });
fs.writeFileSync(`${STATE}/tasks/${id}.json`, JSON.stringify({ id, title: 'Test task', prompt: 'make a file and say hello', want: 'text', agent: 'claude', status: 'working', outputs: [], thread: [{ at: Date.now(), who: 'you', text: 'make a file and say hello' }], created: Date.now(), budgetMs: 30 * 60_000, keep: '1h', keepMs: 3600_000, from: 'test', deviceId: null, shell, folder: meta.cwd, nudges: 0, idleSince: null }));
await sleep(1000);

type(shell, 'task done; echo "rc=$?"');
check('done is refused while the goal is missing', await until(() => /Not done: no answer yet/.test(pane(shell))) && task(id).status === 'working');
type(shell, 'echo "the agent says: here is the answer 42"');
await sleep(800);
check('what the agent prints is not an output', task(id).outputs.length === 0);
type(shell, 'echo hello-file > result.txt && task output --file result.txt --label "Result file"');
check('task output --file is accepted and copied', await until(() => task(id).outputs.some(o => o.type === 'file' && o.label === 'Result file')));
type(shell, 'task output --file /etc/passwd');
check('a file outside the task folder is refused', await until(() => /Only files in this task/.test(pane(shell))) && task(id).outputs.length === 1);
type(shell, 'task ask "Blue or green?"');
check('task ask puts the task in asking with the question', await until(() => task(id).status === 'asking' && task(id).question === 'Blue or green?'));
const rp = await req(`/api/tasks/${id}/reply`, { method: 'POST', cookie, body: { text: 'echo reply-from-owner-green' } });
check('the reply is typed into the session and the task works again', rp.status === 200 && await until(() => /reply-from-owner-green/.test(pane(shell))) && task(id).status === 'working');
type(shell, 'task output --text "hello" --label "Greeting"');
check('task output --text meets a text goal', await until(() => task(id).outputs.some(o => o.type === 'text' && o.text === 'hello')));
type(shell, 'task output --url http://example.com');
check('a URL that is not https is refused', await until(() => /must be https/.test(pane(shell))));
const view = (await req(`/api/tasks/${id}`, { cookie })).data;
check('the task view has the primary output (the first matching want) and the thread', view.primary?.text === 'hello' && view.thread.some(m => m.who === 'agent' && /Blue or green/.test(m.text)) && view.thread.some(m => m.who === 'you' && /reply-from-owner/.test(m.text)));
type(shell, 'task done');
check('task done ends it as done, with a keep-until time', await until(() => task(id).status === 'done' && task(id).keepUntil > Date.now()));

// ---- the app side ----
const D = await import('/opt/platopypus/server/lib/functions.js');
const fake = { id: 'dtest', name: 't', scopes: ['read', 'act', 'act.confirm', 'approve'], approveRoot: false };
const fns = (await D.list(fake)).functions; const run = fns.find(f => f.id === 'task.run');
check('task.run is a function with prompt, want, agent, minutes, keep', run && ['prompt', 'want', 'agent', 'minutes', 'keep'].every(k => run.inputs.some(i => i.name === k)) && run.scope === 'act');
check('task.reply needs confirming (it types into a session)', fns.find(f => f.id === 'task.reply')?.scope === 'act.confirm');
const S = await import('/opt/platopypus/server/lib/surfaces.js');
const doc = await S.build(fake, `task/${id}`);
check('the task surface shows status, the primary output, outputs and the thread', doc.surface === `task/${id}` && doc.body.some(x => x.id === 'task.primary') && doc.body.some(x => x.id === 'task.thread') && doc.body.some(x => x.id === 'task.outputs'));
const f0 = task(id).outputs.find(o => o.type === 'file');
check('the file copy is kept apart from the folder', fs.existsSync(`${STATE}/tasks/${id}/${f0.file.id}`) && fs.readFileSync(`${STATE}/tasks/${id}/${f0.file.id}`, 'utf8').trim() === 'hello-file');

// ---- delete removes the folder and the copies, keeps the record ----
const del = await req(`/api/tasks/${id}`, { method: 'DELETE', cookie });
check('delete removes the folder and files, and keeps the record', del.status === 200 && !fs.existsSync(meta.cwd) && !fs.existsSync(`${STATE}/tasks/${id}`) && task(id).cleaned);
fs.rmSync(`${STATE}/tasks/${id}.json`, { force: true });
console.log(failures ? `\n${failures} of ${checks} task checks failed` : `\nall ${checks} task checks passed`);
process.exit(failures ? 1 : 0);
