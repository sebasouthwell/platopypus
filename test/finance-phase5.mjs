// Finance phase 5 (2.42): investments (Trading 212, Kraken and by hand, against stand-ins), value over time, the
// strategy checks and the what-if. Own process, throwaway root and state:   node /opt/test/finance-phase5.mjs
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-p5-'));
fs.mkdirSync(path.join(tmp, 'root')); fs.mkdirSync(path.join(tmp, 'state'), { mode: 0o700 });
const ymd = t => new Date(t).toISOString().slice(0, 10); const ago = n => Date.now() - n * 864e5;

// ---- stand-ins ----
const T212_AUTH = `Basic ${Buffer.from('KEY123:SECRET456').toString('base64')}`; let t212Calls = 0;
const t212 = http.createServer((req, res) => {
    t212Calls++; const j = (c, v) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (req.headers.authorization !== T212_AUTH) return j(401, {});
    if (req.url === '/api/v0/equity/account/summary') return j(200, { currency: 'GBP', id: 1, cash: { availableToTrade: 120.5, inPies: 0, reservedForOrders: 0 }, investments: { currentValue: 5200, totalCost: 4800 }, totalValue: 5320.5 });
    if (req.url === '/api/v0/equity/positions') return j(200, [
        { instrument: { ticker: 'VWRPl_EQ', name: 'Vanguard FTSE All-World ETF', currency: 'GBP' }, quantity: 40, averagePricePaid: 100, currentPrice: 110, walletImpact: { currentValue: 4400, totalCost: 4000, unrealizedProfitLoss: 400, currency: 'GBP' } },
        { instrument: { ticker: 'AAPL_US_EQ', name: 'Apple', currency: 'USD' }, quantity: 4, walletImpact: { currentValue: 800, totalCost: 800, unrealizedProfitLoss: 0, currency: 'GBP' } }]);
    j(404, {});
});
const KR_SECRET = crypto.randomBytes(64).toString('base64');
const kraken = http.createServer(async (req, res) => {
    const j = v => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/0/private/Balance') {
        let body = ''; for await (const c of req) body += c; const nonce = new URLSearchParams(body).get('nonce');
        const want = crypto.createHmac('sha512', Buffer.from(KR_SECRET, 'base64')).update(u.pathname).update(crypto.createHash('sha256').update(nonce + body).digest()).digest('base64');
        if (req.headers['api-key'] !== 'KRKEY' || req.headers['api-sign'] !== want) return j({ error: ['EAPI:Invalid signature'] });
        return j({ error: [], result: { XXBT: '0.0100000000', ZGBP: '25.5000', 'ETH.F': '0.5' } });
    }
    if (u.pathname === '/0/public/Assets') return j({ error: [], result: { XXBT: { altname: 'XBT' }, ZGBP: { altname: 'GBP' }, ETH: { altname: 'ETH' } } });
    if (u.pathname === '/0/public/Ticker') { const p = u.searchParams.get('pair'); const price = p === 'XBTGBP' ? '60000.0' : p === 'ETHGBP' ? '2000.0' : null; return price ? j({ error: [], result: { [p]: { c: [price, '1'] } } }) : j({ error: ['EQuery:Unknown asset pair'] }); }
    j({ error: ['EGeneral:Unknown'] });
});
await new Promise(r => t212.listen(0, '127.0.0.1', r)); await new Promise(r => kraken.listen(0, '127.0.0.1', r));
process.env.PORTHOLE_T212_API = `http://127.0.0.1:${t212.address().port}`; process.env.PORTHOLE_KRAKEN_API = `http://127.0.0.1:${kraken.address().port}`;
process.env.PORTHOLE_ROOT = path.join(tmp, 'root'); process.env.PORTHOLE_STATE = path.join(tmp, 'state'); process.env.PORTHOLE_FX_API = 'http://127.0.0.1:9';
process.removeAllListeners('warning');

const F = await import('/opt/platopypus/server/lib/finance/index.js');
const S = await import('/opt/platopypus/server/lib/finance/store.js');
const kit = await import('/opt/platopypus/server/lib/kit/tools.js');
await F.setup(); F.setSettings({ configured: true, payday: { type: 'last-working' } });

let r = await F.connectInvest('t212', { key: 'KEY123', secret: 'WRONG' }).catch(e => e);
check('a wrong Trading 212 key and secret are refused clearly', r instanceof Error && /refused the key/.test(r.message), r.message);
r = await F.connectInvest('t212', { key: 'KEY123', secret: 'SECRET456', wrapper: 'isa' });
check('Trading 212 holdings come in (with cash), as an ISA', r.holdings.length === 3 && r.holdings.every(h => h.wrapper === 'isa') && r.value === 440000 + 80000 + 12050, JSON.stringify(r.holdings.map(h => [h.name, h.value, h.wrapper])));
check('…with what was paid in and the change', r.cost === 400000 + 80000 + 12050 && r.change === 40000, JSON.stringify({ cost: r.cost, change: r.change }));
check('an ETF counts as a fund, a single company as shares', r.holdings.find(h => /Vanguard/.test(h.name)).kind === 'fund' && r.holdings.find(h => h.name === 'Apple').kind === 'stock');
r = await F.connectInvest('kraken', { key: 'KRKEY', secret: crypto.randomBytes(64).toString('base64') }).catch(e => e);
check('a Kraken key with the wrong private key is refused', r instanceof Error && r.status === 401, r.message);
r = await F.connectInvest('kraken', { key: 'KRKEY', secret: KR_SECRET });
const btc = r.holdings.find(h => h.name === 'Bitcoin'); const eth = r.holdings.find(h => h.name === 'Ether');
check('Kraken balances are valued at its pound prices (signature accepted)', btc?.value === 60000 && eth?.value === 100000 && r.holdings.find(h => h.kind === 'cash' && h.source === 'kraken')?.value === 2550, JSON.stringify(r.holdings.map(h => [h.name, h.value, h.kind])));
const srcFile = fs.readFileSync(path.join(F.ROOT, '.platopypus', 'sources.json'), 'utf8');
check('keys are stored encrypted', !srcFile.includes('SECRET456') && !srcFile.includes(KR_SECRET) && !srcFile.includes('KRKEY'));

