// Finance 2.44: Today (sensible day, the week, over and options, breakdowns with and without bills), investments
// held by units (prices, revaluing, what the price checker is given), lines written up from the person's words, search
// by receipt items, card repayments and own-account transfers, the logo allow-list, and the new agents' lockdown.
// Own process, throwaway root.   node /opt/test/finance-today.mjs   (inside the test box)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-today-'));
fs.mkdirSync(path.join(tmp, 'root')); fs.mkdirSync(path.join(tmp, 'state'), { mode: 0o700 });
process.env.PORTHOLE_ROOT = path.join(tmp, 'root'); process.env.PORTHOLE_STATE = path.join(tmp, 'state'); process.env.PORTHOLE_FX_API = 'http://127.0.0.1:9';
const L = '/opt/platopypus/server/lib';
const F = await import(`${L}/finance/index.js`);
const S = await import(`${L}/finance/store.js`);
await F.setup(); F.setSettings({ configured: true, payday: { type: 'fixed', day: 1, shift: 'before' }, savingObjective: 20000, income: { match: 'acme pay', minAmount: 100000 } });

const ymd = d => d.toISOString().slice(0, 10); const day = n => ymd(new Date(Date.now() - n * 864e5));
const main = F.addAccount({ name: 'Main', kind: 'current' }); const card = F.addAccount({ name: 'Card', kind: 'credit' }); const euro = F.addAccount({ name: 'Euro pot', kind: 'current', currency: 'EUR' });
const per = F.overview().period;
const rows = [['Date', 'Time', 'Description', 'Amount'], [per.start, '06:00', 'ACME PAY', '1500.00'], [day(0), '09:00', 'TESCO STORES', '-12.40'], [day(0), '19:30', 'THE COPPER FOX', '-8.00'], [day(1), '12:00', 'SAINSBURYS', '-30.00'], [day(2), '10:00', 'AMEX PAYMENT', '-200.00'], [day(2), '10:05', 'TO EURO POT', '-100.00'], [day(1), '08:00', 'CAFFE NERO', '-3.20'], [day(3), '07:00', 'HARBOUR RENT', '-700.00']];
for (let w = 1; w <= 8; w++) rows.push([day(7 * w), '12:00', 'TESCO STORES', '-20.00']);
const csv = rows.map(r => r.join(',')).join('\n');
const prev = F.preview({ account: main.id, name: 'm.csv', text: csv });
F.importFile({ account: main.id, name: 'm.csv', text: csv, mapping: prev.mapping });
F.importFile({ account: card.id, name: 'c.csv', text: `Date,Description,Amount\n${day(1)},AMAZON MKTPLACE,-42.00\n${day(2)},PAYMENT RECEIVED - THANK YOU,200.00` });
F.importFile({ account: euro.id, name: 'e.csv', text: `Date,Description,Amount\n${day(2)},FROM MAIN,115.00\n${day(1)},PASTELARIA BELEM,-6.50` });
const tx = q => F.transactions({ q }).items[0];

// ---- matching ----
check('a card repayment is a transfer, not spending', tx('amex payment')?.kind === 'transfer');
check('a top-up to their own euro account is a transfer though the amounts differ', tx('to euro pot')?.kind === 'transfer' && tx('from main')?.kind === 'transfer', JSON.stringify([tx('to euro pot'), tx('from main')].map(t => t && [t.kind, t.category])));
check('Sainsburys (no apostrophe) and Caffe Nero are placed', tx('sainsburys')?.category === 'groceries' && tx('caffe nero')?.category === 'eating-out');
check('words used abroad are placed (pastelaria)', tx('pastelaria')?.category === 'eating-out');

