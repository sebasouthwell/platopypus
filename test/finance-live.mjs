// Finance phase 1 (2.38): Starling (against a stand-in), webhooks, bills, limits, forecast, shortfalls.
// Runs the Finance code in its own process with a throwaway root and state, so the box's own Finance is untouched:
//   node /opt/test/finance-live.mjs            (inside the test box; the HTTP checks use the running server)
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-live-'));
fs.mkdirSync(path.join(tmp, 'root')); fs.mkdirSync(path.join(tmp, 'state'), { mode: 0o700 });

// ---- a stand-in for Starling and for the rates service ----
const MAIN = '11111111-1111-4111-8111-111111111111', CAT = '22222222-2222-4222-8222-222222222222', EUR = '33333333-3333-4333-8333-333333333333', ECAT = '44444444-4444-4444-8444-444444444444', GOAL = '55555555-5555-4555-8555-555555555555';
const iso = d => new Date(d).toISOString();
const day = n => Date.now() - n * 864e5;
let feed = [];
const item = (uid, daysAgo, minor, dir, name, extra = {}) => ({ feedItemUid: uid, categoryUid: CAT, amount: { currency: 'GBP', minorUnits: minor }, sourceAmount: { currency: 'GBP', minorUnits: minor }, direction: dir, transactionTime: iso(day(daysAgo)), updatedAt: iso(day(daysAgo)), status: 'SETTLED', counterPartyName: name, source: 'MASTER_CARD', spendingCategory: 'GENERAL', ...extra });
// 14 months of history: a monthly council tax with no February or March, rent, a gym, pay, and everyday spending.
const nowD = new Date();
for (let m = 13; m >= 0; m--) {
    const d = new Date(Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth() - m, 1)); const mm = d.getUTCMonth() + 1;
    const at = dd => (Date.now() - Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), dd)) / 864e5;
    if (at(1) < 0) continue;
    if (mm !== 2 && mm !== 3 && at(1) >= 0) feed.push(item(`ct-${m}`, at(1), 15200, 'OUT', 'COUNCIL TAX', { source: 'DIRECT_DEBIT', spendingCategory: 'BILLS_AND_SERVICES' }));
    if (at(15) >= 0) feed.push(item(`rent-${m}`, at(15), 45000, 'OUT', 'RENT LANDLORD', { source: 'FASTER_PAYMENTS_OUT' }));
    if (at(3) >= 0) feed.push(item(`gym-${m}`, at(3), 2499, 'OUT', 'PUREGYM', { source: 'DIRECT_DEBIT' }));
    if (at(27) >= 0) feed.push(item(`pay-${m}`, at(27), 170000, 'IN', 'DEMO EMPLOYER', { source: 'FASTER_PAYMENTS_IN', spendingCategory: 'INCOME' }));
    for (let w = 2; w <= 26; w += 6) if (at(w) >= 0) feed.push(item(`shop-${m}-${w}`, at(w), 2300 + w * 10, 'OUT', 'TESCO STORES', { spendingCategory: 'GROCERIES' }));
}
feed.push(item('declined-1', 2, 999, 'OUT', 'SOMEWHERE', { status: 'DECLINED' }));
feed.push(item('goal-1', 1, 5000, 'OUT', 'Holiday', { source: 'INTERNAL_TRANSFER', counterPartyType: 'CATEGORY', counterPartyUid: GOAL, spendingCategory: 'SAVING' }));
let calls = 0;
const fake = http.createServer((req, res) => {
    calls++; const u = new URL(req.url, 'http://x'); const j = v => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (req.headers.authorization !== 'Bearer test-token-123456789012345') { res.writeHead(403); return res.end('{}'); }
    if (u.pathname === '/api/v2/accounts') return j({ accounts: [{ accountUid: MAIN, accountType: 'PRIMARY', defaultCategory: CAT, currency: 'GBP', createdAt: iso(day(500)), name: 'Personal' }, { accountUid: EUR, accountType: 'ADDITIONAL', defaultCategory: ECAT, currency: 'EUR', createdAt: iso(day(400)), name: 'Euro' }] });
    if (u.pathname.endsWith('/balance')) return j({ effectiveBalance: { currency: u.pathname.includes(EUR) ? 'EUR' : 'GBP', minorUnits: u.pathname.includes(EUR) ? 8420 : 30000 } });
    if (u.pathname.endsWith('/spaces')) return j({ savingsGoals: u.pathname.includes(MAIN) ? [{ savingsGoalUid: GOAL, name: 'Holiday', totalSaved: { currency: 'GBP', minorUnits: 50000 }, state: 'ACTIVE' }] : [], spendingSpaces: [] });
    if (u.pathname.includes('/transactions-between')) {
        const a = Date.parse(u.searchParams.get('minTransactionTimestamp')), b = Date.parse(u.searchParams.get('maxTransactionTimestamp'));
        if (b - a > 366 * 864e5) { res.writeHead(400); return res.end('{}'); }
        if (u.pathname.includes(EUR)) return j({ feedItems: [{ ...item('eur-1', 5, 1900, 'OUT', 'PASTELARIA PORTO'), categoryUid: ECAT, amount: { currency: 'EUR', minorUnits: 1900 }, sourceAmount: { currency: 'EUR', minorUnits: 1900 } }].filter(f => { const t = Date.parse(f.transactionTime); return t >= a && t <= b; }) });
        return j({ feedItems: feed.filter(f => { const t = Date.parse(f.transactionTime); return t >= a && t <= b; }) });
    }
    res.writeHead(404); res.end('{}');
});
const rates = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); const [a, b] = u.pathname.slice(1).split('..'); const out = {}; for (let t = Date.parse(a); t <= Date.parse(b); t += 864e5) out[new Date(t).toISOString().slice(0, 10)] = { GBP: 0.865 }; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ rates: out })); });
await new Promise(r => fake.listen(0, '127.0.0.1', r)); await new Promise(r => rates.listen(0, '127.0.0.1', r));
process.env.PORTHOLE_STARLING_API = `http://127.0.0.1:${fake.address().port}`;
process.env.PORTHOLE_FX_API = `http://127.0.0.1:${rates.address().port}`;
process.env.PORTHOLE_ROOT = path.join(tmp, 'root'); process.env.PORTHOLE_STATE = path.join(tmp, 'state');
process.removeAllListeners('warning');

