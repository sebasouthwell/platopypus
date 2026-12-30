// Finance 2.49: budgets on the person's own hashtags. A limit per pay period on one tag or several together (a line
// with two counts once), a dated budget that counts their tagged lines without tagging anything itself, and the chat
// offering either as a card they confirm (only with tags they use).
// Own process, throwaway root.   node /opt/test/finance-tagbudget.mjs   (inside the test box; FIN_LIB to run elsewhere)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-tagb-'));
fs.mkdirSync(path.join(tmp, 'root')); fs.mkdirSync(path.join(tmp, 'state'), { mode: 0o700 });
process.env.PORTHOLE_ROOT = path.join(tmp, 'root'); process.env.PORTHOLE_STATE = path.join(tmp, 'state'); process.env.PORTHOLE_FX_API = 'http://127.0.0.1:9';
const L = process.env.FIN_LIB || '/opt/platopypus/server/lib';
const F = await import(`${L}/finance/index.js`);
const S = await import(`${L}/finance/store.js`);
const kit = await import(`${L}/kit/tools.js`);
await F.setup(); F.setSettings({ configured: true, payday: { type: 'fixed', day: 1, shift: 'before' }, income: { match: 'acme pay', minAmount: 100000 } });

const ymd = d => d.toISOString().slice(0, 10); const day = n => ymd(new Date(Date.now() - n * 864e5));
const main = F.addAccount({ name: 'Main', kind: 'current' });
const per = F.overview().period; const today = day(0);
F.importFile({ account: main.id, name: 'm.csv', text: `Date,Time,Description,Amount\n${per.start},06:00,ACME PAY,1500.00\n${today},08:10,BEAN THERE,-3.20\n${today},12:30,PRET A MANGER,-6.50\n${today},13:00,GREGGS,-4.00\n${today},18:00,TESCO STORES,-20.00` });
const tx = q => F.transactions({ q }).items[0];
const tag = (q, tags) => { const t = tx(q); for (const g of tags) S.run('INSERT OR IGNORE INTO tx_tags (tx, tag) VALUES (?, ?)', t.id, g); };
tag('bean there', ['coffee']); tag('pret', ['coffee', 'lunch-out']); tag('greggs', ['lunch-out']);

// ---- limits on tags ----
const l = F.addLimit({ scope: 'tag', tags: ['lunch-out', '#Coffee'], amount: 1200, alertAt: 80 });
check('a limit on two tags is kept as one combo', l.target === 'coffee+lunch-out', l.target);
const st = F.limits(today).limits.find(x => x.id === l.id);
check('it counts lines with either tag, a line with both once', st.spent === 1370, JSON.stringify(st));
check('…and is over', st.state === 'over');
const one = F.addLimit({ scope: 'tag', target: '#coffee', amount: 5000 });
check('a single-tag limit still works', F.limits(today).limits.find(x => x.id === one.id).spent === 970);

// ---- a dated budget on their tags ----
const b = F.addPlan({ kind: 'budget', name: 'Lunches this week', amount: 2000, start: today, end: today, tags: ['lunch-out'] });
check('a budget on their tag counts their tagged lines', b.tags?.[0] === 'lunch-out' && b.spent === 1050 && b.linked === 2 && b.left === 950, JSON.stringify(b));
check('…and tags nothing itself', !S.get('SELECT 1 FROM tx_tags WHERE tag = ?', b.tag));
check('the forecast sets aside what is left of it', F.limits(today).forecast.planned === 950, F.limits(today).forecast.planned);
const old = F.addPlan({ kind: 'budget', name: 'Last month', amount: 2000, start: day(40), end: day(35), tags: ['lunch-out'] });
check('lines outside its dates do not count', old.spent === 0);