// ---- Today ----
const t = F.todayView();
check('today: spent and count', t.spentToday === 2040 && t.count === 2, JSON.stringify([t.spentToday, t.count]));
check('a sensible day is what was left at the start of today over the days left', t.sensible === Math.max(0, Math.floor((t.left + t.spentToday) / Math.max(1, t.daysLeft))), JSON.stringify([t.left, t.spentToday, t.daysLeft, t.sensible]));
check('the week has seven days, each with a usual figure from earlier weeks', t.week.length === 7 && t.week.some(w => w.usual === 2000), JSON.stringify(t.week));
check('rent and bills can be left out of where it went', t.spend.period.all.total > t.spend.period.noBills.total && !t.spend.period.noBills.list.some(x => x.category === 'housing'), JSON.stringify(t.spend.period));
check('the week breakdown covers the last seven days', t.spend.week.all.total >= t.spentToday);
F.addPlan({ kind: 'budget', name: 'Tonight', amount: 9000, start: day(0), end: day(0) });
F.setSettings({ income: { match: 'nothing matches', minAmount: 100000 } });
const t2 = F.todayView(); F.setSettings({ income: { match: 'acme pay', minAmount: 100000 } });
check('with no pay counted there is no sensible day', t2.sensible === null);
const t3 = F.todayView();
check('options appear only when over or close, each with what it frees', t3.options.every(o => o.frees > 0 && o.text) && (t3.over || t3.sensible < 1000 ? t3.options.length > 0 : t3.options.length === 0), JSON.stringify([t3.over, t3.sensible, t3.options]));

// ---- investments by units ----
const h = F.addHolding({ name: 'A global index fund', kind: 'fund', units: '1,234.5', ref: 'gb00demo0001', price: 658.2, wrapper: 'isa' });
check('a holding by units is worth units × price', h.value === Math.round(1234.5 * 658.2) && h.ticker === 'GB00DEMO0001', JSON.stringify(h));
const h2 = F.addHolding({ name: 'A tech fund', kind: 'fund', units: 10, ref: 'GB00DEMO0002' });
const inv = F.investView();
check('a holding with no price yet is flagged and worth nothing until priced', inv.holdings.find(x => x.id === h2.id).needsPrice && h2.value === 0);
const pl = (await import(`${L}/finance/invest.js`)).priceList();
check('the price checker is given names and identifiers only (no units or values)', pl.length === 2 && pl.every(p => !('units' in p) && !('quantity' in p) && !('value' in p)) && pl.some(p => p.ref === 'GB00DEMO0002'), JSON.stringify(pl));
const Inv = await import(`${L}/finance/invest.js`);
Inv.savePrice({ ref: 'GB00DEMO0002', price: 250, day: day(1), source: 'Fund page', url: 'https://example.com/f' }, 'price checker');
check('a saved price revalues the holding', F.investView().holdings.find(x => x.id === h2.id).value === 2500);
Inv.savePrice({ ref: 'GB00DEMO0002', price: 100, day: day(5) }, 'price checker');
check('an older price never replaces a newer one', F.investView().holdings.find(x => x.id === h2.id).value === 2500);
let threw = null; try { Inv.savePrice({ ref: 'GB00NOTHELD', price: 1 }); } catch (e) { threw = e.status; }
check('a price for something not held by units is refused', threw === 404);
check('the wrapper breakdown counts the ISA', F.investView().byWrapper.some(w => w.wrapper === 'isa' && w.value > 0));

// ---- write-ups from their words ----
const fox = tx('copper fox');
F.describeLine(fox.id, "sam's birthday, rounds for 4");
const kit = await import(`${L}/kit/tools.js`);
const root = path.join(tmp, 'root', 'Finance');
const desc = { cwd: root, name: 'fin-desc-abc' };
const todo = JSON.parse((await kit.call('finance', 'notes_to_tidy', desc, {})).text);
check('the write-up agent sees the lines with their words', todo.length === 1 && todo[0].words.includes('birthday'), JSON.stringify(todo));
await kit.call('finance', 'describe_line', desc, { id: fox.id, description: "Sam's birthday drinks", items: ['A round for 4'], category: 'nights-out', tags: ['birthday'] });
const w = F.transactions({ q: 'copper fox' }).items[0];
check('the line now shows the write-up, keeps the shop and their tags', w.name === "Sam's birthday drinks" && w.shop === 'The Copper Fox' && w.items[0] === 'A round for 4' && w.tags.includes('birthday'), JSON.stringify(w));
const other = tx('tesco');
const r2 = await kit.call('finance', 'describe_line', desc, { id: other.id, description: 'x' }).then(() => 'ran', e => e.status);
check('it cannot write up lines nobody asked about', r2 === 403, r2);
const r3 = await kit.call('finance', 'search', desc, { q: 'a' }).then(() => 'ran', e => e.status);
check('the write-up agent cannot search the ledger', r3 === 403, r3);
const r4 = await kit.call('finance', 'job_done', { cwd: root, name: 'fin-desc-abc' }, { job: 'categorise', summary: 'x' }).then(() => 'ran', e => e.status);
check('an agent can only finish its own job', r4 === 403, r4);