// ---- by hand, wrappers, fees, history ----
const pension = F.addHolding({ name: 'Workplace pension', kind: 'pension', value: 1250000, cost: 1100000, wrapper: 'sipp', feeBps: 75 });
F.updateHolding(r.holdings.find(h => /Vanguard/.test(h.name)).id, { feeBps: 22 });
let v = F.investView();
check('a holding added by hand counts, with its fee and type', v.holdings.find(h => h.id === pension.id)?.feeBps === 75 && v.value === 440000 + 80000 + 12050 + 60000 + 100000 + 2550 + 1250000, v.value);
check('the mix adds up to 100%', Math.round(v.mix.reduce((a, m) => a + m.share, 0)) === 100, JSON.stringify(v.mix));
check('today has a value snapshot', v.history.length >= 1 && v.history[v.history.length - 1].value === v.value, JSON.stringify(v.history));
r = (() => { try { return F.removeHolding(v.holdings.find(h => h.source === 't212').id); } catch (e) { return e; } })();
check('a holding from a source cannot be removed by hand', r instanceof Error);

// ---- strategy ----
const acc = F.addAccount({ name: 'Savings', kind: 'savings', balance: 600000 });
const card = F.addAccount({ name: 'Credit card', kind: 'credit' }); F.updateAccount(card.id, { balance: -14824 });
const main = F.addAccount({ name: 'Main', kind: 'current' });
const put = (daysAgo, minor, raw, cat, kind = 'spend') => S.run(`INSERT INTO tx (id, account, source_key, booked, amount, currency, amount_home, fx, raw, merchant, category, cat_by, kind, created) VALUES (?, ?, ?, ?, ?, 'GBP', ?, 1, ?, ?, ?, 'person', ?, ?)`, `t${crypto.randomBytes(4).toString('hex')}`, main.id, `t:${crypto.randomBytes(4).toString('hex')}`, ymd(ago(daysAgo)), -minor, -minor, raw, raw.toLowerCase(), cat, kind, Date.now());
for (const d of [5, 35, 65]) { put(d, 45000, 'RENT', 'housing'); put(d + 1, 15200, 'COUNCIL TAX', 'bills'); put(d + 2, 24800, 'TESCO', 'groceries'); }
const ty = (await import('/opt/platopypus/server/lib/finance/invest.js')).taxYear();
put(Math.max(1, Math.round((Date.now() - Date.parse(ty.start)) / 864e5) - 2), 50000, 'TRADING 212 ISA TOPUP', 'investing', 'saving');
F.setInvestSettings({ isaMatch: 'trading 212', isaAdded: 100000 });
v = F.investView(); const c = id => v.strategy.checks.find(x => x.id === id);
check('emergency fund in months of essentials', /Emergency fund: 7\.\d months/.test(c('emergency').title) && c('emergency').state === 'ok', JSON.stringify(c('emergency')));
check('a card balance is flagged', c('cards').state === 'warn' && /£148\.24/.test(c('cards').title));
check('ISA allowance counts payments in and amounts added elsewhere', /£1,500 of £20,000/.test(c('isa').title), c('isa').title);
check('fees are added up', c('fees') && /a year/.test(c('fees').title), JSON.stringify(c('fees')));
check('concentration and crypto share are shown', c('spread') && /Crypto is \d+%/.test(c('spread').text), JSON.stringify(c('spread')));
check('nothing in the checks tells you to buy or sell a product', !JSON.stringify(v.strategy).match(/\b(you should|buy|sell)\b/i));
const w = F.whatIf({ monthly: 15000, years: 10 });
check('the what-if adds up (£150 a month for 10 years at 5% ≈ £23,290)', w.paidIn === 1800000 && Math.abs(w.rows.find(x => x.rate === 5).value - 2329240) < 2000, JSON.stringify(w));

// ---- agent tool, refresh, disconnect ----
const tool = (name, args = {}) => kit.call('finance', name, { cwd: F.ROOT }, args, 'agent');
const ti = await tool('investments');
check('agents can read investments (with the capital-at-risk note)', ti.data?.value === v.value && /Capital is at risk/.test(ti.data?.note));
const before = t212Calls; await F.refreshInvest();
check('a refresh reads the broker again (two calls, within its limits)', t212Calls - before === 2, t212Calls - before);
F.disconnectInvest('kraken');
v = F.investView();
check('disconnecting removes its key and holdings', !v.holdings.some(h => h.source === 'kraken') && !v.sources.kraken.connected);

t212.close(); kraken.close(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
