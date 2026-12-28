// Finance phase 0 (2.37): run inside the test box with the server up.
//   node /opt/test/finance-basics.mjs
// Made-up data only. Leaves the Finance app added with its test accounts removed.
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:7331';
const TOKEN = process.env.TOKEN || process.env.PLATO_TOKEN || process.env.PORTHOLE_TOKEN;
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const login = await fetch(`${BASE}/api/login/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify({ token: TOKEN }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const call = async (p, { method = 'GET', body } = {}) => { const r = await fetch(BASE + p, { method, headers: { cookie, 'X-Plato': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null), type: r.headers.get('content-type') }; };
const { config } = await import('/opt/platopypus/server/lib/config.js');

let r = await call('/api/addons/finance/add', { method: 'POST' });
for (let i = 0; i < 40 && !(await call('/api/addons')).body.apps.find(a => a.id === 'finance')?.added; i++) await new Promise(ok => setTimeout(ok, 500));
r = await call('/api/finance');
if (r.body?.needSetup) r = await call('/api/finance/setup', { method: 'POST', body: { payday: { type: 'last-working' }, savingObjective: 30000, homeCurrency: 'GBP' } });
await call('/api/finance/settings', { method: 'POST', body: { payday: { type: 'last-working' }, savingObjective: 30000 } });
check('Finance sets up with a payday rule and a saving objective', r.status === 200 && (r.body.settings?.ready || r.body.overview), JSON.stringify(r.body).slice(0, 300));
const st = fs.statSync(path.join(config.root, 'Finance', 'ledger.sqlite'));
check('the ledger file is the service\'s own (0600)', (st.mode & 0o777) === 0o600, (st.mode & 0o777).toString(8));

for (const a of (await call('/api/finance/accounts')).body.accounts.filter(a => /^ft /.test(a.name))) await call(`/api/finance/accounts/${a.id}/delete`, { method: 'POST', body: { confirm: true } });
const main = (await call('/api/finance/accounts', { method: 'POST', body: { name: 'ft main', kind: 'current' } })).body;
const save = (await call('/api/finance/accounts', { method: 'POST', body: { name: 'ft savings', kind: 'savings' } })).body;
check('accounts are added', !!main?.id && !!save?.id, JSON.stringify(main));

const RAND = Array.from({ length: 6 }, () => 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)]).join('');
const csv = ['Date,Description,Paid out,Paid in,Balance',
    '31/10/2026,ACME LTD SALARY,,1700.00,1782.91',
    '02/11/2026,CARD PAYMENT TO TESCO STORES 2231 ON 01 NOV,23.15,,1759.76',
    '02/11/2026,CRV*THE COPPER FOX,18.40,,1741.36',
    '03/11/2026,NETFLIX.COM,10.99,,1730.37',
    '04/11/2026,TO SAVINGS ft,100.00,,1630.37',
    `05/11/2026,ZZ ${RAND} SHOP 44,5.00,,1625.37`,
    `05/11/2026,ZZ ${RAND} SHOP 44,5.00,,1620.37`,
    '06/11/2026,SAM SMITH,,6.40,1626.77',
    '30/11/2026,ACME LTD SALARY,,1700.00,3326.77'].join('\n');
r = await call('/api/finance/preview', { method: 'POST', body: { account: main.id, name: 'nov.csv', text: csv } });
check('a CSV preview guesses the columns (money out / money in)', r.status === 200 && r.body.mapping.debit === 2 && r.body.mapping.credit === 3 && r.body.rows === 9 && r.body.sample[1].amount === -2315, JSON.stringify(r.body).slice(0, 400));
r = await call('/api/finance/import', { method: 'POST', body: { account: main.id, name: 'nov.csv', text: csv, mapping: r.body.mapping } });
check('import adds every line', r.status === 200 && r.body.added === 9, JSON.stringify(r.body));
r = await call('/api/finance/import', { method: 'POST', body: { account: main.id, name: 'nov.csv', text: csv } });
check('importing the same statement again adds nothing (saved mapping reused)', r.status === 200 && r.body.added === 0 && r.body.skipped === 9, JSON.stringify(r.body));
const ofx = 'OFXHEADER:100\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>GBP<BANKTRANLIST><STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261104<TRNAMT>100.00<FITID>FT1<NAME>FROM MAIN</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>2200.00<DTASOF>20261106</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
r = await call('/api/finance/import', { method: 'POST', body: { account: save.id, name: 's.ofx', text: ofx } });
check('OFX imports and the move to savings is paired', r.status === 200 && r.body.added === 1 && r.body.paired === 1, JSON.stringify(r.body));

r = await call('/api/finance/income');
const cand = r.body.candidates.find(c => /acme/.test(c.match));
check('the pay cheque is offered as main income', !!cand, JSON.stringify(r.body));
await call('/api/finance/settings', { method: 'POST', body: { income: { match: cand.match, minAmount: 100000 } } });
r = await call(`/api/finance/tx?account=${main.id}`);
const items = r.body.items; const by = n => items.find(t => t.raw.includes(n));
check('only the pay counts as income; a friend paying back is money in', by('ACME').kind === 'income' && by('SAM SMITH').kind === 'money_in', JSON.stringify(items.map(t => [t.raw, t.kind])));
check('moving money to savings is saving, not spending', by('TO SAVINGS').kind === 'saving', by('TO SAVINGS').kind);
check('built-in categories place the obvious ones', by('TESCO').category === 'groceries' && by('NETFLIX').category === 'subscriptions', JSON.stringify([by('TESCO').category, by('NETFLIX').category]));
check('a card wrapper line is marked', by('COPPER FOX').viaWrapper === true);

r = await call('/api/finance/check');
const zz = r.body.merchants.find(m => m.merchant.includes(RAND));
check('unknown merchants wait to be checked, grouped', zz?.count === 2, JSON.stringify(r.body));
r = await call('/api/finance/merchant', { method: 'POST', body: { merchant: zz.merchant, category: 'shopping' } });
check('placing a merchant places all its lines', r.status === 200 && r.body.updated === 2, JSON.stringify(r.body));
const fox = by('COPPER FOX');
await call(`/api/finance/tx/${fox.id}/tags`, { method: 'POST', body: { tags: '#with-sam #Birthday' } });
r = await call('/api/finance/tx?tag=birthday');
check('tags are free-form and filterable', r.body.items.length === 1 && r.body.items[0].tags.includes('with-sam'), JSON.stringify(r.body.items));
r = await call('/api/finance/rules', { method: 'POST', body: { match: 'copper fox', category: 'nights-out', tags: 'pub' } });
r = await call(`/api/finance/tx/${fox.id}`);
check('a rule sets category and tags', r.body.category === 'nights-out' && r.body.tags.includes('pub'), JSON.stringify(r.body));

r = await call('/api/finance?day=2026-11-10');
const o = r.body.overview;
check('the pay period runs from the last working day', o.period.start === '2026-10-30' && o.period.next === '2026-11-30', JSON.stringify(o.period));
check('spent counts only spending (not saving, transfers or money in)', o.spent === 2315 + 1840 + 1099 + 1000, o.spent);
check('left to spend = pay − spent − saved − saving still to go', o.left === 170000 - o.spent - 10000 - 20000, JSON.stringify({ left: o.left, income: o.income, saved: o.saved }));

r = await call(`/api/files/read?path=${encodeURIComponent('Finance/ledger.sqlite')}`);
check('the ledger cannot be read through Files', r.status === 403 || r.status === 404, r.status);
r = await call(`/api/files?path=${encodeURIComponent('Finance/imports')}`);
check('uploaded statements cannot be listed through Files', r.status === 403 || r.status === 404, r.status);
const web = await fetch(`${BASE}/Finance/ledger.sqlite`);
check('the ledger is not served as a web file', web.status === 404 || !/sqlite|octet/.test(web.headers.get('content-type') || ''), web.status);

r = await call(`/api/finance/accounts/${main.id}/delete`, { method: 'POST', body: {} });
check('removing an account needs confirming', r.status === 400);
await call(`/api/finance/accounts/${main.id}/delete`, { method: 'POST', body: { confirm: true } });
await call(`/api/finance/accounts/${save.id}/delete`, { method: 'POST', body: { confirm: true } });
for (const rl of (await call('/api/finance/rules')).body.rules.filter(x => x.match === 'copper fox')) await call(`/api/finance/rules/${rl.id}/delete`, { method: 'POST', body: {} });
r = await call('/api/finance/accounts');
check('test accounts removed', !r.body.accounts.some(a => /^ft /.test(a.name)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