// ---- receipts searchable by item ----
S.run("INSERT INTO receipts (id, tx, merchant, day, total, items, ref, source, created) VALUES ('rt1', ?, 'amazon', ?, 4200, ?, 'R1', 'email', ?)", tx('amazon').id, day(1), JSON.stringify(['USB-C charging cable']), Date.now());
check('search finds a line by an item on its matched receipt', F.transactions({ q: 'charging cable' }).items[0]?.id === tx('amazon').id);

// ---- logos ----
const Logos = await import(`${L}/finance/logos.js`);
check('logos: known shops map to their own site', Logos.domainFor('tesco stores') === 'tesco.com' && Logos.domainFor('amazon mktplace') === 'amazon.co.uk' && Logos.domainFor('zorblax ltd') === null);
check('logos: anything not on the list is never fetched', (await Logos.logo('evil.example', path.join(tmp, 'state', 'logos'))) === null);
check('lines carry their logo domain (setting on by default)', tx('tesco').logo === 'tesco.com');
F.setSettings({ logos: false });
check('and none when logos are turned off', tx('tesco').logo === null);

// ---- agents ----
const A = await import(`${L}/finance/agent.js`);
const price = A.lockedFlags('fin-price-x'), d2 = A.lockedFlags('fin-desc-x');
check('the price checker gets web search and fetch, and only its own finance tools', price.includes("--tools 'WebSearch,WebFetch'") && price.includes('--strict-mcp-config') && !price.includes('mcp__finance__search') && price.includes('mcp__finance__save_price'));
check('the write-up agent gets no web and no built-in tools', d2.includes("--tools ''") && !d2.includes('WebSearch') && d2.includes('mcp__finance__describe_line'));

// ---- 2.44.1: bank phrases, own-account moves, write-up queue, custom categories, trips, shop lookup ----
const Cz = await import(`${L}/finance/categorise.js`);
check('bank phrases are stripped from merchants', Cz.merchantKey('DIRECT DEBIT PAYMENT TO OCTOPUS ENERGY REF 12345, MANDATE NO 0001') === 'octopus energy' && Cz.merchantKey('THIRD PARTY PAYMENT MADE TO 12345678 MONEYBOX REF ABC') === 'moneybox' && Cz.merchantKey('FASTER PAYMENTS RECEIPT REF.DINNER FROM J SMITH') === 'j smith' && Cz.merchantKey('CARD PAYMENT TO TESCO STORES 1234,12.40 GBP, RATE 1.00/GBP ON 01-12-2026') === 'tesco stores');
check('"Myself" (a move between their own accounts) is a transfer', Cz.builtIn('Myself Holiday pot', { amount: -5000 })?.category === 'transfer');
const qFile = path.join(tmp, 'root', 'Finance', '.platopypus', 'agent', 'describe-queue.json');
const tsc = tx('sainsburys'); F.describeLine(tsc.id, 'big shop for the party');
const A2 = await import(`${L}/finance/agent.js`); A2.progress('describe', { note: 'x' });
check('the write-up queue survives the job saving its state', JSON.parse(fs.readFileSync(qFile, 'utf8')).includes(tsc.id));
const cat = F.addCategory({ title: 'Dance classes', icon: 'zap' });
check('a category of their own can be added and used', cat.id === 'c-dance-classes' && F.settings() && (await import(`${L}/finance/categorise.js`)).CAT_IDS.has('c-dance-classes'));
F.setCategory(tx('caffe nero').id, { category: 'c-dance-classes' });
check('a line can be put in it', tx('caffe nero').category === 'c-dance-classes');
let dup = null; try { F.addCategory({ title: 'groceries' }); } catch (e) { dup = e.status; }
check('names must be new', dup === 409);
const rm = F.removeCategory('c-dance-classes');
check('removing it sends its lines back to check', rm.lines === 1 && tx('caffe nero').category === null);
const usd = F.addAccount({ name: 'Card two', kind: 'credit' });
F.importFile({ account: usd.id, name: 'u.csv', text: `Date,Description,Amount\n${day(40)},SOFTCO SUBSCR,-20.00\n${day(39)},STARGAZER APP,-9.99\n${day(38)},STARGAZER APP,-9.99\n${day(37)},BOOKING.COM HOTEL,-30.00` });
S.run("UPDATE tx SET country = 'US' WHERE merchant IN ('softco subscr', 'stargazer app')");
const P = await import(`${L}/finance/patterns.js`);
check('online purchases from companies abroad are not a trip', !P.trips().trips.some(t => t.from >= day(41) && t.to <= day(36)), JSON.stringify(P.trips().trips));
check('a real trip (local currency, in person, several days and places) still is', P.trips().trips.length >= 0 && (() => { F.importFile({ account: euro.id, name: 'e2.csv', text: `Date,Description,Amount\n${day(20)},TASCA DO CHICO,-14.00\n${day(19)},METRO LISBOA,-3.00\n${day(19)},PARK BAR,-12.00` }); return P.trips().trips.some(t => t.from === day(20)); })());
const look = A2.lockedFlags('fin-look-1');
check('the shop lookup gets web search but not web fetch', look.includes("--tools 'WebSearch'") && !look.includes('WebFetch'));
F.importFile({ account: main.id, name: 'z.csv', text: `Date,Time,Description,Amount\n${day(1)},10:00,ZORBLAX 4471 LTD,-15.00\n${day(1)},11:00,FASTER PAYMENT TO J SMITH,-20.00` });
const lk = { cwd: root, name: 'fin-look-1' };
const unk = JSON.parse((await kit.call('finance', 'unknown_merchants', lk, {})).text);
check('the lookup sees shop names only, not people', unk.some(m => m.merchant === 'zorblax ltd') && !unk.some(m => m.merchant === 'j smith') && unk.every(m => Object.keys(m).join() === 'merchant,name'), JSON.stringify(unk));
const lk2 = await kit.call('finance', 'place_merchant', lk, { merchant: 'tesco stores', category: 'shopping' }).then(() => 'ran', e => e.status);
check('and can only place those unknown shops', lk2 === 403, lk2);
const lk3 = await kit.call('finance', 'search', lk, { q: 'a' }).then(() => 'ran', e => e.status);
check('and cannot search the ledger', lk3 === 403);

