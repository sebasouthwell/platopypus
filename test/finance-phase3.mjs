// Finance phase 3 (2.40): agent tools, chat and plan cards, resumable agent jobs, email results (receipts, bill
// notices, pay-later), check-ins. Own process, throwaway root and state; agents are stand-ins (no model is run):
//   node /opt/test/finance-phase3.mjs   (inside the test box)
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-p3-'));
fs.mkdirSync(path.join(tmp, 'root')); fs.mkdirSync(path.join(tmp, 'state'), { mode: 0o700 });
process.env.PORTHOLE_ROOT = path.join(tmp, 'root'); process.env.PORTHOLE_STATE = path.join(tmp, 'state'); process.env.PORTHOLE_FX_API = 'http://127.0.0.1:9';
process.removeAllListeners('warning');
const ymd = t => new Date(t).toISOString().slice(0, 10); const ago = n => Date.now() - n * 864e5;

const F = await import('/opt/platopypus/server/lib/finance/index.js');
const S = await import('/opt/platopypus/server/lib/finance/store.js');
const kit = await import('/opt/platopypus/server/lib/kit/tools.js');
await F.setup(); F.setSettings({ configured: true, payday: { type: 'last-working' }, income: { match: 'salary demo', minAmount: 100000 } });
const notes = []; F.setNotifier((text, o) => notes.push({ text, key: o.key }));
const shell = { cwd: F.ROOT };
const tool = (name, args = {}) => kit.call('finance', name, shell, args, 'agent');

// ---- agent jobs with a stand-in runner ----
const live = new Set(); const prompts = [];
F.setAgentRunner({ run: async (prompt, base) => { const n = `${base}-${prompts.length}`; prompts.push({ n, prompt }); live.add(n); return n; }, isAlive: n => live.has(n) });
const main = F.addAccount({ name: 'Main', kind: 'current' });
const put = (daysAgo, time, minor, raw, cat = null) => { const id = `t${crypto.randomBytes(4).toString('hex')}`; S.run(`INSERT INTO tx (id, account, source_key, booked, time, amount, currency, amount_home, fx, raw, merchant, category, cat_by, kind, created) VALUES (?, ?, ?, ?, ?, ?, 'GBP', ?, 1, ?, ?, ?, ?, 'spend', ?)`, id, main.id, `t:${id}`, ymd(ago(daysAgo)), time, -minor, -minor, raw, raw.toLowerCase(), cat, cat ? 'person' : null, Date.now()); return id; };
put(3, '12:00', 700, 'ZZ MYSTERY CAFE'); put(4, '12:00', 900, 'QQ ODD PLACE');
check('the brief is written for agents to read', fs.readFileSync(path.join(F.ROOT, '.platopypus', 'finance.md'), 'utf8').includes('Read-only'));
const j1 = await F.startCategorise('phone');
check('a sorting job starts an agent with the job in its prompt', j1.status === 'running' && /Job: categorise/.test(prompts[0].prompt));
let r = await F.startCategorise('phone').catch(e => e);
check('the same job cannot run twice at once', r instanceof Error && r.status === 409);
await tool('job_progress', { job: 'categorise', cursor: 'merchant 25', note: 'placed 10' });
const AgentMod = await import('/opt/platopypus/server/lib/finance/agent.js');
const jf = path.join(F.ROOT, '.platopypus', 'agent', 'categorise.json'); const jj = JSON.parse(fs.readFileSync(jf, 'utf8')); jj.started = Date.now() - 5 * 60_000; fs.writeFileSync(jf, JSON.stringify(jj));
live.clear(); const stopped = AgentMod.watch();
const after = F.agentView().jobs.find(j => j.kind === 'categorise');
check('a job whose agent stops before finishing is paused, with a later try', stopped.length === 1 && after.status === 'paused' && after.nextTry > Date.now() && after.cursor === 'merchant 25', JSON.stringify(after));
const j2 = await F.startCategorise('box');
check('…and when it starts again it keeps its place', j2.cursor === 'merchant 25' && j2.attempts === 1, JSON.stringify(j2));
await tool('place_merchant', { merchant: 'zz mystery cafe', category: 'eating-out' });
await tool('job_done', { job: 'categorise', summary: 'placed 1, left 1' });
check('job_done finishes it', F.agentView().jobs.find(j => j.kind === 'categorise').status === 'done');
check('the agent placed a merchant through its tool', F.transactions({ q: 'mystery' }).items[0].category === 'eating-out');