// ---- the chat offers them ----
const ctx = { cwd: path.join(tmp, 'root', 'Finance'), name: 'fin-chat-abc' };
const tags = await kit.call('finance', 'tags', ctx, {}); const tl = JSON.parse(tags.text || JSON.stringify(tags));
check('the chat can list their tags with what they cost', Array.isArray(tl) && tl.some(x => x.tag === 'coffee' && x.lines === 2 && x.spent90 === 970), JSON.stringify(tl));
const bad = await kit.call('finance', 'chat_reply', ctx, { text: 'x', plan: { kind: 'limit', amount: 3000, tags: ['takeaway'] } }).then(() => 'ran', e => String(e.message));
check('a card with a tag they never used is refused', /Not one of their tags: #takeaway/.test(bad), bad);
await kit.call('finance', 'chat_reply', ctx, { text: 'Here is a limit', plan: { kind: 'limit', name: 'Treats', amount: 3000, tags: ['coffee', 'lunch-out'] } });
const m = F.chatView().messages.filter(x => x.plan).pop();
check('a limit card is offered with their tags', m?.plan.kind === 'limit' && m.plan.tags.join() === 'coffee,lunch-out' && m.plan.alertAt === 80, JSON.stringify(m?.plan));
let dup = null; try { F.confirmCard(m.id); } catch (e) { dup = e.status; }
check('confirming a limit on the same tags as an existing one says so', dup === 409, dup);
F.removeLimit(l.id);
const r = F.confirmCard(m.id);
check('confirming it sets the limit', r.limit?.scope === 'tag' && r.limit.target === 'coffee+lunch-out' && r.limit.amount === 3000 && F.chatView().messages.some(x => x.text === 'Limit saved: Treats.'), JSON.stringify(r.limit));
await kit.call('finance', 'chat_reply', ctx, { text: 'A budget', plan: { kind: 'budget', name: 'Coffee today', amount: 1000, start: today, end: today, tags: ['coffee'] } });
const m2 = F.chatView().messages.filter(x => x.plan).pop();
const p2 = F.confirmCard(m2.id).plan;
check('a dated budget card on their tags becomes a plan counting them', p2.tags?.join() === 'coffee' && p2.spent === 970, JSON.stringify(p2));
await kit.call('finance', 'chat_reply', ctx, { text: 'A category limit', plan: { kind: 'limit', amount: 30000, category: 'groceries' } });
const m3 = F.chatView().messages.filter(x => x.plan).pop();
check('a limit card can be on a category instead', F.confirmCard(m3.id).limit?.target === 'groceries');
const lock = (await import(`${L}/finance/agent.js`));
check('the chat agent has the tags tool', JSON.stringify(lock.JOB_TOOLS?.['fin-chat'] || '').includes('"tags"') || !lock.JOB_TOOLS, '');

// ---- what they owe: cards and pay-later or payment plans, without an account for them ----
const card = F.addAccount({ name: 'Card', kind: 'credit' });
S.run('UPDATE accounts SET balance = -31206 WHERE id = ?', card.id);
const netBefore = F.overview(today).netBeforePlans;
const d = n => ymd(new Date(Date.now() + n * 864e5));
F.savePaylater({ provider: 'klarna', name: 'Trainers', instalments: [{ date: day(14), amount: 2000, paid: true }, { date: today, amount: 2000 }, { date: d(40), amount: 2000 }] }, 'agent');
F.savePaylater({ provider: 'Sofa Shop Finance', name: 'Sofa', instalments: Array.from({ length: 12 }, (_, i) => ({ date: d(-150 + 30 * i), amount: 5000, paid: i < 6 })) }, 'agent');
const ow = F.owed(today);
const tr = ow.items.find(x => x.name === 'Trainers'), so = ow.items.find(x => x.name === 'Sofa');
check('a pay-in-3 from email is owed, with its next payment and how many are paid', tr?.owed === 4000 && tr.paid === 1 && tr.count === 3 && tr.next?.amount === 2000 && tr.from === 'email', JSON.stringify(tr));
check('a payment plan with any provider counts too', so?.owed === 30000 && so.paid === 6, JSON.stringify(so));
check('the card balance is owed', ow.items.some(x => x.kind === 'card' && x.owed === 31206));
check('total owed is cards plus plans', ow.total === 31206 + 4000 + 30000 && ow.notInNet === 34000, JSON.stringify(ow));
check('what is due before payday is counted', ow.dueBeforePayday >= 2000);
const o2 = F.overview(today);
check('the net figure takes off the plans (the card is in it already)', o2.net === netBefore - 34000 && o2.owed.total === ow.total, JSON.stringify([o2.net, netBefore]));
F.addAccount({ name: 'Klarna', kind: 'pay-later' });
const ow2 = F.owed(today);
check('a plan whose provider has its own account is not counted twice', ow2.items.find(x => x.name === 'Trainers').inAccount && ow2.notInNet === 30000);
const sum = JSON.parse((await kit.call('finance', 'summary', ctx, {})).text);
check('the chat sees what they owe', sum.owed?.items?.length === 3, JSON.stringify(sum.owed));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