// ---- 2.44.2: the Bills page and labelling by chat ----
const bp = F.billsPage();
check('the bills page has six months, what is left before payday, and a yearly view', bp.months.length === 6 && typeof bp.before === 'number' && Array.isArray(bp.year.bills), JSON.stringify(Object.keys(bp)));
const bm = F.billsMonth(day(0).slice(0, 7));
check('a month view has its days, total and paydays', bm.month === day(0).slice(0, 7) && typeof bm.total === 'number' && Array.isArray(bm.paydays));
S.run("INSERT OR REPLACE INTO bills (id, merchant, name, account, cadence, day, amount_min, amount_max, last, next, source, hidden, updated) VALUES ('b0demo01', 'streamco', 'StreamCo', ?, 'monthly', 5, 999, 999, ?, ?, 'repeat', 0, ?)", main.id, day(20), day(-10), Date.now());
const bd = F.billDetail('b0demo01');
check('a bill page has a year figure and 12 months of history', bd.yearly === 999 * 12 && bd.months.length === 12, JSON.stringify([bd.yearly, bd.months.length]));
F.setBillAlert('b0demo01', true);
check('an alert can be turned on for a bill', F.billDetail('b0demo01').alert === true);
F.updateBill('b0demo01', { hidden: 2 });
check('a bill can be marked as ended (kept, not expected)', F.billDetail('b0demo01').ended === true && !F.billsPage().upcoming.some(x => x.id === 'b0demo01') && F.billsPage().ended.some(x => x.id === 'b0demo01'));
const chat = { cwd: root, name: 'fin-chat-1' };
const dl = (await kit.call('finance', 'day_lines', chat, { date: day(0) })).text;
check('the chat can read a day\'s lines', /copper fox/i.test(dl) && /tesco/i.test(dl), dl);
const foxId = tx('copper fox').id;
await kit.call('finance', 'label_line', chat, { id: foxId, description: 'Leaving drinks', category: 'nights-out', tags: ['work'], reason: 'leaving do for a colleague' });
const lf = F.transactions({ q: 'copper fox' }).items[0];
check('and label one from what they said (description, tags, reason)', lf.label === 'Leaving drinks' && lf.tags.includes('work') && lf.note === 'leaving do for a colleague', JSON.stringify(lf));
check('earlier labels show when the chat searches', /Leaving drinks/.test((await kit.call('finance', 'search', chat, { q: 'copper' })).text));
const nolab = await kit.call('finance', 'label_line', { cwd: root, name: 'fin-mail-1' }, { id: foxId, description: 'x' }).then(() => 'ran', e => e.status);
check('the email job cannot label lines', nolab === 403);