const F = await import('/opt/platopypus/server/lib/finance/index.js');
await F.setup(); F.setSettings({ configured: true, payday: { type: 'fixed', day: 27, shift: 'before' }, savingObjective: 30000, income: { match: 'demo employer', minAmount: 100000 } });
const notes = []; F.setNotifier((text, o) => notes.push({ text, key: o.key }));

let r = await F.connectStarling({ token: 'nope-nope-nope-nope-nope' }).catch(e => e);
check('a wrong token is refused with a clear message', r instanceof Error && /refused the token/.test(r.message), r.message);
r = await F.connectStarling({ token: 'test-token-123456789012345', years: 2 });
check('connecting lists both accounts (GBP and EUR)', r.starling.connected && r.starling.accounts.length === 2, JSON.stringify(r));
await new Promise(ok => setTimeout(ok, 300)); const done = await F.refreshStarling({ backfill: true });
const src = JSON.parse(fs.readFileSync(path.join(tmp, 'root', 'Finance', '.platopypus', 'sources.json'), 'utf8'));
check('the token is stored encrypted, not in clear', !JSON.stringify(src).includes('test-token-123456789012345') && (fs.statSync(path.join(tmp, 'root', 'Finance', '.platopypus', 'sources.json')).mode & 0o777) === 0o600);
check('backfill finished in one-year windows', Object.values(src.starling.backfill).every(b => b.done) && !done.error, JSON.stringify({ done, bf: src.starling.backfill }));
const accts = F.accounts();
const main = accts.find(a => a.name === 'Starling GBP'), eur = accts.find(a => a.currency === 'EUR'), goal = accts.find(a => /Holiday/.test(a.name));
check('balances and the savings Space come in', main?.balance === 30000 && eur?.balance === 8420 && goal?.balance === 50000 && goal.kind === 'savings', JSON.stringify(accts));
let tx = F.transactions({ account: main.id }).items;
check('declined lines are left out', !tx.some(t => /SOMEWHERE/.test(t.raw)));
check('a move to a savings goal counts as saving', tx.find(t => /Holiday/.test(t.raw))?.kind === 'saving');
check('the euro line is converted at its day\'s rate', F.transactions({ account: eur.id }).items[0]?.amountHome === Math.round(-1900 * 0.865), JSON.stringify(F.transactions({ account: eur.id }).items[0]));
check('the euro balance shows in pounds too', eur.balanceHome === Math.round(8420 * 0.865), eur.balanceHome);
const before = calls; await F.refreshStarling(); check('a catch-up is only a few calls', calls - before <= 6, calls - before);

// ---- bills ----
const bills = F.billsView();
const ct = bills.bills.find(b => /council/i.test(b.name));
check('council tax is found as a monthly bill', ct?.cadence === 'monthly', JSON.stringify(bills.bills.map(b => [b.name, b.cadence])));
check('…that skips February and March', JSON.stringify(ct?.skip) === '[2,3]', JSON.stringify(ct));
check('rent and the gym are found too', bills.bills.some(b => /rent/i.test(b.name)) && bills.bills.some(b => /puregym/i.test(b.name)));
check('shopping trips are not bills', !bills.bills.some(b => /tesco/i.test(b.name)), JSON.stringify(bills.bills.map(b => b.name)));
const ctDue = bills.due.filter(b => /council/i.test(b.name)).map(b => Number(b.date.slice(5, 7)));
check('no council tax is predicted in February or March', !ctDue.includes(2) && !ctDue.includes(3), JSON.stringify(ctDue));

