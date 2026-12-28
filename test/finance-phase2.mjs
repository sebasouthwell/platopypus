// Finance phase 2 (2.39): patterns, plans, the Google Sheet source (against stand-ins) and the smart alerts.
// Own process, throwaway root and state:   node /opt/test/finance-phase2.mjs   (inside the test box)
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 400)}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fin-p2-'));
fs.mkdirSync(path.join(tmp, 'root')); fs.mkdirSync(path.join(tmp, 'state'), { mode: 0o700 });
const ymd = t => new Date(t).toISOString().slice(0, 10);
const dmy = t => { const d = new Date(t); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`; };
const ago = n => Date.now() - n * 864e5;

// ---- stand-ins: Google token endpoint + Sheets API, and rates ----
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
let sheetRows = [['Date', 'Description', 'Type', 'Money Out', 'Money In', 'Balance'],
    [dmy(ago(20)), 'SANTANDER CARD TESCO', 'DEB', '23.10', '', '1000.00'], [dmy(ago(12)), 'NETFLIX.COM', 'DD', '10.99', '', '989.01'], [dmy(ago(3)), 'SALARY DEMO', 'FPI', '', '1700.00', '2689.01']];
let tokenCalls = 0;
const google = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); const j = (c, v) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (u.pathname === '/token') { let b = ''; for await (const c of req) b += c; const a = new URLSearchParams(b).get('assertion') || ''; tokenCalls++; return a.split('.').length === 3 ? j(200, { access_token: 'tok', expires_in: 3600 }) : j(400, {}); }
    if (req.headers.authorization !== 'Bearer tok') return j(401, {});
    if (u.pathname === '/v4/spreadsheets/SHEET_ID_0123456789abcdefghij') return j(200, { sheets: [{ properties: { title: 'Santander Current', sheetId: 1 } }, { properties: { title: 'Ignore me', sheetId: 2 } }] });
    if (u.pathname.startsWith('/v4/spreadsheets/SHEET_ID_0123456789abcdefghij/values/')) return j(200, { values: decodeURIComponent(u.pathname).includes('Santander') ? sheetRows : [['x']] });
    return j(404, {});
});
const rates = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); const [a, b] = u.pathname.slice(1).split('..'); const out = {}; for (let t = Date.parse(a); t <= Date.parse(b); t += 864e5) out[ymd(t)] = { GBP: 0.86 }; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ rates: out })); });
await new Promise(r => google.listen(0, '127.0.0.1', r)); await new Promise(r => rates.listen(0, '127.0.0.1', r));
process.env.PORTHOLE_SHEETS_API = `http://127.0.0.1:${google.address().port}`;
process.env.PORTHOLE_FX_API = `http://127.0.0.1:${rates.address().port}`;
process.env.PORTHOLE_ROOT = path.join(tmp, 'root'); process.env.PORTHOLE_STATE = path.join(tmp, 'state');
process.removeAllListeners('warning');

const F = await import('/opt/platopypus/server/lib/finance/index.js');
const S = await import('/opt/platopypus/server/lib/finance/store.js');
await F.setup(); F.setSettings({ configured: true, payday: { type: 'last-working' }, savingObjective: 20000, income: { match: 'salary demo', minAmount: 100000 } });
const notes = []; F.setNotifier((text, o) => notes.push({ text, key: o.key }));

// ---- a ledger with nights out, a trip and subscriptions (inserted as a live source would, with times) ----
const main = F.addAccount({ name: 'Main', kind: 'current' }); const eur = F.addAccount({ name: 'Euro', kind: 'current', currency: 'EUR' });
const put = (acc, daysAgo, time, minor, raw, cat, extra = {}) => { const d = ymd(ago(daysAgo)); const id = `t${crypto.randomBytes(4).toString('hex')}`; S.run(`INSERT INTO tx (id, account, source_key, booked, time, amount, currency, amount_home, fx, raw, merchant, category, cat_by, kind, country, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'person', 'spend', ?, ?)`, id, acc, `t:${id}`, d, time, -minor, extra.ccy || 'GBP', -(extra.home ?? minor), extra.ccy ? 0.86 : 1, raw, raw.toLowerCase(), cat, extra.country || null, Date.now()); return id; };
for (const w of [7, 14, 21, 35, 49, 63]) { put(main.id, w, '21:30', 2400, 'THE COPPER FOX', 'nights-out'); put(main.id, w, '23:10', 1600, 'THE BLUE BAR', 'nights-out'); put(main.id, w - 1, '01:40', 1200, 'UBER', 'transport'); put(main.id, w - 1, '00:50', 800, 'KEBAB KING', 'eating-out'); }
put(main.id, 10, '13:00', 900, 'PRET', 'eating-out');
for (let d = 40; d <= 43; d++) { put(eur.id, d, '12:00', 2500, 'PASTELARIA', 'eating-out', { ccy: 'EUR', home: 2150, country: 'PT' }); put(eur.id, d, '19:00', 3300, 'RESTAURANTE', 'eating-out', { ccy: 'EUR', home: 2838, country: 'PT' }); }

// ---- patterns ----
const p = F.patterns();
check('nights out are grouped per night (late food and taxis after midnight join the night before)', p.nights.nights.length === 6 && p.nights.nights.every(n => n.total === 6000 && n.places === 3 && n.taxis === 1200), JSON.stringify(p.nights.nights.slice(0, 2)));
check('a lunch is not a night out', !p.nights.nights.some(n => n.date === ymd(ago(10))));
check('nights per month and the usual night are worked out', p.nights.avgNight === 6000 && p.nights.months.length === 6, JSON.stringify({ avg: p.nights.avgNight, pm: p.nights.perMonth }));
const trip = p.trips.trips[0];
check('a run of spending abroad is one trip with a per-day figure', p.trips.trips.length === 1 && trip.days === 4 && trip.perDayForeign === 5800 && trip.country === 'PT' && trip.currency === 'EUR', JSON.stringify(p.trips));
check('the day-and-hour grid has the late weekend share', typeof p.when.lateWeekendShare === 'number' && p.when.lines > 0);

// ---- plans: a budget for tonight, a goal, a pay-later agreement ----
const today = ymd(Date.now());
const bud = F.addPlan({ kind: 'budget', name: 'Bowling tonight', amount: 3500, start: today, end: today });
check('a budget gets a #tag from its name', bud.tag === 'bowling-tonight');
const t1 = put(main.id, 0, '20:15', 1840, 'HOLLYWOOD BOWL', 'entertainment'); const t2 = put(main.id, 0, '22:05', 1280, 'THE ALLEY BAR', 'nights-out'); put(main.id, 0, '09:00', 300, 'COFFEE', 'eating-out');
const linked = (await import('/opt/platopypus/server/lib/finance/plans.js')).linkNew([t1, t2]);
const b2 = F.plans().find(x => x.id === bud.id);
check('payments that evening are linked to the budget (not the morning coffee)', b2.spent === 3120 && b2.linked === 2, JSON.stringify({ linked, b2 }));
const goal = F.addPlan({ kind: 'goal', name: 'Lisbon in May', amount: 80000, monthly: 17500, end: ymd(ago(-150)) });
F.updatePlan(goal.id, { add: 17500 });
const g2 = F.plans().find(x => x.id === goal.id);
check('a savings goal shows saved, when it will be reached and whether that is in time', g2.saved === 17500 && g2.eta && typeof g2.onTrack === 'boolean', JSON.stringify(g2));
const pl = F.addPlan({ kind: 'paylater', name: 'Headphones', amount: 9000, provider: 'klarna', instalments: 3, every: 'month', first: ymd(ago(31)) });
check('a pay-later agreement is split into instalments', pl.instalments.length === 3 && pl.instalments.reduce((a, i) => a + i.amount, 0) === 9000);
put(main.id, 30, '10:00', 3000, 'KLARNA*HEADPHONE SHOP', 'pay-later');
(await import('/opt/platopypus/server/lib/finance/plans.js')).matchInstalments();
const pl2 = F.plans().find(x => x.id === pl.id);
check('a matching payment marks an instalment paid', pl2.instalments[0].paid && !pl2.instalments[1].paid && pl2.paid === 3000, JSON.stringify(pl2.instalments));
const due = F.billsView().due.filter(b => b.cadence === 'paylater');
check('unpaid instalments count as bills', due.length >= 1 && due[0].amount === 3000, JSON.stringify(due));

// ---- the Google Sheet source ----
const key = JSON.stringify({ type: 'service_account', client_email: 'finance-reader@demo.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: `http://127.0.0.1:${google.address().port}/token` });
let r = await F.connectSheet({ key: '{"type":"user"}', sheet: 'https://docs.google.com/spreadsheets/d/SHEET_ID_0123456789abcdefghij/edit' }).catch(e => e);
check('a key that is not a service account is refused', r instanceof Error && /service account/.test(r.message));
r = await F.connectSheet({ key, sheet: 'https://docs.google.com/spreadsheets/d/SHEET_ID_0123456789abcdefghij/edit#gid=0' });
check('connecting lists the sheet\'s tabs', r.sheet.connected && r.sheet.available.join('|') === 'Santander Current|Ignore me', JSON.stringify(r.sheet));
const srcFile = fs.readFileSync(path.join(tmp, 'root', 'Finance', '.platopypus', 'sources.json'), 'utf8');
check('the service account key is stored encrypted', !srcFile.includes('PRIVATE KEY') && !srcFile.includes('private_key'));
F.setSheetTabs({ 'Santander Current': 'new', 'Ignore me': 'skip' });
await new Promise(ok => setTimeout(ok, 200)); r = await F.refreshSheet();
const san = F.accounts().find(a => a.name === 'Santander Current');
check('a tab becomes an account and its rows come in', san && F.transactions({ account: san.id }).total === 3 && san.balance === 268901, JSON.stringify({ r, san }));
r = await F.refreshSheet();
check('reading the sheet again adds nothing', r.added === 0, JSON.stringify(r));
sheetRows = [...sheetRows, [dmy(ago(0)), 'NEW GADGET SHOP', 'DEB', '125.00', '', '2564.01']];
r = await F.refreshSheet();
check('a new row arrives on the next read', r.added === 1);
check('somewhere new over £50 is flagged as unusual', notes.some(n => /£125.00 at New Gadget Shop, somewhere you haven't paid before/.test(n.text)), JSON.stringify(notes));

// ---- price rises ----
for (const m of [3, 2, 1]) put(main.id, m * 30 + 2, '06:00', 1099, 'SPOTIFY', 'subscriptions');
F.refreshBills();
put(main.id, 2, '06:00', 1299, 'SPOTIFY', 'subscriptions');
await F.recheck();
await new Promise(ok => setTimeout(ok, 100));
const rises = notes.filter(n => /Spotify went up from £10.99 to £12.99/.test(n.text));
check('a subscription going up is flagged once', rises.length === 1, JSON.stringify(notes.slice(-3)));

// ---- night pace and the daily summary ----
const nowHHMM = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).replace(/^24/, '00');
const londonDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
const night = londonDay;
const mk = (t, minor, raw) => { const id = `t${crypto.randomBytes(4).toString('hex')}`; S.run(`INSERT INTO tx (id, account, source_key, booked, time, amount, currency, amount_home, fx, raw, merchant, category, cat_by, kind, created) VALUES (?, ?, ?, ?, ?, ?, 'GBP', ?, 1, ?, ?, 'nights-out', 'person', 'spend', ?)`, id, main.id, `t:${id}`, night, t, -minor, -minor, raw, raw.toLowerCase(), Date.now()); return id; };
const a1 = mk(nowHHMM, 1500, 'BAR ONE'); const a2 = mk(nowHHMM, 1840, 'BAR TWO');
const pc = F.pace({ ...S.get('SELECT * FROM tx WHERE id = ?', a2) });
check('pace adds up the last hour of tonight', pc && pc.lastHour >= 3340, JSON.stringify(pc));
check('…and alerts past £30 in an hour', notes.some(n => /in the last hour/.test(n.text)), JSON.stringify(notes.slice(-2)));
void a1;
const ds = F.dailySummary(night);
check('the daily summary counts today\'s spending', ds.count >= 2 && /you spent £/.test(ds.text), JSON.stringify(ds));
const ov = F.overview(night);
check('the overview shows tonight with the usual night', ov.tonight && ov.tonight.total >= 3340 && ov.tonight.usual > 0, JSON.stringify(ov.tonight));

F.disconnectSheet();
google.close(); rates.close(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