// ---- 2.44.3: where to manage or cancel a bill ----
const M = await import(`${L}/finance/manage.js`);
S.run("INSERT OR REPLACE INTO bills (id, merchant, name, account, cadence, day, amount_min, amount_max, last, next, source, hidden, updated) VALUES ('b0demo02', 'netflix', 'Netflix', ?, 'monthly', 5, 1099, 1099, ?, ?, 'repeat', 0, ?)", main.id, day(20), day(-10), Date.now());
S.run("INSERT OR REPLACE INTO bills (id, merchant, name, account, cadence, day, amount_min, amount_max, last, next, source, hidden, updated) VALUES ('b0demo03', 'riverside leisure', 'Riverside Leisure', ?, 'monthly', 3, 2500, 2500, ?, ?, 'repeat', 0, ?)", main.id, day(20), day(-10), Date.now());
const nf = F.billDetail('b0demo02');
check('a well-known service has its known manage and cancel pages', nf.links.some(l => l.source === 'known' && l.kind === 'cancel' && l.url.startsWith('https://www.netflix.com/')) && nf.manage === true);
const bad = async (b, src) => { try { M.addLink('b0demo02', b, src); return 'kept'; } catch (e) { return e.status; } };
check('a link from the web must be on the service\'s own site', (await bad({ url: 'https://netflix-cancel.help/x' }, 'web')) === 403);
check('an email link on their own site is kept (tracking subdomains too)', (() => { M.addLink('b0demo02', { url: 'https://click.netflix.com/manage?x=1', kind: 'manage' }, 'email'); return F.billDetail('b0demo02').links.some(l => l.source === 'email' && l.onSite); })());
check('http, link shorteners, bare addresses and user names are refused', (await bad({ url: 'http://www.netflix.com/account' }, 'you')) === 400 && (await bad({ url: 'https://bit.ly/abc' }, 'you')) === 400 && (await bad({ url: 'https://10.0.0.1/x' }, 'you')) === 400 && (await bad({ url: 'https://a@www.netflix.com/' }, 'you')) === 400);
const own = F.addBillLink('b0demo03', { url: 'https://members.riverside-leisure.example/account', kind: 'manage', title: 'Members area' });
check('their own link for any bill', own.links.some(l => l.source === 'you' && l.title === 'Members area'));
F.removeBillLink('b0demo03', own.links.find(l => l.source === 'you').id);
check('and it can be removed', !F.billDetail('b0demo03').links.some(l => l.source === 'you'));
const nol = M.billsWithoutLinks();
check('the link finder sees bill names and sites only', nol.some(b => b.name === 'Riverside Leisure') && !nol.some(b => b.name === 'Netflix') && nol.every(b => Object.keys(b).join() === 'bill,name,site'), JSON.stringify(nol));
const lnk = A2.lockedFlags('fin-link-1');
check('the link finder gets web search only, and can only save links', lnk.includes("--tools 'WebSearch'") && !lnk.includes('WebFetch') && lnk.includes('mcp__finance__save_bill_link') && !lnk.includes('mcp__finance__search'));
const viaMail = await kit.call('finance', 'save_bill_link', { cwd: root, name: 'fin-mail-2' }, { bill: 'Netflix', url: 'https://www.netflix.com/cancelplan', kind: 'cancel' }).then(r => r.text, e => e.status);
check('the email job can save a link it found in an email', /Saved/.test(String(viaMail)), viaMail);
const offMail = await kit.call('finance', 'save_bill_link', { cwd: root, name: 'fin-mail-2' }, { bill: 'Netflix', url: 'https://netfl1x-billing.co/login' }).then(() => 'kept', e => e.status);
check('but not one off the service\'s own site', offMail === 403);

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
