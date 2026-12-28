// Fills Finance on a running test box with seven months of made-up data, for looking at the UI (every name and
// figure is invented): four accounts, pay, bills, shopping, nights out, a trip abroad on a euro account, pay-later,
// savings, plans, limits and investments.  node /opt/test/finance-demo.mjs   (inside the test box; idempotent: the
// demo accounts are replaced each run)
const BASE = process.env.BASE || 'http://127.0.0.1:7331';
const login = await fetch(`${BASE}/api/login/token`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: JSON.stringify({ token: process.env.PORTHOLE_TOKEN }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const call = async (p, method = 'GET', body) => { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'X-Plato': '1', cookie }, body: body ? JSON.stringify(body) : undefined }); const d = await r.json().catch(() => null); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${d?.error || ''}`); return d; };

let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = a => a[Math.floor(rnd() * a.length)]; const between = (a, b) => Math.round((a + rnd() * (b - a)) * 100) / 100;
const ymd = d => d.toISOString().slice(0, 10); const day = (y, m, d) => new Date(Date.UTC(y, m, d, 12));
const today = new Date(); const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 6, 1, 12));
const lastWorking = (y, m) => { const d = new Date(Date.UTC(y, m + 1, 0, 12)); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() - 1); return d; };

const rows = { everyday: [], card: [], euro: [], savings: [] };
const add = (acc, d, time, desc, amount) => { if (d <= today) rows[acc].push([ymd(d), time, desc, amount.toFixed(2)]); };
for (let m = new Date(start); m <= today; m = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1, 12))) {
    const y = m.getUTCFullYear(), mo = m.getUTCMonth(); const at = d => day(y, mo, d);
    const pay = lastWorking(y, mo);
    add('everyday', pay, '06:02', 'NORTHWIND LTD SALARY', 2650);
    add('everyday', new Date(pay.getTime() + 864e5), '09:00', 'TO DEMO SAVINGS', -350); add('savings', new Date(pay.getTime() + 864e5), '09:00', 'FROM DEMO EVERYDAY', 350);
    add('everyday', at(1), '07:10', 'HARBOUR LETTINGS RENT', -875);
    if (![1, 2].includes(mo)) add('everyday', at(15), '07:12', 'NORTHTOWN COUNCIL TAX', -146);
    add('everyday', at(3), '07:15', 'OCTOPUS ENERGY', -between(78, 96));
    add('everyday', at(8), '07:20', 'GIFFGAFF', -12);
    add('everyday', at(12), '07:20', 'VIRGIN MEDIA', mo >= 10 ? -36 : -32);   // a price rise
    add('card', at(5), '03:10', 'NETFLIX.COM', -10.99); add('card', at(19), '03:10', 'SPOTIFY', -11.99);
    add('everyday', at(2), '07:30', 'PUREGYM', -24.99);
    for (let i = 0; i < 9; i++) add(i % 3 ? 'everyday' : 'card', at(1 + Math.floor(rnd() * 27)), `${10 + Math.floor(rnd() * 9)}:${String(Math.floor(rnd() * 60)).padStart(2, '0')}`, pick(['TESCO STORES', 'SAINSBURYS', 'ALDI', 'CO-OP FOOD']), -between(9, 64));
    for (let i = 0; i < 6; i++) add('everyday', at(1 + Math.floor(rnd() * 27)), '08:1' + i, pick(['PRET A MANGER', 'GREGGS', 'CAFFE NERO']), -between(2.4, 7.9));
    for (let i = 0; i < 4; i++) add('everyday', at(1 + Math.floor(rnd() * 27)), '07:4' + i, pick(['TRAINLINE', 'STAGECOACH BUS']), -between(3, 38));
    for (let i = 0; i < 3; i++) add('card', at(1 + Math.floor(rnd() * 27)), '20:1' + i, 'AMAZON MKTPLACE', -between(8, 70));
    // nights out: two Fridays a month, several rounds and a taxi home
    for (const d of [5 + Math.floor(rnd() * 3), 19 + Math.floor(rnd() * 3)]) {
        add('everyday', at(d), '21:40', 'THE COPPER FOX', -between(5, 9)); add('everyday', at(d), '22:35', 'THE COPPER FOX', -between(9, 16));
        add('everyday', at(d), '23:50', 'NEON ROOMS CLUB', -between(12, 30)); add('everyday', at(d + 1), '01:35', 'UBER *TRIP', -between(9, 17));
    }
    add('everyday', at(28), '09:00', 'AMEX PAYMENT', -300); add('card', at(29), '06:00', 'PAYMENT RECEIVED - THANK YOU', 300);
    if (mo % 2) add('everyday', at(10), '14:22', 'ZORBLAX 4471 LTD', -between(15, 40));   // one Finance cannot place
}
// a trip abroad two months ago, on the euro account
const trip = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 2, 9, 12));
add('everyday', new Date(trip.getTime() - 3 * 864e5), '10:00', 'TO DEMO EURO', -400); add('euro', new Date(trip.getTime() - 3 * 864e5), '10:00', 'FROM DEMO EVERYDAY', 465);
for (let i = 0; i < 5; i++) { const d = new Date(trip.getTime() + i * 864e5);
    add('euro', d, '09:30', 'PASTELARIA BELEM', -between(4, 9)); add('euro', d, '13:15', pick(['TASCA DO CHICO', 'CAFE A BRASILEIRA', 'TIME OUT MARKET']), -between(14, 32));
    add('euro', d, '17:40', 'METRO LISBOA', -between(1.6, 6.5)); add('euro', d, '21:10', pick(['BAIRRO ALTO BAR', 'PARK BAR']), -between(8, 26)); }
// pay-later instalments (a monthly provider)
for (let k = 0; k < 3; k++) add('everyday', new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 2 + k, 14, 12)), '08:00', 'KLARNA*SOUNDWAVE HEADPHONES', -60);
// tonight so far (live numbers on the overview)
add('everyday', today, '19:05', 'THE COPPER FOX', -6.8); add('everyday', today, '20:15', 'THE COPPER FOX', -13.4);

// ---- set up and import ----
let o = await call('/api/finance').catch(() => null);
if (!o || o.needSetup) await call('/api/finance/setup', 'POST', { payday: { type: 'last-working' }, savingObjective: 40000, homeCurrency: 'GBP' });
for (const a of (await call('/api/finance/accounts')).accounts.filter(a => /^Demo /.test(a.name))) await call(`/api/finance/accounts/${a.id}/delete`, 'POST', { confirm: true });
const acc = {};
for (const [k, name, kind, currency] of [['everyday', 'Demo Everyday', 'current', 'GBP'], ['card', 'Demo Credit card', 'credit', 'GBP'], ['euro', 'Demo Euro', 'current', 'EUR'], ['savings', 'Demo Savings', 'savings', 'GBP']]) {
    acc[k] = await call('/api/finance/accounts', 'POST', { name, kind, currency });
    // Statements carry a running balance, as banks' CSVs do.
    let bal = { everyday: 1240, card: -420, euro: 35, savings: 3200 }[k];
    const sorted = rows[k].sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1])).map(r => { bal = Math.round((bal + Number(r[3])) * 100) / 100; return [...r, bal.toFixed(2)]; });
    const text = ['Date,Time,Description,Amount,Balance', ...sorted.map(r => r.join(','))].join('\n');
    const prev = await call('/api/finance/preview', 'POST', { account: acc[k].id, name: `${k}.csv`, text });
    const r = await call('/api/finance/import', 'POST', { account: acc[k].id, name: `${k}.csv`, text, mapping: prev.mapping });
    console.log(`${name}: ${rows[k].length} lines → ${JSON.stringify(r).slice(0, 120)}`);
}
await call('/api/finance/settings', 'POST', { income: { match: 'NORTHWIND LTD SALARY', minAmount: 100000 }, savingObjective: 40000 });
await call('/api/finance/rules', 'POST', { match: 'copper fox', category: 'nights-out', tags: 'pub' }).catch(e => console.log(e.message));
await call('/api/finance/rules', 'POST', { match: 'neon rooms', category: 'nights-out', tags: 'club' }).catch(e => console.log(e.message));
await call('/api/finance/bills/refresh', 'POST', {});

// ---- plans, limits, investments ----
const plans = (await call('/api/finance/plans')).plans || [];
for (const p of plans.filter(p => /^Demo /.test(p.name))) await call(`/api/finance/plans/${p.id}/delete`, 'POST', { confirm: true }).catch(() => {});
const t = ymd(today);
for (const p of [{ kind: 'goal', name: 'Demo Lisbon again', amount: 90000, monthly: 25000 }, { kind: 'budget', name: 'Demo Bowling tonight', amount: 3500, start: t, end: t },
    { kind: 'paylater', name: 'Demo Soundwave headphones', amount: 18000, provider: 'klarna', instalments: 3, every: 'month', first: ymd(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 2, 14, 12))) }])
    await call('/api/finance/plans', 'POST', p).catch(e => console.log('plan', e.message));
const limits = (await call('/api/finance/limits')).limits || [];
if (!limits.length) for (const l of [{ scope: 'category', target: 'groceries', amount: 30000, alertAt: 80 }, { scope: 'category', target: 'nights-out', amount: 15000, alertAt: 75 }, { scope: 'month', amount: 120000 }])
    await call('/api/finance/limits', 'POST', l).catch(e => console.log('limit', e.message));
const inv = await call('/api/finance/invest');
for (const h of (inv.holdings || []).filter(h => /^Demo /.test(h.name) && h.source === 'manual')) await call(`/api/finance/invest/holdings/${h.id}/delete`, 'POST', { confirm: true });
for (const h of [{ name: 'Demo Workplace pension', kind: 'pension', value: 1425000, cost: 1210000, wrapper: 'sipp', feeBps: 60 },
    { name: 'Demo Global Index Fund', kind: 'fund', units: 1234.567, ref: 'GB00DEMO0001', price: 658.2, cost: 700000, wrapper: 'isa', feeBps: 22 },
    { name: 'Demo Tech Index Fund', kind: 'fund', units: 310.5, ref: 'GB00DEMO0002', cost: 90000, wrapper: 'isa', feeBps: 30 }, { name: 'Demo Tech share', kind: 'stock', value: 265000, cost: 180000, wrapper: 'gia' },
    { name: 'Demo Bitcoin', kind: 'crypto', value: 94000, cost: 120000, wrapper: 'none' }])
    await call('/api/finance/invest/holdings', 'POST', h).catch(e => console.log('holding', e.message));
o = await call('/api/finance');
console.log('overview:', JSON.stringify({ income: o.income, spent: o.spent, saved: o.saved, left: o.left, perDay: o.perDay }));