// ---- chat ----
await F.chatSend('Thinking of going bowling tonight');
check('a chat message starts an agent with the question', /bowling tonight/.test(prompts[prompts.length - 1].prompt) && F.chatView().pending);
const today = ymd(Date.now());
await tool('chat_reply', { text: 'Bowling plus a drink is usually £25–35 for you.', plan: { kind: 'budget', name: 'Bowling tonight', amount: 3500, start: today, end: today } });
let cv = F.chatView(); const reply = cv.messages.find(m => m.role === 'agent');
check('the answer lands in the chat with a plan card, not yet saved', reply?.plan?.name === 'Bowling tonight' && !cv.pending && !F.plans().some(p => p.name === 'Bowling tonight'), JSON.stringify(cv));
const conf = F.confirmCard(reply.id);
check('confirming the card saves the plan', conf.plan.kind === 'budget' && F.plans().some(p => p.name === 'Bowling tonight'));
r = (() => { try { return F.confirmCard(reply.id); } catch (e) { return e; } })();
check('a card cannot be confirmed twice', r instanceof Error && r.status === 409);
await F.chatSend('And a holiday in May?');
live.clear(); const cj = path.join(F.ROOT, '.platopypus', 'agent', 'chat.json'); const c2 = JSON.parse(fs.readFileSync(cj, 'utf8')); c2.started = Date.now() - 5 * 60_000; fs.writeFileSync(cj, JSON.stringify(c2));
AgentMod.watch(); cv = F.chatView();
check('a chat agent that stops says so in the chat', !!cv.failed && !cv.pending, JSON.stringify({ failed: cv.failed }));

// ---- chat: messages sent while it works wait their turn; the prompt stays small ----
await F.chatSend('First question about groceries');
const before = prompts.length;
await F.chatSend('Second thing while it works');
cv = F.chatView();
check('a message sent while an answer is on its way waits, and no second agent starts', prompts.length === before && cv.messages.at(-1).queued === true && cv.pending, JSON.stringify(cv.messages.at(-1)));
await F.chatSend('And a third');
await tool('chat_reply', { text: 'Groceries are about £60 a week.' });
await new Promise(res => setTimeout(res, 900));
const nx = prompts.at(-1).prompt; const earlier = nx.split('Earlier in the chat:')[1] || '';
check('when the answer lands, the waiting messages go to the next agent together', prompts.length === before + 1 && /Second thing while it works/.test(nx) && /And a third/.test(nx) && /one after another/.test(nx) && !F.chatView().messages.some(m => m.queued), String(prompts.length - before));
check('the earlier chat in that prompt has the answer, not the waiting messages again', /Groceries are about/.test(earlier) && !/Second thing/.test(earlier));
for (let i = 0; i < 12; i++) AgentMod.say('agent', 'x'.repeat(3000));
const hist = AgentMod.history(12);
check('the chat history in a prompt is capped (long answers cut, oldest dropped)', hist.length <= 5000 && hist.length > 500, String(hist.length));
const fl = AgentMod.lockedFlags('fin-chat-abc');
check('the chat agent may read mail with read tools only, and no web', fl.includes('mcp__claude_ai_Gmail__search_threads') && /--disallowedTools '[^']*send_message/.test(fl) && !/WebSearch|WebFetch/.test(fl) && !fl.includes('--strict-mcp-config'));
check('other finance agents still load no other connectors', AgentMod.lockedFlags('fin-sort-abc').includes('--strict-mcp-config'));
const Tm = await import('/opt/platopypus/server/lib/tmux.js');
const env = Tm.bothNames({ PORTHOLE_FIRST_PROMPT: 'p', PORTHOLE_TOKEN: 't' });
check('the first prompt goes to tmux once (a second copy made long prompts too long)', !('PLATO_FIRST_PROMPT' in env) && env.PLATO_TOKEN === 't');