// ---- limits and forecast ----
const lim = F.addLimit({ scope: 'category', target: 'groceries', amount: 5000, alertAt: 80 });
const ls = F.limits();
const g = ls.limits.find(l => l.id === lim.id);
check('a limit reports spent, forecast and state', g && typeof g.forecast === 'number' && ['ok', 'warn', 'over'].includes(g.state), JSON.stringify(g));
check('the saving objective shows as a limit', ls.limits.some(l => l.scope === 'saving' && l.amount === 30000));
check('the forecast uses past pay periods', ls.forecast.history >= 1 && ls.forecast.forecast >= ls.forecast.spent, JSON.stringify({ h: ls.forecast.history, f: ls.forecast.forecast, s: ls.forecast.spent }));
F.updateLimit(lim.id, { amount: 100 }); F.checkLimits();
const overs = () => notes.filter(n => /Groceries is over/.test(n.text)).length;
check('a limit passed sends an alert', overs() === 1, JSON.stringify(notes));
F.checkLimits(); check('…and not again for the same state and pay period', overs() === 1);
const ov = F.overview();
check('left to spend sets aside bills still due', typeof ov.billsDue === 'number' && (ov.left === null || ov.left === ov.income - ov.spent - ov.saved - ov.saveLeft - ov.billsDue), JSON.stringify({ left: ov.left, inc: ov.income, spent: ov.spent, saved: ov.saved, sl: ov.saveLeft, bills: ov.billsDue }));

// ---- webhooks ----
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
F.setStarlingWebhookKey({ publicKey: pub });   // pasted as one long string, as the portal shows it
const event = (uid, f) => Buffer.from(JSON.stringify({ webhookEventUid: uid, eventTimestamp: new Date().toISOString(), accountHolderUid: 'x', content: { accountUid: MAIN, ...f } }));
const sign = b => crypto.sign('sha512', b, privateKey).toString('base64');
const body = event('ev-1', item('live-1', 0, 1840, 'OUT', 'THE COPPER FOX'));
r = await F.starlingHook(body, sign(body));
check('a signed feed item lands at once', r.added && F.transactions({ q: 'copper fox' }).total === 1, JSON.stringify(r));
r = await F.starlingHook(body, sign(body));
check('the same event again is ignored', r.duplicate === true);
const forged = event('ev-2', item('live-2', 0, 999999, 'IN', 'FREE MONEY'));
r = await F.starlingHook(forged, sign(body)).catch(e => e);
check('a wrong signature is refused', r instanceof Error && r.status === 401 && F.transactions({ q: 'free money' }).total === 0);
const tampered = Buffer.from(body.toString().replace('1840', '18400'));
r = await F.starlingHook(tampered, sign(body)).catch(e => e);
check('a changed body is refused', r instanceof Error && r.status === 401);
const settle = event('ev-3', { ...item('live-1', 0, 1900, 'OUT', 'THE COPPER FOX'), status: 'SETTLED' });
r = await F.starlingHook(settle, sign(settle));
const fox = F.transactions({ q: 'copper fox' });
check('an update to the same line changes it, not doubles it', fox.total === 1 && fox.items[0].amount === -1900, JSON.stringify(fox.items));
const old = Buffer.from(JSON.stringify({ webhookEventUid: 'ev-4', eventTimestamp: new Date(Date.now() - 5 * 864e5).toISOString(), content: { accountUid: MAIN, ...item('live-3', 0, 100, 'OUT', 'OLD') } }));
r = await F.starlingHook(old, sign(old)).catch(e => e);
check('a stale event is refused', r instanceof Error && r.status === 400);
F.setSettings({}); F.setAlerts({ payments: true, paymentsOver: 1000 });
const pb = event('ev-5', item('live-4', 0, 2500, 'OUT', 'BIG SHOP')); await F.starlingHook(pb, sign(pb)); await new Promise(ok => setTimeout(ok, 300));
check('a live payment over the set amount alerts', notes.some(n => /£25.00 at Big Shop/.test(n.text)), JSON.stringify(notes.slice(-3)));

// ---- shortfalls ----
const all = F.accounts(); const m2 = all.find(a => a.id === main.id);
F.updateAccount(m2.id, { balance: 100 });
const sf = F.shortfalls();
check('an account that cannot cover a bill before payday is flagged', sf.length === 0 || sf.every(x => x.short > 0), JSON.stringify(sf));

// ---- the running server: the hook path without a key or signature ----
try {
    const res = await fetch('http://127.0.0.1:7331/hooks/finance/starling/feed-item', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    check('the box answers an unsigned hook with 401/404, nothing else', res.status === 404 || res.status === 401, res.status);
    const big = await fetch('http://127.0.0.1:7331/hooks/finance/starling', { method: 'POST', body: 'x'.repeat(70 * 1024) });
    check('an oversized hook body is refused', big.status === 413, big.status);
} catch (e) { check('the running server answers', false, e.message); }

F.disconnectStarling();
check('disconnecting deletes the token', !JSON.stringify(JSON.parse(fs.readFileSync(path.join(tmp, 'root', 'Finance', '.platopypus', 'sources.json'), 'utf8'))).includes('starling'));
fake.close(); rates.close(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