// ---- email results ----
const order = put(2, '10:00', 3299, 'AMAZON.CO.UK*AB12CD');
r = await tool('save_receipt', { merchant: 'Amazon', date: ymd(ago(3)), total: 3299, items: ['Board game', 'Gift wrap'], ref: '204-1' });
check('an order email is matched to its card payment', /matched/.test(r.text), r.text);
check('the payment shows what was bought', F.transaction(order).receipt?.items.map(i => i.name).join(',') === 'Board game,Gift wrap');
r = await tool('save_receipt', { merchant: 'Amazon', date: ymd(ago(3)), total: 3299, items: ['Board game'], ref: '204-1' });
check('the same order twice is ignored', /Already/.test(r.text));
const yr = new Date().getUTCFullYear();
const ctDates = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1].map((m, i) => ({ date: `${m >= 4 ? yr : yr + 1}-${String(m).padStart(2, '0')}-01`, amount: i === 0 ? 15800 : 15700 }));
r = await tool('save_bill_notice', { merchant: 'Sheffield City Council', name: 'Council tax', dates: ctDates });
check('a council tax notice saves its ten instalments', /10 payments/.test(r.text), r.text);
const bv = F.billsView(); const notice = bv.bills.find(b => /council/i.test(b.name));
check('…as a bill with exact dates (none in February or March)', notice && !ctDates.some(d => /-0[23]-/.test(d.date)), JSON.stringify(notice));
r = await tool('save_paylater', { provider: 'klarna', name: 'Headphones', instalments: [{ date: ymd(ago(10)), amount: 3000, paid: true }, { date: ymd(ago(-20)), amount: 3000 }, { date: ymd(ago(-50)), amount: 3000 }] });
const pl = F.plans().find(p => p.kind === 'paylater');
check('a pay-later email becomes an agreement with its instalments', pl && pl.instalments.length === 3 && pl.paid === 3000, JSON.stringify(pl));
r = await tool('save_paylater', { provider: 'klarna', name: 'Headphones', instalments: [{ date: ymd(ago(10)), amount: 3000, paid: true }, { date: ymd(ago(-20)), amount: 3000 }, { date: ymd(ago(-50)), amount: 3000 }] });
check('the same agreement twice is ignored', /Already/.test(r.text));
await tool('connectors', { mail: false });
check('no mail connector is remembered (the page asks to connect one in the Claude app)', F.agentView().connectors?.mail === false);
const ej = await F.startEmail('phone');
check('an email job starts from a year back the first time', ej.status === 'running' && new RegExp(ymd(ago(365))).test(prompts[prompts.length - 1].prompt));
await tool('job_progress', { job: 'email', cursor: ymd(ago(200)) }); await tool('job_done', { job: 'email', summary: 'none' });
await F.startEmail('phone');
check('the next email job carries on from where the last one got to', new RegExp(ymd(ago(200))).test(prompts[prompts.length - 1].prompt));
await tool('job_done', { job: 'email', summary: 'ok' });

// ---- check-ins ----
for (const w of [9, 16, 23]) { put(w, '21:00', 1800, 'THE PUB', 'nights-out'); put(w, '22:30', 1200, 'THE BAR', 'nights-out'); }
put(2, '20:30', 3000, 'BIG CLUB', 'nights-out'); put(2, '22:00', 2500, 'COCKTAIL PLACE', 'nights-out'); put(2, '23:00', 2200, 'ANOTHER BAR', 'nights-out'); put(1, '01:30', 1500, 'UBER', 'transport');
const made = F.makeCheckins();
const night = F.checkinsView().find(q => q.kind === 'night');
check('a big night gets one quick question', night && /a big one/.test(night.question) && night.options.includes('Birthday'), JSON.stringify(F.checkinsView()));
check('…and a gentle alert', notes.some(n => /question/.test(n.text)));
const gift = F.checkinsView().find(q => q.kind === 'gift');
check('a recent order gets a "was it a present?" question', gift && /Board game/.test(gift.question), JSON.stringify(gift));
F.makeCheckins(); check('questions are not asked twice', F.checkinsView().filter(q => q.kind === 'night').length === 1);
F.answerCheckin(night.id, { option: 'Birthday', text: "Sam's birthday 6 of us" });
const tagged = F.transactions({ tag: 'birthday' });
check('the answer tags the night\'s lines (the taxi too)', tagged.total === 4 && tagged.items.every(t => t.tags.includes('sams-birthday-6')), JSON.stringify(tagged.items.map(t => [t.raw, t.tags])));
check('…and keeps a record of the night', F.plans({ status: 'done' }).some(p => p.kind === 'record' && /Sam's birthday/.test(p.name) && p.amount === 9200), JSON.stringify(F.plans({ status: 'done' })));
F.answerCheckin(gift.id, { option: 'Yes, a present' });
check('"yes, a present" moves the order to gifts', F.transaction(order).category === 'gifts' && F.transaction(order).tags.includes('gift'));
check('answered questions go away', F.checkinsView().length === 0);

// ---- isolation ----
const mode = f => (fs.statSync(path.join(F.ROOT, f)).mode & 0o777).toString(8);
check('ledger, sources, chat and agent state are the service\'s own (0600)', ['ledger.sqlite', '.platopypus/finance.json', '.platopypus/chat.json', '.platopypus/agent/categorise.json', '.platopypus/checkins.json'].every(f => mode(f) === '600'), ['ledger.sqlite', '.platopypus/chat.json'].map(mode).join(','));
const au = await import('/opt/platopypus/server/lib/agentuser.js');
r = await au.makeReady(F.ROOT).catch(e => e);
check('the Finance folder can never be made agent-ready (group-writable) as a whole', r instanceof Error && (r.status === 403 || r.status === 412), r?.message);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
