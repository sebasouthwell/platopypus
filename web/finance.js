// Finance: a money console. Loaded on demand by app.js (setup(ctx) hands over its helpers).
//
// Views: Overview (left to spend until payday after the saving objective, the month's spending line, accounts),
// Spending (search, categories and #tags, lines to check), Accounts (add one, import a statement with a column
// mapping, undo an import), Settings (payday, saving objective, main income, rules).
// Everything comes from /api/finance as JSON; the ledger itself never reaches the page.

// What each agent is for, before it has run (the sorter's line counts what it has to do).
const JOB_IDLE = { categorise: n => `${n} lines to check.`, prices: () => 'Checks the prices of funds you hold by units (only their names and identifiers).', describe: () => 'Writes up lines you added a few words to.', lookup: () => 'Looks up shops Finance does not know, by name only.', links: () => 'Finds where to manage or cancel each bill, by name only.', logos: () => 'Finds shops\' own websites for their logos, by name only.' };
let C = null;
const S = { tab: 'today', ov: null, cats: [], q: '', cat: '', tag: '', page: 0 };
import { appCache } from '/appcache.js';
const FC = appCache('finance', { fresh: 15_000 });
let lastWrite = 0;
const fget = url => (Date.now() - lastWrite < 4000 ? FC.fetch(url) : FC.get(url, () => softReload()));
let softT = null;
function softReload() { clearTimeout(softT); softT = setTimeout(() => { const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName); if (typing || !document.getElementById('dialog')?.hidden || document.getElementById('page-finance')?.hidden) return; load().catch(() => {}); }, 400); }
export function setup(ctx) {
    // A button that starts work (check, read, connect, sync) shows it is working until the page redraws.
    // iPhone: the keyboard scrolls the window under the fixed page and does not always scroll it back, leaving the
    // header cut off. When focus leaves a field and no other field took it, put the window back.
    document.addEventListener('focusout', () => setTimeout(() => { if (document.getElementById('page-finance')?.hidden) return; if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return; if (window.scrollY) window.scrollTo(0, 0); }, 120));
    document.addEventListener('click', e => { const b = e.target.closest?.('#page-finance .btn'); if (!b || b.disabled) return; if (!Object.keys(b.dataset).some(k => /sync|connect|prices|incon|save|refresh/i.test(k))) return; b.classList.add('busy'); setTimeout(() => b.classList.remove('busy'), 20_000); }, true);
    // A logo drawn in light colours on a transparent background (white artwork) gets a dark tile instead of white.
    document.addEventListener('load', e => { const i = e.target; if (i?.tagName !== 'IMG' || !i.closest?.('#page-finance .ico, #page-finance .fin-blogo')) return;
        try { const c = document.createElement('canvas'); c.width = c.height = 16; const g = c.getContext('2d'); g.drawImage(i, 0, 0, 16, 16); const d = g.getImageData(0, 0, 16, 16).data; let lum = 0, n = 0, clear = 0;
            for (let k = 0; k < d.length; k += 4) { if (d[k + 3] < 40) { clear++; continue; } lum += 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]; n++; }
            if (n && clear > 40 && lum / n > 200) i.classList.add('light'); } catch { /* not readable */ } }, true);
    // A shop logo that cannot be loaded leaves its category icon showing.
    document.addEventListener('error', e => { const i = e.target; if (i?.tagName === 'IMG' && i.closest?.('#page-finance .ico, #page-finance .fin-blogo')) { i.closest('.ico')?.classList.remove('has-logo'); i.remove(); } }, true);
    C = { ...ctx, api: async (url, opts = {}) => { const r = await ctx.api(url, opts); if ((opts.method || 'GET') !== 'GET' && String(url).startsWith('/api/finance')) { lastWrite = Date.now(); FC.invalidate(); } return r; } };
}

const SYM = { GBP: '£', EUR: '€', USD: '$' };
const money = (minor, cur = 'GBP', { sign = false, whole = false } = {}) => {
    if (minor === null || minor === undefined) return '–';
    const v = Math.abs(minor) / 100; const s = v.toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
    return `${minor < 0 ? '−' : sign && minor > 0 ? '+' : ''}${SYM[cur] ?? `${cur} `}${s}`;
};
const toMinor = v => { const n = Number(String(v ?? '').replace(/[£€$,\s]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : null; };
const fmtDay = d => { const t = new Date(d + 'T12:00:00Z'); const today = new Date().toISOString().slice(0, 10); if (d === today) return 'Today'; return t.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); };
const tagsName = list => list.map(t => `#${t}`).join(' + ');
const limName = l => (l.scope === 'month' ? 'This month' : l.scope === 'saving' ? 'Saving' : l.scope === 'tag' ? tagsName(String(l.target).split('+')) : catOf(l.target).title);
const catOf = id => S.cats.find(c => c.id === id) || { id, title: id ? id : 'To check', icon: 'info' };
const b64 = file => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => bad(new Error('Could not read the file.')); r.readAsDataURL(file); });

let es = null;
function live() {
    if (es || typeof EventSource === 'undefined') return;
    es = new EventSource('/api/finance/events');
    es.addEventListener('changed', () => {
        if (document.getElementById('page-finance')?.hidden) { es.close(); es = null; return; }
        lastWrite = 0; FC.invalidate();
        const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
        if (!typing && document.getElementById('dialog')?.hidden !== false && S.tab !== 'chat') load().catch(() => {});
    });
    es.onerror = () => { if (document.getElementById('page-finance')?.hidden) { es?.close(); es = null; } };
}
const WIDE_TABS = ['today', 'spending', 'overview', 'bills'];
export async function load(tab) {
    if (tab === 'chat') { openChatSheet(); return; }
    spKeys();   // the chat is a sheet now, opened from anywhere in Finance
    if (tab && tab !== S.tab) billOpen = null;   // a bill's page closes when you change tab
    if (tab) S.tab = tab;
    if (tab && !S.keepChat) S.chatLines = ''; S.keepChat = false;
    if (S.tab === 'chat') S.tab = 'today';
    live();
    const qs = new URLSearchParams(location.search); const back = qs.get('finance');
    if (back) { history.replaceState(null, '', location.pathname); if (back === 'monzo-approve') { C.toast('Monzo is signed in. Now approve the access in the Monzo app; Finance loads your history as soon as you do.'); S.tab = 'accounts'; } else if (back === 'monzo-failed') C.toast(qs.get('error') || 'Monzo did not connect.', true); }
    const { $, $$ } = C;
    const r = await fget('/api/finance');
    S.cats = r.categories || S.cats;
    if (r.needSetup) { $('#fin-seg').innerHTML = ''; return renderSetup($('#fin-body')); }
    S.ov = r.overview; S.settings = r.settings;
    const n = S.ov.toCheck;
    const w = (S.ov.limitWarnings || []).filter(l => l.id).length + (S.ov.shortfalls || []).length;
    const tabs = [['today', 'Today'], ['overview', 'Overview'], ['spending', `Spending${n ? `<em>${n}</em>` : ''}`], ['bills', 'Bills'], ['plans', 'Plans'], ['patterns', 'Patterns'], ['invest', 'Investments'], ['limits', `Limits${w ? `<em>${w}</em>` : ''}`], ['accounts', 'Accounts'], ['settings', 'Settings']];
    $('#fin-seg').innerHTML = tabs.map(([k, l]) => `<button data-ft="${k}" class="${S.tab === k ? 'on' : ''}" role="tab" aria-selected="${S.tab === k}">${l}</button>`).join('');
    $$('#fin-seg [data-ft]').forEach(b => b.onclick = () => load(b.dataset.ft).catch(e => C.toast(e.message, true)));
    // The chat: the chat button in the Finance header opens it as a sheet on any tab (close it, open it again any
    // time). A dot when Finance has answered since it was last opened.
    const ask = document.getElementById('fin-ask'); if (ask) { ask.onclick = () => { const d = document.getElementById('fin-dock'); if (d && !d.hidden) closeChatDock(); else openChatSheet(); }; chatDot().catch(() => {}); }
    // On a phone the tabs scroll sideways: keep the open one in view.
    const on = $('#fin-seg .on'), seg = $('#fin-seg'); if (on && seg && seg.scrollWidth > seg.clientWidth) seg.scrollTo({ left: Math.max(0, on.offsetLeft - (seg.clientWidth - on.offsetWidth) / 2), behavior: 'instant' });
    // Tabs with a layout for a wide screen get the full width; the rest stay a phone-width column.
    $('#fin-body').classList.toggle('fin-wide', WIDE_TABS.includes(S.tab));
    await ({ today: renderToday, overview: renderOverview, spending: renderSpending, bills: renderBills, plans: renderPlans, patterns: renderPatterns, chat: renderChat, invest: renderInvest, limits: renderLimits, accounts: renderAccounts, settings: renderSettings }[S.tab])($("#fin-body"));
}

// ---------- first run ----------
function paydayFields(p = { type: 'last-working' }) {
    return `<label class="fin-field">Payday<select name="ptype"><option value="last-working" ${p.type === 'last-working' ? 'selected' : ''}>Last working day of the month</option><option value="fixed" ${p.type === 'fixed' ? 'selected' : ''}>A set date</option><option value="last-weekday" ${p.type === 'last-weekday' ? 'selected' : ''}>The last given weekday</option></select></label>
      <div class="fin-row" data-pfixed ${p.type === 'fixed' ? '' : 'hidden'}><label class="fin-field">Day<input name="pday" type="number" min="1" max="31" value="${p.day || 25}"></label><label class="fin-field">On a weekend or holiday<select name="pshift"><option value="before" ${p.shift !== 'after' && p.shift !== 'none' ? 'selected' : ''}>Paid the working day before</option><option value="after" ${p.shift === 'after' ? 'selected' : ''}>Paid the working day after</option><option value="none" ${p.shift === 'none' ? 'selected' : ''}>Same day anyway</option></select></label></div>
      <div class="fin-row" data-pweek ${p.type === 'last-weekday' ? '' : 'hidden'}><label class="fin-field">Weekday<select name="pweek">${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => `<option value="${i}" ${(p.weekday ?? 5) === i ? 'selected' : ''}>${d}</option>`).join('')}</select></label></div>`;
}
function wirePayday(root) {
    const sel = root.querySelector('[name=ptype]'); const sync = () => { root.querySelector('[data-pfixed]').hidden = sel.value !== 'fixed'; root.querySelector('[data-pweek]').hidden = sel.value !== 'last-weekday'; };
    sel.onchange = sync; sync();
}
const readPayday = f => { const t = f.ptype.value; return t === 'fixed' ? { type: t, day: Number(f.pday.value), shift: f.pshift.value } : t === 'last-weekday' ? { type: t, weekday: Number(f.pweek.value) } : { type: t }; };
function renderSetup(el) {
    el.innerHTML = `<div class="fin-card fin-setup"><h2>Set up Finance</h2>
      <p class="muted">Everything stays on this box. Finance only reads: it never moves money.</p>
      <form id="fin-setup-f">${paydayFields()}
        <label class="fin-field">Saving objective each month<input name="save" inputmode="decimal" placeholder="e.g. 300"></label>
        <p class="muted small">Set aside before “left to spend”. Change it any time.</p>
        <label class="fin-field">Home currency<input name="ccy" value="GBP" maxlength="3"></label>
        <button class="primary" type="submit">Start</button></form></div>`;
    const f = el.querySelector('form'); wirePayday(f);
    f.onsubmit = async e => { e.preventDefault(); try { await C.api('/api/finance/setup', { method: 'POST', body: { payday: readPayday(f), savingObjective: toMinor(f.save.value) || 0, homeCurrency: f.ccy.value.trim().toUpperCase() || 'GBP' } }); S.tab = 'accounts'; await load(); } catch (err) { C.toast(err.message, true); } };
}

// ---------- overview ----------
function lineChart(o) {
    const W = 340, H = 110, pad = 6; const per = o.period;
    const t0 = Date.parse(per.start), t1 = Date.parse(per.next); const x = d => pad + ((Date.parse(d) - t0) / (t1 - t0)) * (W - pad * 2);
    const pts = o.line; const last = pts[pts.length - 1];
    const limit = o.income ? o.income - o.objective : null;
    const max = Math.max(1, limit || 0, last?.total || 0) * 1.1; const y = v => H - 16 - (v / max) * (H - 30);
    const path = pts.length ? `M${x(per.start)} ${y(0)} ` + pts.map(p => `L${x(p.date).toFixed(1)} ${y(p.total).toFixed(1)}`).join(' ') : '';
    const tx = last ? x(last.date) : x(per.start);
    return `<svg class="fin-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Spent ${C.esc(money(o.spent, o.homeCurrency))} so far this pay period">
      <line x1="0" y1="${H - 16}" x2="${W}" y2="${H - 16}" class="g"/>
      ${limit ? `<line x1="0" y1="${y(limit)}" x2="${W}" y2="${y(limit)}" class="lim"/><text x="4" y="${y(limit) - 4}" class="ax">Pay after saving ${C.esc(money(limit, o.homeCurrency, { whole: true }))}</text>` : ''}
      ${path ? `<path d="${path}" class="sp"/>` : ''}${last ? `<circle cx="${tx}" cy="${y(last.total)}" r="4.5" class="dot"/>` : ''}
      <text x="${pad}" y="${H - 3}" class="ax">${C.esc(fmtDay(per.start))}</text><text x="${W - pad}" y="${H - 3}" class="ax" text-anchor="end">${C.esc(fmtDay(per.end))}</text></svg>`;
}
async function renderOverview(el) {
    const o = S.ov; const cur = o.homeCurrency;
    if (!o.accounts.length) { el.innerHTML = `<div class="fin-empty">${C.icon('anchor')}<h3>No accounts yet</h3><p class="muted">Add an account and import a statement (CSV, OFX or QIF) from your bank's website.</p><button class="primary" data-go-acc>Add an account</button></div>`; el.querySelector('[data-go-acc]').onclick = () => load('accounts'); return; }
    const left = o.left;
    el.innerHTML = `<div class="fin-ovwrap"><div class="fin-ovw"><div class="fin-ovc a">
      <div class="fin-card fin-hero">
        <div class="muted">Left to spend until payday (${C.esc(fmtDay(o.period.next))})${o.billsDue || o.objective || o.plansAside?.length ? `, after ${[o.billsDue ? 'bills' : '', o.objective ? 'saving' : '', o.plansAside?.length ? 'plans' : ''].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1')}` : ''}</div>
        <div class="fin-big ${left !== null && left < 0 ? 'neg' : ''}">${left === null ? '–' : C.esc(money(left, cur))}</div>
        <div class="fin-sub">${left === null ? (o.incomeSet ? 'No pay seen yet.' : 'Set your main income in Settings to see this.') : left < 0 ? `<span>Over by <b>${C.esc(money(-left, cur, { whole: true }))}</b> with ${o.period.daysLeft} day${o.period.daysLeft === 1 ? '' : 's'} to go</span>` : `<span>About <b>${C.esc(money(o.perDay, cur, { whole: true }))}</b> a day for ${o.period.daysLeft} day${o.period.daysLeft === 1 ? '' : 's'}</span>`}<span>Spent <b>${C.esc(money(o.spent, cur))}</b>${o.billsDue ? ` · bills to go <b>${C.esc(money(o.billsDue, cur, { whole: true }))}</b>` : ''}</span></div>
        ${lineChart(o)}
        <div class="fin-sub small"><span>Income counted: <b>pay only</b>${o.income ? ` · ${C.esc(money(o.income, cur))}${o.incomeLanded ? '' : ' expected'}` : ''}</span><span>Other money in <b>${C.esc(money(o.moneyIn, cur))}</b> not counted</span></div>
      </div>
      <div data-checkins></div>
      ${(o.shortfalls || []).map(x => `<div class="fin-card fin-alert bad">${C.icon('zap')}<span><b>${C.esc(x.accountName)} will be ${C.esc(money(x.short, cur))} short on ${C.esc(fmtDay(x.date))}</b> for ${C.esc(x.bill)}. Move money in before then.</span></div>`).join('')}
      ${(o.limitWarnings || []).filter(l => l.id).map(l => `<button class="fin-card fin-alert ${l.state === 'over' ? 'bad' : ''}" data-golim>${C.icon(l.state === 'over' ? 'zap' : 'clock')}<span><b>${C.esc(limName(l))} ${l.state === 'over' ? 'is over its limit' : l.forecast > l.amount ? 'is heading past its limit' : 'is near its limit'}</b>: ${C.esc(money(l.spent, cur, { whole: true }))} of ${C.esc(money(l.amount, cur, { whole: true }))}${l.forecast > l.amount && l.state !== 'over' ? `, forecast ${C.esc(money(l.forecast, cur, { whole: true }))}` : ''}.</span></button>`).join('')}
      ${o.tonight ? `<button class="fin-card fin-alert" data-gopat>${C.icon('zap')}<span><b>Night out: ${C.esc(money(o.tonight.total, cur))} so far</b> · ${o.tonight.places} place${o.tonight.places === 1 ? '' : 's'}${o.tonight.first ? ` since ${C.esc(o.tonight.first)}` : ''}${o.tonight.usual ? ` · a usual night is about ${C.esc(money(o.tonight.usual, cur, { whole: true }))}` : ''}</span></button>` : ''}
      ${o.objective ? `<div class="fin-card fin-save"><div class="fin-row-h"><span>${C.icon('anchor')}<b>${o.saved < 0 ? `Saving: took out ${C.esc(money(-o.saved, cur, { whole: true }))} more than you put in` : `Saving: ${C.esc(money(o.saved, cur, { whole: true }))} of ${C.esc(money(o.objective, cur, { whole: true }))}`}</b></span><span class="muted small">${o.saveLeft ? `${C.esc(money(o.saveLeft, cur, { whole: true }))} to go` : 'done'}</span></div><div class="fin-track"><i style="width:${Math.max(0, Math.min(100, Math.round((o.saved / o.objective) * 100)))}%"></i></div></div>` : ''}
      ${o.toCheck ? `<button class="fin-card fin-check" data-check>${C.icon('info')}<span><b>${o.toCheck} to check.</b> Lines Finance could not place yet.</span>${C.icon('chevron')}</button>` : ''}
      ${o.plansAside?.length ? `<div class="fin-sub small fin-aside"><span>Set aside for plans: ${o.plansAside.map(p => `${C.esc(p.name)} <b>${C.esc(money(p.amount, cur, { whole: true }))}</b>`).join(' · ')}</span></div>` : ''}
      </div><div class="fin-ovc b">
      <div class="fin-h2">Accounts</div>
      <div class="fin-net">${o.accounts.some(a => a.balance !== null && a.balance !== undefined) ? `Net <b>${C.esc(money(o.net, cur, { whole: true }))}</b>${o.owed?.total ? ` after ${C.esc(money(o.owed.total, cur, { whole: true }))} owed` : ''}` : 'No balances yet'}${o.invested ? ` · <b>${C.esc(money(o.netWorth, cur, { whole: true }))}</b> with investments` : ''}${o.netForeign ? '<span class="muted"> · other currencies at today\'s rate</span>' : ''}</div>
      <div class="fin-accts">${o.accounts.map(a => `<button class="fin-acct" data-acc="${C.esc(a.id)}"><span class="n">${C.esc(a.name)}</span><span class="v">${C.esc(money(a.balance, a.currency))}</span><span class="s">${a.currency !== cur && a.balanceHome !== null && a.balanceHome !== undefined ? `≈ ${C.esc(money(a.balanceHome, cur))} · ` : ''}${a.source === 'starling' || a.source === 'tap' ? '<i class="fin-live"></i>Live' : a.source === 'manual' ? 'Manual' : a.last ? `Up to ${C.esc(fmtDay(a.last).replace(/^(Today|Yesterday)$/, w => w.toLowerCase()))}` : 'No lines yet'}</span></button>`).join('')}</div>
      ${owedHTML(o.owed, cur)}
      <div class="fin-h2">This pay period</div>
      <div class="fin-card fin-cats">${o.categories.length ? o.categories.map(c => { const k = catOf(c.category); const pct = o.spent > 0 ? Math.max(2, Math.round((c.spent / o.spent) * 100)) : 0; return `<button class="fin-cat" data-cat="${C.esc(c.category || '')}"><span class="ico">${C.icon(k.icon)}</span><span class="t">${C.esc(k.title)}<i style="width:${pct}%"></i></span><span class="a">${C.esc(money(c.spent, cur))}</span></button>`; }).join('') : '<p class="muted">Nothing spent yet this pay period.</p>'}</div></div></div></div>`;
    el.querySelector('[data-check]')?.addEventListener('click', () => { S.cat = ''; S.tag = ''; S.q = ''; S.check = true; load('spending'); });
    el.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => { S.cat = b.dataset.cat; S.tag = ''; S.q = ''; S.check = !b.dataset.cat; load('spending'); });
    el.querySelectorAll('[data-acc]').forEach(b => b.onclick = () => load('accounts'));
    el.querySelectorAll('[data-owacc]').forEach(b => b.onclick = () => load('accounts'));
    el.querySelectorAll('[data-owplan]').forEach(b => b.onclick = () => { S.planTab = 'paylater'; load('plans'); });
    el.querySelectorAll('[data-golim]').forEach(b => b.onclick = () => load('limits'));
    el.querySelector('[data-gopat]')?.addEventListener('click', () => load('patterns'));
    checkinCards(el).catch(() => {});
}

// ---------- spending ----------
async function renderSpending(el) {
    const qs = new URLSearchParams(); if (S.q) qs.set('q', S.q); if (S.acc) qs.set('account', S.acc); if (S.src) qs.set('source', S.src); if (S.cat) qs.set('category', S.cat); if (S.tag) qs.set('tag', S.tag); if (S.check) qs.set('toCheck', '1'); if (S.page) qs.set('page', String(S.page)); if (S.chatLines) qs.set('chat', S.chatLines);
    const [r, tg, chk, ac] = await Promise.all([fget(`/api/finance/tx?${qs}`), fget('/api/finance/tags'), S.check ? fget('/api/finance/check') : Promise.resolve(null), fget('/api/finance/accounts')]);
    if (S.tab !== 'spending') return;   // another tab was opened while this loaded
    const SRC_T = { import: 'Statements', manual: 'By hand', starling: 'Starling', monzo: 'Monzo', sheet: 'Google Sheet', tap: 'Apple Pay taps' };
    const srcs = [...new Set(ac.accounts.map(a => a.source))];
    const cur = S.ov.homeCurrency;
    const chips = [['', 'All', !S.cat && !S.tag && !S.check], ['!check', `To check${S.ov.toCheck ? ` ${S.ov.toCheck}` : ''}`, !!S.check], ...tg.tags.slice(0, 8).map(t => [`#${t.tag}`, `#${t.tag}`, S.tag === t.tag]), ...S.cats.filter(c => !['income', 'money-in', 'transfer'].includes(c.id)).map(c => [c.id, c.title, S.cat === c.id])];
    const chatBanner = S.chatLines ? `<div class="fin-chatban small"><span>Showing ${r.total} line${r.total === 1 ? '' : 's'} from the chat</span><button class="text-btn small" data-clearchat>Show everything</button></div>` : '';
    const reviewHTML = chatBanner + (chk && chk.merchants.length ? `<div class="fin-card fin-review"><div class="fin-row-h"><b>Place these merchants</b><span class="fin-sortbtns"><button class="text-btn small" data-sortai>${C.icon('claude')}Sort them</button><button class="text-btn small" data-lookai title="Looks up shop names on the web (names only)">${C.icon('search')}Look them up</button></span></div><p class="muted small">One choice covers every line, now and later.</p>${chk.merchants.slice(0, 12).map(m => `<div class="fin-rv"><div><div class="t">${C.esc(m.name)}</div><div class="muted small">${m.count} × · ${C.esc(money(m.total, cur))} · ${C.esc(m.example)}</div></div><select data-place="${C.esc(m.merchant)}"><option value="">Category…</option>${S.cats.map(c => `<option value="${c.id}">${C.esc(c.title)}</option>`).join('')}</select></div>`).join('')}</div>` : '');
    const byDay = new Map(); for (const t of r.items) { if (!byDay.has(t.date)) byDay.set(t.date, []); byDay.get(t.date).push(t); }
    const wide = el.clientWidth >= 700;
    if (!wide) spTicks.clear();
    el.innerHTML = wide ? spendWideHTML({ r, tg, ac, srcs, SRC_T, cur, byDay, reviewHTML }) : `
      <form class="fin-search" id="fin-q">${C.icon('search')}<input name="q" value="${C.esc(S.q)}" placeholder="Search shops, descriptions or items" autocomplete="off"></form>
      <div class="fin-filters"><select data-facc><option value="">All accounts</option>${ac.accounts.map(a => `<option value="${a.id}" ${S.acc === a.id ? 'selected' : ''}>${C.esc(a.name)}</option>`).join('')}</select>${srcs.length > 1 ? `<select data-fsrc><option value="">From anywhere</option>${srcs.map(x => `<option value="${x}" ${S.src === x ? 'selected' : ''}>${C.esc(SRC_T[x] || x)}</option>`).join('')}</select>` : ''}</div>
      <div class="fin-chips">${chips.map(([k, l, on]) => `<button class="fin-chip ${on ? 'on' : ''}" data-chip="${C.esc(k)}">${C.esc(l)}</button>`).join('')}</div>
      ${reviewHTML}
      <div class="fin-sum muted small">${r.total} line${r.total === 1 ? '' : 's'}${r.spent ? ` · spent ${C.esc(money(-r.spent, cur))}` : ''}</div>
      ${[...byDay].map(([d, items]) => `<div class="fin-day"><span class="fin-dayt">${C.esc(fmtDay(d))}<button class="fin-dayask" data-dayask="${C.esc(d)}" aria-label="Talk to Finance about ${C.esc(fmtDay(d))}" title="Talk about this day">${C.icon('chat')}</button></span><span>${C.esc(money(items.filter(t => t.kind === 'spend').reduce((s, t) => s + t.amountHome, 0), cur))}</span></div>
        <div class="fin-card fin-list">${items.map(t => txRow(t)).join('')}</div>`).join('') || '<p class="muted fin-none">Nothing here.</p>'}
      ${r.pages > 1 ? `<div class="fin-pager">${S.page > 0 ? '<button class="btn" data-pg="-1">Newer</button>' : ''}<span class="muted small">Page ${r.page + 1} of ${r.pages}</span>${S.page + 1 < r.pages ? '<button class="btn" data-pg="1">Older</button>' : ''}</div>` : ''}`;
    el.querySelector('[data-facc]').onchange = e => { S.acc = e.target.value; S.page = 0; renderSpending(el).catch(err => C.toast(err.message, true)); };
    el.querySelector('[data-fsrc]')?.addEventListener('change', e => { S.src = e.target.value; S.page = 0; renderSpending(el).catch(err => C.toast(err.message, true)); });
    el.querySelector('#fin-q').onsubmit = e => { e.preventDefault(); S.chatLines = ''; S.q = e.target.q.value.trim(); S.page = 0; renderSpending(el).catch(err => C.toast(err.message, true)); };
    el.querySelectorAll('[data-chip]').forEach(b => b.onclick = () => { const k = b.dataset.chip; S.page = 0; S.chatLines = ''; S.check = k === '!check'; S.tag = k.startsWith('#') ? k.slice(1) : ''; S.cat = !k || k.startsWith('#') || k === '!check' ? '' : k; renderSpending(el).catch(err => C.toast(err.message, true)); });
    el.querySelectorAll('[data-pg]').forEach(b => b.onclick = () => { S.page = Math.max(0, S.page + Number(b.dataset.pg)); renderSpending(el).catch(err => C.toast(err.message, true)); });
    el.querySelectorAll('[data-place]').forEach(s => s.onchange = async () => { if (!s.value) return; try { const r2 = await C.api('/api/finance/merchant', { method: 'POST', body: { merchant: s.dataset.place, category: s.value } }); C.toast(`${r2.updated} line${r2.updated === 1 ? '' : 's'} placed`); await load(); } catch (e) { C.toast(e.message, true); } });
    el.querySelector('[data-clearchat]')?.addEventListener('click', () => { S.chatLines = ''; S.page = 0; renderSpending(el).catch(err => C.toast(err.message, true)); });
    if (wide) wireSpendWide(el, r); else el.querySelectorAll('[data-tx]').forEach(b => b.onclick = () => openTx(b.dataset.tx));
    el.querySelectorAll('[data-dayask]').forEach(b => b.onclick = e => { e.stopPropagation(); openChatSheet(`About ${fmtDay(b.dataset.dayask)} (${b.dataset.dayask}): `); });
    el.querySelector('[data-lookai]')?.addEventListener('click', async () => { try { await C.api('/api/finance/agent/lookup', { method: 'POST', body: {} }); C.toast('Looking the shop names up on the web (names only).'); } catch (e) { C.toast(e.message, true); } });
    el.querySelector('[data-sortai]')?.addEventListener('click', async () => { try { await C.api('/api/finance/agent/categorise', { method: 'POST', body: {} }); C.toast('An agent is sorting them in the background.'); } catch (e) { C.toast(e.message, true); } });
}
const KIND_TAG = { income: ['Main income', 'kelp'], money_in: ['Money in · not income', 'dim'], transfer: ['Transfer', 'dim'], saving: ['Saving', 'kelp'] };
function txRow(t) {
    const k = catOf(t.category); const kt = KIND_TAG[t.kind];
    const foreign = t.currency !== S.ov.homeCurrency;
    return `<button class="fin-tx" data-tx="${C.esc(t.id)}"><span class="ico ${t.category ? '' : 'dock'} ${t.logo ? 'has-logo' : ''}">${C.icon(t.category ? k.icon : 'info')}${t.logo ? `<img src="/api/finance/logo/${C.esc(t.logo)}" alt="" loading="lazy" decoding="async">` : ''}</span>
      <span class="mid"><span class="t">${C.esc(t.name)}</span><span class="m">${kt ? `<span class="tag ${kt[1]}">${kt[0]}</span>` : `<span class="tag ${t.category ? 'dim' : ''}">${C.esc(t.category ? k.title : 'To check')}</span>`}${t.tags.map(g => `<span class="fin-htag">#${C.esc(g)}</span>`).join('')}${t.viaWrapper ? '<span class="muted">via card wrapper</span>' : ''}${t.label ? `<span class="muted">${C.esc(t.shop)}</span>` : ''}${t.receipt ? `<span class="fin-rmark" title="Has a receipt">${C.icon('receipt')}</span>` : ''}${(t.items?.length ? t.items : t.receipt?.items || []).length ? `<span class="muted">${C.esc((t.items?.length ? t.items : t.receipt.items.map(i => i.name)).slice(0, 2).join(', '))}</span>` : t.note && !t.label ? `<span class="muted">“${C.esc(t.note.slice(0, 40))}”</span>` : ''}${t.time ? `<span class="muted">${C.esc(t.time)}</span>` : ''}</span></span>
      <span class="a ${t.amount > 0 ? 'in' : ''} ${['transfer', 'saving'].includes(t.kind) ? 'ns' : ''}">${C.esc(money(t.amount, t.currency, { sign: true }))}${foreign ? `<small>≈ ${C.esc(money(t.amountHome, S.ov.homeCurrency))}</small>` : ''}</span></button>`;
}
// ---------- Spending on a wide screen ----------
// A filter rail (categories with this pay period's totals, tags with counts, accounts), the lines as a table you can
// tick, and the open line in a pane beside it instead of a dialog. Keys: ↓/↑ (or j/k) move, x ticks, c and t jump to
// category and tags, Enter saves and moves on, Esc leaves a field.
let spSel = null; const spTicks = new Set(); let spItems = [];
function spendWideHTML({ r, tg, ac, srcs, SRC_T, cur, byDay, reviewHTML }) {
    const spentBy = new Map((S.ov.categories || []).map(c => [c.category || '', c.spent]));
    const cats = S.cats.filter(c => !['income', 'money-in', 'transfer'].includes(c.id)).map(c => ({ ...c, spent: spentBy.get(c.id) || 0 })).sort((a, b) => b.spent - a.spent || a.title.localeCompare(b.title));
    const used = cats.filter(c => c.spent > 0 || S.cat === c.id), rest = cats.filter(c => !(c.spent > 0 || S.cat === c.id));
    const fi = (key, label, right, on, dot = '') => `<button class="fin-fi ${on ? 'on' : ''}" data-chip="${C.esc(key)}">${dot ? `<i style="background:${dot}"></i>` : '<i></i>'}<span>${C.esc(label)}</span><b>${right}</b></button>`;
    const catRow = (c, i) => fi(c.id, c.title, c.spent ? C.esc(money(c.spent, cur, { whole: true })) : '', S.cat === c.id, i < DONUT_C.length - 1 ? DONUT_C[i] : '');
    const ticked = r.items.filter(t => spTicks.has(t.id));
    return `<div class="fin-swc"><div class="fin-sw">
      <nav class="fin-rail" aria-label="Filters">
        <form class="fin-search" id="fin-q">${C.icon('search')}<input name="q" value="${C.esc(S.q)}" placeholder="Search lines" autocomplete="off"></form>
        <h4>Show</h4>
        ${fi('', 'Everything', '', !S.cat && !S.tag && !S.check)}
        ${fi('!check', 'To check', S.ov.toCheck ? String(S.ov.toCheck) : '', !!S.check, S.ov.toCheck ? '#f0a640' : '')}
        <h4>Categories <span>this pay period</span></h4>
        ${used.map(catRow).join('')}
        ${rest.length ? `<details class="fin-more"><summary>${rest.length} more</summary>${rest.map(c => fi(c.id, c.title, '', false)).join('')}</details>` : ''}
        ${tg.tags.length ? `<h4>Tags</h4><button class="fin-fi fin-tctog" data-tctog aria-pressed="${tcOpen()}"><i></i><span>${tcOpen() ? 'Hide the cloud' : 'Show as a cloud'}</span><b></b></button>${tg.tags.slice(0, 14).map(t => fi(`#${t.tag}`, `#${t.tag}`, String(t.count), S.tag === t.tag)).join('')}` : ''}
        <h4>Account</h4>
        <div class="fin-filters col"><select data-facc><option value="">All accounts</option>${ac.accounts.map(a => `<option value="${a.id}" ${S.acc === a.id ? 'selected' : ''}>${C.esc(a.name)}</option>`).join('')}</select>${srcs.length > 1 ? `<select data-fsrc><option value="">From anywhere</option>${srcs.map(x => `<option value="${x}" ${S.src === x ? 'selected' : ''}>${C.esc(SRC_T[x] || x)}</option>`).join('')}</select>` : ''}</div>
      </nav>
      <div class="fin-swmain">
        ${tg.tags.length && tcOpen() ? '<div class="fin-card fin-tc wide" data-tc></div>' : ''}
        ${reviewHTML}
        <div class="fin-tbl">
          ${ticked.length ? `<div class="fin-bulk"><b>${ticked.length} ticked</b><span class="muted">${C.esc(money(ticked.reduce((s, t) => s + t.amountHome, 0), cur, { sign: true }))}</span><span class="sp"></span>
            <select data-bcat aria-label="Set a category on the ticked lines"><option value="">Set category…</option>${S.cats.map(c => `<option value="${c.id}">${C.esc(c.title)}</option>`).join('')}</select>
            <select data-btag aria-label="Add a tag to the ticked lines"><option value="">Add a tag…</option>${tg.tags.map(t => `<option value="${C.esc(t.tag)}">#${C.esc(t.tag)} (${t.count})</option>`).join('')}<option value="__new">A new tag…</option></select><button class="text-btn small" data-bclear>Clear</button></div>` : ''}
          <div class="fin-tr hd"><span><input type="checkbox" data-tickall aria-label="Tick every line on this page" ${r.items.length && ticked.length === r.items.length ? 'checked' : ''}></span><span>Time</span><span></span><span>Shop</span><span>Category</span><span class="tg">Tags · note</span><span class="a">Amount</span></div>
          ${[...byDay].map(([d, items]) => `<div class="fin-tr day"><span>${C.esc(fmtDay(d))}<button class="fin-dayask" data-dayask="${C.esc(d)}" aria-label="Talk to Finance about ${C.esc(fmtDay(d))}" title="Talk about this day">${C.icon('chat')}</button></span><span>${C.esc(money(items.filter(t => t.kind === 'spend').reduce((s, t) => s + t.amountHome, 0), cur))}</span></div>
            ${items.map(t => { const k = catOf(t.category); const kt = KIND_TAG[t.kind]; return `<div class="fin-tr ln ${t.category || kt ? '' : 'chk'} ${spSel === t.id ? 'sel' : ''} ${chatHl.has(t.id) ? 'hl' : ''}" data-tx="${C.esc(t.id)}" role="row" aria-selected="${spSel === t.id}">
              <span><input type="checkbox" data-tick="${C.esc(t.id)}" aria-label="Tick ${C.esc(t.name)}" ${spTicks.has(t.id) ? 'checked' : ''}></span>
              <span class="dim">${C.esc(t.time || '')}</span>
              <span class="ico ${t.logo ? 'has-logo' : ''}">${C.icon(t.category ? k.icon : 'info')}${t.logo ? `<img src="/api/finance/logo/${C.esc(t.logo)}" alt="" loading="lazy" decoding="async">` : ''}</span>
              <span class="nm"><b>${C.esc(t.name)}</b>${t.receipt ? `<span class="fin-rmark" title="Has a receipt">${C.icon('receipt')}</span>` : ''}${t.viaWrapper ? `<em>${C.esc(t.viaWrapper)}</em>` : ''}</span>
              <span class="ct ${t.category || kt ? '' : 'q'}">${C.esc(kt ? kt[0] : t.category ? k.title : 'To check')}</span>
              <span class="tg">${t.tags.map(g => `#${C.esc(g)}`).join(' ')}${t.label && t.label !== t.name ? `${t.tags.length ? ' · ' : ''}${C.esc(t.label)}` : t.note ? `${t.tags.length ? ' · ' : ''}${C.esc(t.note)}` : ''}</span>
              <span class="a ${t.amount > 0 ? 'in' : ''} ${['transfer', 'saving'].includes(t.kind) ? 'ns' : ''}">${C.esc(money(t.amount, t.currency, { sign: true }))}</span></div>`; }).join('')}`).join('') || '<p class="muted fin-none">Nothing here.</p>'}
        </div>
        <div class="fin-sum muted small">${r.total} line${r.total === 1 ? '' : 's'}${r.spent ? ` · spent ${C.esc(money(-r.spent, cur))}` : ''}</div>
        ${r.pages > 1 ? `<div class="fin-pager">${S.page > 0 ? '<button class="btn" data-pg="-1">Newer</button>' : ''}<span class="muted small">Page ${r.page + 1} of ${r.pages}</span>${S.page + 1 < r.pages ? '<button class="btn" data-pg="1">Older</button>' : ''}</div>` : ''}
      </div>
      <aside class="fin-pane" data-pane aria-live="polite"></aside>
    </div></div>`;
}
function wireSpendWide(el, r) {
    spKeys();
    spItems = r.items;
    for (const id of [...spTicks]) if (!r.items.some(t => t.id === id)) spTicks.delete(id);
    if (spSel && !r.items.some(t => t.id === spSel)) spSel = null;
    if (!spSel && r.items.length) spSel = (r.items.find(t => !t.category && !KIND_TAG[t.kind]) || r.items[0]).id;
    const re = () => renderSpending(el).catch(e => C.toast(e.message, true));
    el.querySelector('[data-tctog]')?.addEventListener('click', () => { localStorage.setItem(TC_OPEN, tcOpen() ? '0' : '1'); re(); });
    const tc = el.querySelector('[data-tc]');
    if (tc) tagCloud(tc, { wide: true, onPick: g => { S.tag = g; S.cat = ''; S.check = false; S.q = ''; S.page = 0; S.chatLines = ''; re(); } }).catch(() => {});
    el.querySelectorAll('.fin-tr.ln').forEach(row => row.addEventListener('click', e => { if (e.target.closest('input')) return; spSelect(el, row.dataset.tx); }));
    el.querySelectorAll('[data-tick]').forEach(b => b.onchange = () => { if (b.checked) spTicks.add(b.dataset.tick); else spTicks.delete(b.dataset.tick); re(); });
    el.querySelector('[data-tickall]')?.addEventListener('change', e => { for (const t of r.items) { if (e.target.checked) spTicks.add(t.id); else spTicks.delete(t.id); } re(); });
    el.querySelector('[data-bclear]')?.addEventListener('click', () => { spTicks.clear(); re(); });
    el.querySelector('[data-bcat]')?.addEventListener('change', async e => {
        const cat = e.target.value; if (!cat) return;
        try { const ids = [...spTicks]; for (const id of ids) await C.api(`/api/finance/tx/${id}/category`, { method: 'POST', body: { category: cat } }); C.toast(`${ids.length} line${ids.length === 1 ? '' : 's'} put in ${catOf(cat).title}.`); spTicks.clear(); lastWrite = Date.now(); await load(); } catch (err) { C.toast(err.message, true); }
    });
    el.querySelector('[data-btag]')?.addEventListener('change', async e => {
        const v = e.target.value; if (!v) return;
        const g = (v === '__new' ? (await ask('Add a new tag to the ticked lines', 'Tag', '') || '') : v).trim().replace(/^#/, ''); if (!g) { e.target.value = ''; return; }
        try { const ids = [...spTicks]; for (const id of ids) { const t = r.items.find(x => x.id === id); const tags = [...new Set([...(t?.tags || []), g])].map(x => '#' + x).join(' '); await C.api(`/api/finance/tx/${id}/tags`, { method: 'POST', body: { tags } }); } C.toast(`Tagged ${ids.length} line${ids.length === 1 ? '' : 's'} #${g}.`); spTicks.clear(); lastWrite = Date.now(); await load(); } catch (err) { C.toast(err.message, true); }
    });
    if (spSel) spSelect(el, spSel, { scroll: false });
    else el.querySelector('[data-pane]').innerHTML = '<p class="muted small" style="margin:4px">Click a line to see it here.</p>';
}
async function spSelect(el, id, { scroll = true, focus = '' } = {}) {
    spSel = id;
    el.querySelectorAll('.fin-tr.ln').forEach(row => { const on = row.dataset.tx === id; row.classList.toggle('sel', on); row.setAttribute('aria-selected', String(on)); if (on && scroll) row.scrollIntoView({ block: 'nearest' }); });
    const pane = el.querySelector('[data-pane]'); if (!pane) return;
    const t = await C.api(`/api/finance/tx/${id}`).catch(() => null);
    if (!t || spSel !== id) return;
    const checks = spItems.filter(x => !x.category && !KIND_TAG[x.kind]); const ci = checks.findIndex(x => x.id === id);
    pane.innerHTML = `<div class="fin-card">${ci >= 0 ? `<div class="small dim">${ci + 1} of ${checks.length} to check on this page</div>` : ''}<h3>${C.esc(t.name)}</h3>${txFieldsHTML(t)}
      <div class="fin-pbtns"><button class="btn primary" data-psave>Save and next</button><button class="btn" data-ptalk>${C.icon('chat')}Ask about it</button></div>
      <div class="fin-keys"><span><kbd>↓</kbd> next</span><span><kbd>c</kbd> category</span><span><kbd>t</kbd> tags</span><span><kbd>x</kbd> tick</span><span><kbd>Enter</kbd> save</span></div></div>`;
    wireTagSuggest(pane); wireReceipt(pane, t);
    const catSel = C.$('[name=cat]', pane);
    catSel.addEventListener('change', async () => { if (catSel.value !== '__new') return; const c = await newCategoryDialog(); await spSelect(el, id, { scroll: false }); const s2 = C.$('[name=cat]', el.querySelector('[data-pane]')); if (c?.id && s2) s2.value = c.id; });
    C.$('[data-ptalk]', pane).onclick = () => openChatSheet(`About ${t.name} on ${fmtDay(t.date)} (${t.date}${t.time ? ` ${t.time}` : ''}, ${money(t.amount, t.currency)}): `);
    C.$('[data-psave]', pane).onclick = () => spSave(el, t);
    pane.querySelectorAll('input:not([type=checkbox])').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); spSave(el, t); } else if (e.key === 'Escape') { e.stopPropagation(); i.blur(); } }));
    if (focus) C.$(focus, pane)?.focus();
}
async function spSave(el, t) {
    const ids = spItems.map(x => x.id); const next = ids[ids.indexOf(t.id) + 1] || null;
    try { if (!(await saveTxFields(t, el.querySelector('[data-pane]')))) return; spSel = next || t.id; await load(); } catch (e) { C.toast(e.message, true); }
}
// Keys in Finance (any screen with a keyboard); ignored while typing or with a dialog open. The wide Spending table
// adds its own: ↓/↑ (j/k), x, c, t and Enter.
let spKeysOn = false;
function spKeys() {
    if (spKeysOn) return; spKeysOn = true;
    document.addEventListener('keydown', e => {
        const body = document.getElementById('fin-body');
        if (!body || body.closest('[hidden]') || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.target.closest?.('input, select, textarea, [contenteditable]') || document.querySelector('#dialog:not([hidden])')) return;
        // Anywhere in Finance: / search, 1–9 and 0 the tabs, a the chat.
        if (e.key === '/') { e.preventDefault(); if (S.tab === 'spending') body.querySelector('#fin-q input')?.focus(); else load('spending').then(() => body.querySelector('#fin-q input')?.focus()).catch(() => {}); return; }
        if (/^[0-9]$/.test(e.key)) { const b = document.querySelectorAll('#fin-seg [data-ft]')[e.key === '0' ? 9 : Number(e.key) - 1]; if (b) { e.preventDefault(); b.click(); } return; }
        if (e.key === 'a') { e.preventDefault(); document.getElementById('fin-ask')?.click(); return; }
        if (S.tab !== 'spending' || !body.querySelector('.fin-sw')) return;
        const pane = body.querySelector('[data-pane]');
        if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); spMove(1); }
        else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); spMove(-1); }
        else if (e.key === 'x' && spSel) { e.preventDefault(); const b = body.querySelector(`[data-tick="${spSel}"]`); if (b) { b.checked = !b.checked; b.dispatchEvent(new Event('change')); } }
        else if (e.key === 'c') { e.preventDefault(); pane?.querySelector('[name=cat]')?.focus(); }
        else if (e.key === 't') { e.preventDefault(); pane?.querySelector('[name=tags]')?.focus(); }
        else if (e.key === 'Enter' && spSel) { e.preventDefault(); pane?.querySelector('[data-psave]')?.click(); }
    });
}
function spMove(d) {
    const el = document.getElementById('fin-body'); const ids = spItems.map(x => x.id); if (!ids.length) return;
    const i = ids.indexOf(spSel); spSelect(el, ids[Math.min(ids.length - 1, Math.max(0, (i < 0 ? 0 : i + d)))]);
}
async function openTx(id, preset = null) {
    const t = await C.api(`/api/finance/tx/${id}`);
    const { panel, close } = C.openDialog(`<h2>${C.esc(t.name)}</h2>${txFieldsHTML(t)}
      <div class="buttons"><button data-talk>${C.icon('chat')}Talk about it</button><button data-close>Cancel</button><button class="primary" data-save>Save</button></div>`, { size: 'small' });
    wireTagSuggest(panel); wireReceipt(panel, t);
    C.$('[data-talk]', panel).onclick = () => openChatSheet(`About ${t.name} on ${fmtDay(t.date)} (${t.date}${t.time ? ` ${t.time}` : ''}, ${money(t.amount, t.currency)}): `);
    const catSel = C.$('[name=cat]', panel);
    if (preset && [...catSel.options].some(o => o.value === preset)) catSel.value = preset;
    catSel.addEventListener('change', async () => { if (catSel.value !== '__new') return; const c = await newCategoryDialog(); openTx(id, c?.id || t.category); });
    C.$('[data-save]', panel).onclick = async () => { try { if (await saveTxFields(t, panel)) { close(); await load(); } } catch (e) { C.toast(e.message, true); } };
}
// A line's details and the fields to change it: the dialog on a phone, the pane beside the table on a wide screen.
// The tags field: typing (or just focusing it) opens a dropdown of their tags, most used first, narrowed to what is
// being typed; ↑/↓ and Enter or a tap add one; the last row adds a new tag. Attached before the pane's own keys, so
// Enter picks from the list instead of saving while the list is open.
function wireTagSuggest(root) {
    const inp = root.querySelector('input[name=tags]'), box = root.querySelector('[data-tsug]'); if (!inp || !box) return;
    let list = [], act = -1, opts = [];
    fget('/api/finance/tags').then(r => { list = r.tags || []; if (document.activeElement === inp) show(); }).catch(() => {});
    const last = () => (inp.value.match(/[^\s,]*$/) || [''])[0].replace(/^#/, '').toLowerCase();
    const hide = () => { box.hidden = true; act = -1; inp.setAttribute('aria-expanded', 'false'); };
    function show() {
        const q = last(); const have = new Set(inp.value.slice(0, inp.value.length - (inp.value.match(/[^\s,]*$/) || [''])[0].length).split(/[\s,]+/).map(w => w.replace(/^#/, '').toLowerCase()).filter(Boolean));
        const hits = list.filter(t => !have.has(t.tag) && (!q || t.tag.includes(q))).sort((a, b) => (q ? (b.tag.startsWith(q) - a.tag.startsWith(q)) : 0) || b.count - a.count).slice(0, 8);
        const fresh = q && /^[a-z0-9-]+$/.test(q) && !list.some(t => t.tag === q) ? q : '';
        opts = [...hits.map(t => t.tag), ...(fresh ? [fresh] : [])];
        if (!opts.length) return hide();
        if (act >= opts.length) act = opts.length - 1;
        box.innerHTML = hits.map((t, i) => `<button type="button" role="option" class="${i === act ? 'on' : ''}" data-tsg="${C.esc(t.tag)}" aria-selected="${i === act}"><span>#${C.esc(t.tag)}</span><em>${t.count}</em></button>`).join('')
          + (fresh ? `<button type="button" role="option" class="new ${act === hits.length ? 'on' : ''}" data-tsg="${C.esc(fresh)}">Add <b>#${C.esc(fresh)}</b> as a new tag</button>` : '');
        box.hidden = false; inp.setAttribute('aria-expanded', 'true');
        box.querySelectorAll('[data-tsg]').forEach(b => b.addEventListener('mousedown', e => { e.preventDefault(); pick(b.dataset.tsg); }));
    }
    const pick = g => { const part = (inp.value.match(/[^\s,]*$/) || [''])[0]; inp.value = `${inp.value.slice(0, inp.value.length - part.length)}#${g} `.replace(/^\s+/, ''); act = -1; inp.focus(); show(); };
    inp.addEventListener('focus', show); inp.addEventListener('input', () => { act = -1; show(); });
    inp.addEventListener('blur', () => setTimeout(hide, 150));
    inp.addEventListener('keydown', e => {
        if (box.hidden) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); act = (act + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length; show(); }
        else if (e.key === 'Enter' && act >= 0) { e.preventDefault(); e.stopImmediatePropagation(); pick(opts[act]); }
        else if (e.key === 'Escape') { e.stopImmediatePropagation(); hide(); }
    });
}
// ---------- receipts on a line ----------
// A photo of a receipt (taken or chosen), shrunk and re-encoded here first: at most 2000px on its long side, as a
// JPEG, which also drops its location and other photo data. Finance's receipt reader reads it in the background; the
// section checks back every few seconds while it is open. Read receipts list their items with prices, check the total
// against the line, and can count the line in each of its items' categories (a split).
const RC_COLS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
async function shrinkPhoto(file) {
    if (file.type && !/^image\//.test(file.type)) throw new Error('Choose a photo or a screenshot.');
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch { src = await new Promise((ok, no) => { const u = URL.createObjectURL(file); const i = new Image(); i.onload = () => { URL.revokeObjectURL(u); ok(i); }; i.onerror = () => { URL.revokeObjectURL(u); no(new Error('This browser cannot open that photo. Try a JPEG or a screenshot.')); }; i.src = u; }); }
    const s = Math.min(1, 2000 / Math.max(src.width, src.height));
    const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(src.width * s)); cv.height = Math.max(1, Math.round(src.height * s));
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(src, 0, 0, cv.width, cv.height); src.close?.();
    let q = 0.85, blob = null;
    do { blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', q)); q -= 0.15; } while (blob && blob.size > 3e6 && q > 0.3);
    if (!blob) throw new Error('Could not prepare that photo.');
    return new Promise((ok, no) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1]); fr.onerror = () => no(new Error('Could not read that photo.')); fr.readAsDataURL(blob); });
}
const rcGroups = t => { const m = new Map(); for (const it of t.receipt?.items || []) { if (typeof it.price !== 'number') continue; const c = it.category || t.category || 'other'; m.set(c, (m.get(c) || 0) + it.price); } return [...m].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]); };
function receiptInner(t, edit = false) {
    const r = t.receipt; const cur = t.currency; const coarse = matchMedia('(pointer: coarse)').matches;
    const pick = `<input type="file" accept="image/*" capture="environment" data-rcam hidden><input type="file" accept="image/*" data-rfile hidden>`;
    const addBtns = coarse ? `<div class="fin-radd"><button type="button" class="btn primary" data-rpick="cam">${C.icon('camera')}Take a photo</button><button type="button" class="btn" data-rpick="file">${C.icon('image')}Choose a file</button></div>`
        : `<div class="fin-radd one"><button type="button" class="btn" data-rpick="file">${C.icon('camera')}Add a receipt photo</button><span class="muted small">or drop one here</span></div>`;
    if (!r || !r.photo) {
        const mail = r ? `<div class="fin-receipt">${C.icon('package')}<div><b>${C.esc(r.merchant)} order</b><div class="muted small">${r.items.length ? C.esc(r.items.map(i => i.name).join(', ')) : 'From an order email'}</div></div></div>` : '';
        return `<div class="fin-rlab">Receipt</div>${mail}${addBtns}<p class="muted small fin-rhint">A photo or a screenshot. Finance reads the items and their prices from it.</p>${pick}`;
    }
    const thumb = `<a class="fin-rthumb" href="/api/finance/receipts/${C.esc(r.id)}/photo" target="_blank" rel="noopener" title="View the photo"><img src="/api/finance/receipts/${C.esc(r.id)}/photo" alt="Receipt photo"></a>`;
    const links = list => `<div class="fin-rlinks">${list.map(([k, l]) => `<button type="button" class="linkish" data-ract="${k}">${l}</button>`).join('')}</div>`;
    if (r.status === 'reading') return `<div class="fin-rlab">Receipt</div><div class="fin-rc">${thumb}<div><b>Reading the receipt…</b><div class="muted small">Usually under a minute. You can close this; the items appear on the line when it's done.</div></div></div>${links([['remove', 'Remove']])}${pick}`;
    if (r.status === 'failed') return `<div class="fin-rlab">Receipt</div><div class="fin-rc">${thumb}<div><b>Finance couldn't read it</b><div class="muted small">${C.esc(r.note || 'Try a sharper photo, flat and in good light.')}</div></div></div>${links([['read', 'Read again'], ['replace', 'Replace photo'], ['remove', 'Remove']])}${pick}`;
    if (edit) {
        const opts = c => `<option value="">${C.esc(catOf(t.category).title)} (the line's)</option>${S.cats.filter(k => !['income', 'money-in', 'transfer', 'saving', 'investing'].includes(k.id)).map(k => `<option value="${k.id}" ${c === k.id ? 'selected' : ''}>${C.esc(k.title)}</option>`).join('')}`;
        const row = (it = {}) => `<div class="fin-redit-r" data-rrow><input data-rn value="${C.esc(it.name || '')}" placeholder="Item" maxlength="120" aria-label="Item"><input data-rq value="${it.qty && it.qty !== 1 ? it.qty : ''}" placeholder="Qty" inputmode="decimal" aria-label="Quantity"><input data-rp value="${typeof it.price === 'number' ? (it.price / 100).toFixed(2) : ''}" placeholder="£" inputmode="decimal" aria-label="Price"><select data-rc aria-label="Category">${opts(it.category)}</select><button type="button" class="linkish" data-rdel aria-label="Remove this item">${C.icon('x')}</button></div>`;
        return `<div class="fin-rlab">Receipt items</div><div class="fin-redit" data-rlist>${r.items.map(row).join('')}</div>
          <template data-rtpl>${row()}</template>
          <div class="fin-redit-f"><button type="button" class="linkish" data-radd>${C.icon('plus')}Add an item</button><label>Total on the receipt <input data-rtot value="${r.total ? (r.total / 100).toFixed(2) : ''}" inputmode="decimal" placeholder="£"></label></div>
          <div class="fin-rlinks"><button type="button" class="btn primary" data-rsave>Save items</button><button type="button" class="btn" data-rcancel>Cancel</button></div>`;
    }
    const paid = -t.amount; const diff = r.total - paid;
    const check = t.amount >= 0 || !r.total ? '' : Math.abs(diff) <= 1 ? '<span class="fin-rok">matches the line</span>' : `<span class="fin-rwarn">${C.esc(money(Math.abs(diff), cur))} ${diff > 0 ? 'more' : 'less'} than you paid</span>`;
    const groups = rcGroups(t); const canSplit = groups.length >= 2 && t.kind === 'spend' && t.amount < 0;
    const colOf = new Map(groups.map(([c], i) => [c, RC_COLS[Math.min(i, RC_COLS.length - 1)]]));
    return `<div class="fin-rlab">Receipt · ${r.items.length} item${r.items.length === 1 ? '' : 's'}</div>
      <div class="fin-ritems">${r.items.map(it => `<div class="fin-rit"><span>${C.esc(it.name)}${it.qty && it.qty !== 1 ? ` × ${C.esc(String(it.qty))}` : ''}</span><em>${typeof it.price === 'number' ? C.esc(money(it.price, cur)) : ''}</em>${groups.length >= 2 || it.category ? `<small>${C.esc(catOf(it.category || t.category).title)}</small>` : ''}</div>`).join('')}
        <div class="fin-rit tot"><span>Total ${check ? `· ${check}` : ''}</span><em>${C.esc(money(r.total, cur))}</em></div></div>
      ${r.note ? `<p class="muted small fin-rhint">${C.esc(r.note)}</p>` : ''}
      ${groups.length >= 2 ? `<div class="fin-rsplit" aria-hidden="true">${groups.map(([c, v]) => `<i style="flex:${v};background:${colOf.get(c)}"></i>`).join('')}</div>
        <div class="fin-rleg">${groups.map(([c, v]) => `<span><i style="background:${colOf.get(c)}"></i>${C.esc(catOf(c).title)} <b>${C.esc(money(v, cur))}</b></span>`).join('')}</div>` : ''}
      ${canSplit ? `<label class="fin-check-l fin-rsplit-l"><input type="checkbox" data-rsplit ${t.parts?.length ? 'checked' : ''}> Count each part in its own category</label>
        ${t.parts?.length ? `<p class="muted small fin-rhint">Counted as ${t.parts.slice().sort((a, b) => a.amount - b.amount).map(p => `${C.esc(catOf(p.category).title)} ${C.esc(money(-p.amount, S.ov?.homeCurrency || cur))}`).join(', ')}, shared out to what you paid.</p>` : `<p class="muted small fin-rhint">Now the whole line counts as ${C.esc(catOf(t.category).title)}.</p>`}` : ''}
      ${links([['edit', 'Edit items'], ['read', 'Read again'], ['replace', 'Replace photo'], ['remove', 'Remove']])}<div class="fin-rthumb-row">${thumb}</div>${pick}`;
}
const receiptHTML = t => `<div class="fin-rcpt" data-rcpt>${receiptInner(t)}</div>`;
function wireReceipt(root, t) {
    const box = root.querySelector('[data-rcpt]'); if (!box) return;
    let cur = t, editing = false, timer = null, armed = false;
    const render = () => { box.innerHTML = receiptInner(cur, editing); bind(); poll(); };
    const run = async (fn, busy) => { if (busy) box.innerHTML = `<div class="fin-rlab">Receipt</div><p class="muted small">${busy}</p>`; try { const n = await fn(); if (n?.id) cur = n; } catch (e) { C.toast(e.message, true); } render(); };
    const upload = file => file && run(async () => C.api(`/api/finance/tx/${cur.id}/receipt`, { method: 'POST', body: { data: await shrinkPhoto(file) } }), 'Sending the photo…');
    function poll() {
        clearTimeout(timer); if (cur.receipt?.status !== 'reading') return;
        timer = setTimeout(async () => { if (!box.isConnected) return; const n = await C.api(`/api/finance/tx/${cur.id}`).catch(() => null); if (!box.isConnected) return; if (n && n.receipt?.status !== 'reading' && !editing) { cur = n; render(); } else poll(); }, 4000);
    }
    function bind() {
        box.querySelectorAll('[data-rpick]').forEach(b => b.onclick = () => box.querySelector(b.dataset.rpick === 'cam' ? '[data-rcam]' : '[data-rfile]')?.click());
        box.querySelectorAll('[data-rcam],[data-rfile]').forEach(i => i.onchange = () => upload(i.files?.[0]));
        box.querySelector('[data-rsplit]')?.addEventListener('change', e => run(() => C.api(`/api/finance/tx/${cur.id}/split`, { method: 'POST', body: { on: e.target.checked } })));
        const rid = cur.receipt?.id;
        box.querySelectorAll('[data-ract]').forEach(b => b.onclick = () => {
            const a = b.dataset.ract;
            if (a === 'edit') { editing = true; render(); box.querySelector('[data-rn]')?.focus(); }
            else if (a === 'replace') box.querySelector('[data-rfile]')?.click();
            else if (a === 'read') run(() => C.api(`/api/finance/receipts/${rid}/read`, { method: 'POST', body: {} }));
            else if (a === 'remove') { if (!armed) { armed = true; b.textContent = 'Tap again to remove'; setTimeout(() => { armed = false; if (b.isConnected) b.textContent = 'Remove'; }, 4000); return; } armed = false; run(() => C.api(`/api/finance/receipts/${rid}/delete`, { method: 'POST', body: {} })); }
        });
        const list = box.querySelector('[data-rlist]');
        if (list) {
            const wireRow = r => { r.querySelector('[data-rdel]').onclick = () => r.remove(); };
            list.querySelectorAll('[data-rrow]').forEach(wireRow);
            box.querySelector('[data-radd]').onclick = () => { list.insertAdjacentHTML('beforeend', box.querySelector('[data-rtpl]').innerHTML); const r = list.lastElementChild; wireRow(r); r.querySelector('[data-rn]').focus(); };
            box.querySelector('[data-rcancel]').onclick = () => { editing = false; render(); };
            const pence = v => { const n = parseFloat(String(v).replace(/[£,\s]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : undefined; };
            box.querySelector('[data-rsave]').onclick = () => {
                const items = [...list.querySelectorAll('[data-rrow]')].map(r => ({ name: r.querySelector('[data-rn]').value.trim(), qty: parseFloat(r.querySelector('[data-rq]').value) || undefined, price: pence(r.querySelector('[data-rp]').value), category: r.querySelector('[data-rc]').value || undefined })).filter(x => x.name);
                if (!items.length) return C.toast('Add at least one item, or remove the receipt.', true);
                editing = false; run(() => C.api(`/api/finance/receipts/${rid}/items`, { method: 'POST', body: { items, total: pence(box.querySelector('[data-rtot]').value) } }));
            };
            box.querySelectorAll('input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); } }));
        }
    }
    // Drop a photo onto the line's panel (wide screens).
    root.addEventListener('dragover', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); box.classList.add('drop'); } });
    root.addEventListener('dragleave', e => { if (!root.contains(e.relatedTarget)) box.classList.remove('drop'); });
    root.addEventListener('drop', e => { const f = e.dataTransfer?.files?.[0]; box.classList.remove('drop'); if (!f) return; e.preventDefault(); upload(f); });
    bind(); poll();
}
function txFieldsHTML(t) {
    return `<p class="muted small">${C.esc(fmtDay(t.date))}${t.time ? ` ${C.esc(t.time)}` : ''} · ${C.esc(money(t.amount, t.currency, { sign: true }))}<br>${C.esc(t.raw)}</p>
      ${receiptHTML(t)}
      <label class="fin-field">Category<select name="cat">${S.cats.map(c => `<option value="${c.id}" ${t.category === c.id ? 'selected' : ''}>${C.esc(c.title)}</option>`).join('')}${t.category ? '' : '<option value="" selected>To check</option>'}<option value="__new">＋ New category…</option></select></label>
      ${t.amount > 0 && t.kind !== 'income' && t.kind !== 'transfer' ? `<p class="muted small fin-backhint">Money in. Pick what it came back for (a refund, a friend paying their share) and it comes off that spending; pick Saving if it came out of your savings, and it comes off what you've saved. Money in leaves both alone.${t.kind === 'spend' ? ' <b>Now: comes off ' + C.esc(catOf(t.category).title) + '.</b>' : t.kind === 'saving' ? ' <b>Now: comes off saving.</b>' : ''}</p>` : ''}
      <label class="fin-check-l"><input type="checkbox" name="always" ${t.amount > 0 ? '' : 'checked'}> Always put ${C.esc(t.name)} here</label>
      <div class="fin-tagwrap"><label class="fin-field">Tags<input name="tags" value="${C.esc(t.tags.map(g => '#' + g).join(' '))}" placeholder="#with-sam #birthday" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false"></label><div class="fin-tsug" data-tsug role="listbox" hidden></div></div>
      ${S.settings?.logos === false ? '' : `<label class="fin-field">Shop's website <span class="muted small" style="text-transform:none;letter-spacing:0">${t.siteBy === 'agent' ? 'Found by the shop lookup; for its logo' : t.siteBy === 'list' ? 'A well-known shop; for its logo' : t.siteBy === 'you' && !t.site ? 'No logo for this shop' : 'For its logo, on every line from this shop'}</span><input name="site" value="${C.esc(t.site || '')}" placeholder="e.g. example.co.uk" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" maxlength="80"></label>`}
      <label class="fin-field">What was it? <span class="muted small" style="text-transform:none;letter-spacing:0">A few words; Finance writes it up</span><input name="note" value="${C.esc(t.note || '')}" maxlength="300" placeholder="e.g. flowers for mum's birthday, 2 pints with Sam"></label>
      ${t.label ? `<p class="muted small" style="margin:-4px 2px 10px">Written up as <b>${C.esc(t.label)}</b>${t.items?.length ? `: ${C.esc(t.items.join(', '))}` : ''}</p>` : ''}
`;
}
// Saves what changed in a line's fields; false when there is nothing to save yet (a new category being made).
async function saveTxFields(t, root) {
    const id = t.id;
    const cat = C.$('[name=cat]', root).value; const always = C.$('[name=always]', root).checked;
    if (cat === '__new') return false;
    if (cat && cat !== t.category) { if (always) await C.api('/api/finance/merchant', { method: 'POST', body: { merchant: t.merchant, category: cat } }); await C.api(`/api/finance/tx/${id}/category`, { method: 'POST', body: { category: cat } }); }
    const tagsNow = C.$('[name=tags]', root).value;
    if (tagsNow.trim() !== t.tags.map(g => '#' + g).join(' ')) await C.api(`/api/finance/tx/${id}/tags`, { method: 'POST', body: { tags: tagsNow } });
    const siteIn = C.$('[name=site]', root); if (siteIn && siteIn.value.trim() !== (t.site || '')) await C.api('/api/finance/merchant/site', { method: 'POST', body: { merchant: t.merchant, site: siteIn.value.trim() } });
    const words = (C.$('[name=note]', root).value || '').trim();
    if (words !== (t.note || '')) { if (words) { await C.api(`/api/finance/tx/${id}/describe`, { method: 'POST', body: { words } }); C.toast('Saved. Finance writes it up in a minute or two.'); } else await C.api(`/api/finance/tx/${id}/note`, { method: 'POST', body: { note: '' } }); }
    lastWrite = Date.now();
    return true;
}

// ---------- live sources ----------
function sourcesCard(src) {
    const st = src.starling || {};
    if (!st.connected) return `<div class="fin-card fin-src"><div class="fin-row-h"><b>Starling Bank</b><span class="tag dim">not connected</span></div>
      <p class="muted small">Live: payments arrive in seconds. In Starling's Developer Portal, Personal Access: link your account and create a token with only the read scopes (account:read, balance:read, transaction:read, space:read). Finance never moves money.</p>
      <button class="btn primary-ish" data-st-connect>${C.icon('link')}Connect Starling</button></div>`;
    const filling = Object.values(st.backfill || {}).some(b => !b.done);
    return `<div class="fin-card fin-src"><div class="fin-row-h"><b>Starling Bank</b><span class="tag ${st.error ? 'flare' : 'kelp'}">${st.error ? 'needs a look' : 'connected'}</span></div>
      <p class="muted small">${st.lastSync ? `Checked ${C.esc(agoT(st.lastSync))}` : 'Not checked yet'}${filling ? ' · loading history…' : ''} · ${st.usedToday} of Starling's 1000 calls today${st.lastHook ? ` · last live payment ${C.esc(agoT(st.lastHook))}` : ''}</p>
      ${st.error ? `<p class="fin-warn small">${C.esc(st.error)}</p>` : ''}
      <div class="fin-hook ${st.webhook ? 'on' : ''}"><b>${st.webhook ? 'Live updates on' : 'Live updates off'}</b><span class="muted small">${st.webhook ? 'Starling sends each payment here, signed; anything unsigned is refused.' : `In the Developer Portal, Personal Access V2 Webhooks: create one with payload URL <code>${C.esc(src.hookUrl)}</code> and the feed item event, then paste its public key here.`}</span></div>
      <div class="fin-acts fin-srcacts"><button class="btn" data-st-sync>${C.icon('refresh')}Check now</button><button class="text-btn small" data-st-key>${st.webhook ? 'Webhook key' : 'Add webhook key'}</button><span class="sp"></span><button class="text-btn small danger" data-st-off>Disconnect</button></div></div>`;
}
function wireSources(el, src) {
    el.querySelector('[data-st-connect]')?.addEventListener('click', () => {
        const { panel, close } = C.openDialog(`<h2>${C.icon('link')}Connect Starling</h2>
          <label class="fin-field">Personal access token<input name="tok" type="password" autocomplete="off" spellcheck="false"></label>
          <p class="muted small">Kept encrypted on this box and used only by PlatOpypus itself, never in a shell or an agent's reach.</p>
          <label class="fin-field">History to load<select name="yrs"><option value="1">1 year</option><option value="2" selected>2 years</option><option value="3">3 years</option></select></label>
          <div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>Connect</button></div>`, { size: 'small' });
        C.$('[data-ok]', panel).onclick = async () => { const b = C.$('[data-ok]', panel); b.disabled = true; try { await C.api('/api/finance/sources/starling', { method: 'POST', body: { token: C.$('[name=tok]', panel).value, years: Number(C.$('[name=yrs]', panel).value) } }); close(); C.toast('Connected. History is loading in the background.'); await load('accounts'); } catch (e) { b.disabled = false; C.toast(e.message, true); } };
    });
    el.querySelector('[data-st-key]')?.addEventListener('click', () => {
        const { panel, close } = C.openDialog(`<h2>Starling webhook key</h2><p class="muted small">Payload URL to give Starling: <code>${C.esc(src.hookUrl)}</code> (event: feed item).</p>
          <label class="fin-field">Public key from the webhook<textarea name="pk" rows="5" spellcheck="false" placeholder="MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIB…"></textarea></label>
          <div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>Save</button></div>`, { size: 'small' });
        C.$('[data-ok]', panel).onclick = async () => { try { await C.api('/api/finance/sources/starling/webhook-key', { method: 'POST', body: { publicKey: C.$('[name=pk]', panel).value } }); close(); await load('accounts'); } catch (e) { C.toast(e.message, true); } };
    });
    el.querySelector('[data-st-sync]')?.addEventListener('click', async e => { const btn = e.currentTarget; btn.disabled = true; try { const r = await C.api('/api/finance/sources/starling/sync', { method: 'POST', body: {} }); C.toast(r.error ? r.error : `${r.added} new, ${r.updated} updated`, !!r.error); await load('accounts'); } catch (err) { C.toast(err.message, true); } finally { btn.disabled = false; } });
    el.querySelector('[data-st-off]')?.addEventListener('click', async () => { if (!(await C.confirmDialog({ title: 'Disconnect Starling?', text: 'The token and webhook key are deleted from this box. Lines already loaded stay. Revoke the token in Starling\'s portal too.', action: 'Disconnect' }))) return; try { await C.api('/api/finance/sources/starling/disconnect', { method: 'POST', body: { confirm: true } }); await load('accounts'); } catch (e) { C.toast(e.message, true); } });
}

// ---------- Monzo ----------
function monzoCard(src) {
    const m = src.monzo || {}; const redirect = `${location.origin}/oauth/finance-monzo`;
    if (!m.connected) return `<div class="fin-card fin-src"><div class="fin-row-h"><b>Monzo</b><span class="tag ${m.status === 'signin' ? 'brass' : 'dim'}">${m.status === 'signin' ? 'signing in' : 'not connected'}</span></div>
      <p class="muted small">Live, for your own account. At developers.monzo.com make a <b>confidential</b> OAuth client with redirect URL <code data-copy>${C.esc(redirect)}</code>, then paste its ID and secret here. After Monzo's sign-in, approve the access in the Monzo app: Finance loads your full history in the first minutes after that (Monzo only allows it then).</p>
      <button class="btn primary-ish" data-mz-connect>${C.icon('link')}Connect Monzo</button></div>`;
    return `<div class="fin-card fin-src"><div class="fin-row-h"><b>Monzo</b><span class="tag ${m.error && !m.waiting ? 'flare' : m.waiting ? 'brass' : 'kelp'}">${m.waiting ? 'approve in the Monzo app' : m.error ? 'needs a look' : 'connected'}</span></div>
      <p class="muted small">${m.lastSync ? `Checked ${C.esc(agoT(m.lastSync))}` : 'Not read yet'}${m.history ? ' · full history loaded' : ''}${m.hooks ? ' · live updates on' : ''}</p>
      ${m.error ? `<p class="${m.waiting ? 'muted' : 'fin-warn'} small">${C.esc(m.error)}</p>` : ''}
      <div class="fin-acts fin-srcacts"><button class="btn" data-mz-sync>${C.icon('refresh')}Check now</button><span class="sp"></span><button class="text-btn small danger" data-mz-off>Disconnect</button></div></div>`;
}
function wireMonzo(el) {
    el.querySelectorAll('.fin-src code[data-copy]').forEach(c => { c.onclick = async () => { try { await navigator.clipboard.writeText(c.textContent); C.toast('Copied'); } catch { /* select instead */ } }; });
    el.querySelector('[data-mz-connect]')?.addEventListener('click', () => {
        const { panel } = C.openDialog(`<h2>${C.icon('link')}Connect Monzo</h2>
          <label class="fin-field">Client ID<input name="id" placeholder="oauth2client_…" autocomplete="off" spellcheck="false"></label>
          <label class="fin-field">Client secret<input name="sec" type="password" autocomplete="off" spellcheck="false"></label>
          <p class="muted small">Kept encrypted on this box. Next: Monzo's sign-in (an email link), then approve in the Monzo app.</p>
          <div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>Go to Monzo</button></div>`, { size: 'small' });
        C.$('[data-ok]', panel).onclick = async () => { try { const r = await C.api('/api/finance/sources/monzo', { method: 'POST', body: { clientId: C.$('[name=id]', panel).value, clientSecret: C.$('[name=sec]', panel).value } }); location.href = r.url; } catch (e) { C.toast(e.message, true); } };
    });
    el.querySelector('[data-mz-sync]')?.addEventListener('click', async e => { const b = e.currentTarget; b.disabled = true; try { const r = await C.api('/api/finance/sources/monzo/sync', { method: 'POST', body: {} }); C.toast(r.error || `${r.added} new, ${r.updated} updated`, !!r.error); await load('accounts'); } catch (err) { C.toast(err.message, true); } finally { b.disabled = false; } });
    el.querySelector('[data-mz-off]')?.addEventListener('click', async () => { if (!(await C.confirmDialog({ title: 'Disconnect Monzo?', text: 'Its sign-in and webhooks are removed; lines already loaded stay.', action: 'Disconnect' }))) return; try { await C.api('/api/finance/sources/monzo/disconnect', { method: 'POST', body: { confirm: true } }); await load('accounts'); } catch (e) { C.toast(e.message, true); } });
}

// ---------- bills ----------
const CAD = { monthly: 'Monthly', weekly: 'Weekly', fortnightly: 'Every 2 weeks', 'four-weekly': 'Every 4 weeks', yearly: 'Yearly' };
const MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// ---------- bills: three views (upcoming, a month, a year) and a page per bill ----------
let billView = 'upcoming', billMonth = null, billFilter = '', billYearBy = 'big', billSel = null, billOpen = null;
const MON_L = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const billIcon = b => b.logo ? `<span class="fin-blogo"><img src="/api/finance/logo/${C.esc(b.logo)}" alt="" loading="lazy">${C.icon(catOf(b.category).icon || 'clock')}</span>` : `<span class="fin-blogo ic">${C.icon(b.category ? catOf(b.category).icon : 'clock')}</span>`;
async function renderBills(el) {
    if (billOpen) return renderBill(el, billOpen);
    const cur = S.ov.homeCurrency;
    const views = `<div class="fin-views" role="tablist">${[['upcoming', 'Upcoming'], ['month', 'Month'], ['year', 'Year']].map(([k, l]) => `<button data-bv="${k}" class="${billView === k ? 'on' : ''}" role="tab" aria-selected="${billView === k}">${l}</button>`).join('')}</div>`;
    let body = '';
    if (billView === 'month') body = await billsMonthHTML(cur);
    else {
        const r = await fget('/api/finance/bills/page'); if (!r?.months) return;
        body = billView === 'year' ? billsYearHTML(r, cur) : billsUpcomingHTML(r, cur);
        // On a wide screen the month's calendar sits beside the upcoming list.
        if (billView === 'upcoming' && el.clientWidth >= 900) body = `<div class="fin-bw"><div class="fin-bwl">${body}</div><div class="fin-bwr">${await billsMonthHTML(cur)}</div></div>`;
        el._bills = r;
    }
    el.innerHTML = views + body + `<div class="fin-billfoot"><button class="text-btn small" data-bref>${C.icon('refresh')}Look for bills again</button><button class="text-btn small" data-blinks>${C.icon('external')}Find where to manage them</button></div>`;
    el.querySelector('[data-blinks]').onclick = async () => { if (!(await C.confirmDialog({ title: 'Find where to manage your bills?', text: 'An agent searches the web for the official page to manage or cancel each bill that has no link yet. It is given only the bills\' names, and keeps only links on each service\'s own website. Your email job also saves links from the services\' own emails.', action: 'Find them', danger: false }))) return; try { await C.api('/api/finance/agent/links', { method: 'POST', body: {} }); C.toast('Looking. Links appear on each bill as they are found.'); } catch (e) { C.toast(e.message, true); } };
    el.querySelectorAll('[data-bv]').forEach(b => b.onclick = () => { billView = b.dataset.bv; renderBills(el).catch(e => C.toast(e.message, true)); });
    el.querySelectorAll('[data-bill]').forEach(b => b.onclick = () => { billOpen = b.dataset.bill; renderBills(el).catch(e => C.toast(e.message, true)); window.scrollTo?.(0, 0); document.getElementById('page-finance').scrollTop = 0; });
    el.querySelectorAll('[data-bf]').forEach(b => b.onclick = () => { billFilter = b.dataset.bf; renderBills(el).catch(() => {}); });
    el.querySelectorAll('[data-by]').forEach(b => b.onclick = () => { billYearBy = b.dataset.by; renderBills(el).catch(() => {}); });
    el.querySelectorAll('[data-mm]').forEach(b => b.onclick = () => { const [y, m] = (billMonth || new Date().toISOString().slice(0, 7)).split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + Number(b.dataset.mm), 1)); billMonth = d.toISOString().slice(0, 7); billSel = null; renderBills(el).catch(() => {}); });
    el.querySelectorAll('[data-cd]').forEach(b => b.onclick = () => { billSel = b.dataset.cd; renderBills(el).catch(() => {}); });
    el.querySelector('[data-bref]').onclick = async () => { try { const x = await C.api('/api/finance/bills/refresh', { method: 'POST', body: {} }); C.toast(`${x.found} repeat payments found`); await renderBills(el); } catch (e) { C.toast(e.message, true); } };
}
function billsUpcomingHTML(r, cur) {
    const max = Math.max(1, ...r.months.map(m => m.total));
    const cats = [...new Set(r.upcoming.map(x => x.category).filter(Boolean))];
    const list = r.upcoming.filter(x => !billFilter || x.category === billFilter);
    // Group by week: this week (to Sunday), next week, then the rest of each month.
    const dOf = d => new Date(`${d}T12:00:00Z`); const today = dOf(r.day); const sun = new Date(today); sun.setUTCDate(today.getUTCDate() + ((7 - today.getUTCDay()) % 7));
    const nextSun = new Date(sun); nextSun.setUTCDate(sun.getUTCDate() + 7);
    const group = x => { const d = dOf(x.date); return d <= sun ? 'This week' : d <= nextSun ? 'Next week' : `${d.getUTCMonth() === today.getUTCMonth() ? 'Later in ' : ''}${MON_L[d.getUTCMonth()]}`; };
    const groups = []; for (const x of list) { const g = group(x); let last = groups[groups.length - 1]; if (!last || last.name !== g) groups.push(last = { name: g, items: [] }); last.items.push(x); }
    const payday = r.payday ? `${new Date(`${r.payday}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}` : null;
    const row = x => `<button class="fin-billrow" data-bill="${x.id}">${billIcon(x)}<span class="t"><span class="n">${C.esc(x.name)}${x.manage ? `<span class="fin-mk" title="Can be managed online">${C.icon('external')}</span>` : ''}${x.latest ? ' <span class="tag flare">price up</span>' : ''}${x.notice ? ' <span class="tag kelp">from a notice</span>' : ''}</span><span class="muted small">${C.esc(fmtDay(x.date))}${x.accountName ? ` · ${C.esc(x.accountName)}` : ''}${x.varies ? ' · varies' : ''}</span></span><span class="a">${x.varies && !x.latest ? `${C.esc(money(x.min, cur, { whole: true }))}–${C.esc(money(x.max, cur, { whole: true }).replace(/^[^0-9]+/, ''))}` : C.esc(money(x.amount, cur))}${x.latest ? `<small class="fin-down">was ${C.esc(money(x.was, cur, { whole: true }))}</small>` : ''}</span></button>`;
    return `<div class="fin-card fin-bhero">
        <div class="muted small">Still to go before payday${payday ? ` (${C.esc(payday)})` : ''}</div>
        <div class="fin-big">${C.esc(money(r.before, cur, { whole: true }))}${r.before ? '' : ' <small>nothing left this period</small>'}</div>
        <div class="fin-sens"><span>${C.esc(MON_L[Number(r.thisMonth.month.slice(5)) - 1])}: <b>${C.esc(money(r.thisMonth.total, cur, { whole: true }))}</b> in ${r.thisMonth.count} bill${r.thisMonth.count === 1 ? '' : 's'}</span><span>Next 60 days: <b>${C.esc(money(r.next60, cur, { whole: true }))}</b></span></div>
        <div class="fin-months">${r.months.map((m, i) => `<div class="${i === 0 ? 'now' : ''}" title="${C.esc(money(m.total, cur))}${m.note ? ` · ${C.esc(m.note)}` : ''}"><b>${C.esc(money(m.total, cur, { whole: true }))}</b><i style="height:${Math.max(4, Math.round((m.total / max) * 60))}px"></i>${MON_L[Number(m.month.slice(5)) - 1].slice(0, 3)}</div>`).join('')}</div>
        ${r.months.filter(m => m.note).length ? `<div class="muted small" style="margin-top:6px">${r.months.filter(m => m.note).map(m => `${MON_L[Number(m.month.slice(5)) - 1].slice(0, 3)}: ${C.esc(m.note)}`).join(' · ')}.</div>` : ''}
      </div>
      ${r.shortfalls.map(x => `<div class="fin-over">${C.icon('zap')}<div><b>${C.esc(x.accountName)} may be ${C.esc(money(x.short, cur, { whole: true }))} short on ${C.esc(fmtDay(x.date))}</b> when ${C.esc(x.bill)} goes out. Move money in before then.</div></div>`).join('')}
      ${cats.length > 1 ? `<div class="fin-chips"><button class="fin-chip ${billFilter ? '' : 'on'}" data-bf="">All ${r.upcoming.length}</button>${cats.map(c => `<button class="fin-chip ${billFilter === c ? 'on' : ''}" data-bf="${C.esc(c)}">${C.esc(catOf(c).title)} ${r.upcoming.filter(x => x.category === c).length}</button>`).join('')}</div>` : ''}
      ${groups.length ? `<div class="fin-card fin-billlist">${groups.map(g => `<div class="fin-wk">${C.esc(g.name)}</div>${g.items.map(row).join('')}`).join('')}</div>` : `<div class="fin-empty">${C.icon('clock')}<h3>No bills found yet</h3><p class="muted">Bills are found from payments that repeat (monthly, weekly, yearly), and from bill emails. They show up once there are three of the same.</p></div>`}
      ${r.paid.length ? `<details class="fin-card fin-paid"><summary>Paid this pay period · ${r.paid.length}</summary>${r.paid.map(x => `<button class="fin-billrow paid" data-bill="${x.id}">${billIcon(x)}<span class="t"><span class="n">${C.esc(x.name)}</span><span class="muted small">Paid around ${C.esc(fmtDay(x.date))}</span></span><span class="a">${C.esc(money(x.amount, cur))}</span></button>`).join('')}</details>` : ''}
      ${r.ended.length ? `<details class="fin-card fin-paid"><summary>Ended · ${r.ended.length}</summary>${r.ended.map(b => `<button class="fin-billrow paid" data-bill="${b.id}">${billIcon(b)}<span class="t"><span class="n">${C.esc(b.name)}</span></span><span class="a">${C.esc(money(b.amount, cur))}</span></button>`).join('')}</details>` : ''}`;
}
function billsYearHTML(r, cur) {
    const y = r.year; let list = y.bills;
    if (billYearBy === 'subs') list = list.filter(b => b.category === 'subscriptions'); else if (billYearBy === 'up') list = list.filter(b => b.change); else if (billYearBy === 'online') list = list.filter(b => b.manage);
    const max = Math.max(1, ...y.bills.map(b => b.yearly));
    return `<div class="fin-card fin-bhero"><div class="muted small">All your bills, a year</div><div class="fin-big">${C.esc(money(y.total, cur, { whole: true }))}</div>
        <div class="fin-sens"><span>Without rent: <b>${C.esc(money(y.noRent, cur, { whole: true }))}</b></span><span>Subscriptions: <b>${C.esc(money(y.subs, cur, { whole: true }))}</b></span></div></div>
      <div class="fin-chips">${[['big', 'Biggest first'], ['subs', 'Subscriptions'], ['online', 'Can manage online'], ['up', 'Price went up']].map(([k, l]) => `<button class="fin-chip ${billYearBy === k ? 'on' : ''}" data-by="${k}">${l}</button>`).join('')}</div>
      <div class="fin-card fin-billlist">${list.map(b => `<button class="fin-billrow" data-bill="${b.id}">${billIcon(b)}<span class="t"><span class="n">${C.esc(b.name)}${b.manage ? `<span class="fin-mk" title="Can be managed online">${C.icon('external')}</span>` : ''}${b.change ? ' <span class="tag flare">up</span>' : ''}</span><span class="fin-ybar"><i style="width:${Math.max(1, Math.round((b.yearly / max) * 100))}%"></i></span></span><span class="a">${C.esc(money(b.yearly, cur, { whole: true }))}<small class="muted">${C.esc(b.yearHow)}</small></span></button>`).join('') || '<p class="muted small" style="margin:4px 0">None here.</p>'}</div>
      <p class="muted small" style="margin:0 4px 12px">Each bill as a year: its amount times how often it comes, a notice's own dates (council tax), a bill that varies at its recent average.</p>`;
}
async function billsMonthHTML(cur) {
    const r = await C.api(`/api/finance/bills/month${billMonth ? `?month=${billMonth}` : ''}`); billMonth = r.month;
    const [y, m] = r.month.split('-').map(Number); const first = new Date(Date.UTC(y, m - 1, 1)); const lead = (first.getUTCDay() + 6) % 7; const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = []; for (let i = 0; i < lead; i++) cells.push('<span class="cd off"></span>');
    for (let d = 1; d <= n; d++) {
        const ds = `${r.month}-${String(d).padStart(2, '0')}`; const items = r.days[ds] || []; const tot = items.reduce((a, x) => a + x.amount, 0);
        const cls = ['cd', items.length ? 'has' : '', tot >= 10000 ? 'big' : '', items.some(x => x.change) ? 'up' : '', r.paydays.includes(ds) ? 'pay' : '', billSel === ds ? 'sel' : '', ds === r.today ? 'today' : ''].filter(Boolean).join(' ');
        cells.push(`<button class="${cls}" data-cd="${ds}" aria-label="${C.esc(fmtDay(ds))}${tot ? `: ${C.esc(money(tot, cur))}` : ''}"><span class="dn">${d}</span>${tot ? `<span class="amt">${C.esc(shortAmt(tot))}</span>` : r.paydays.includes(ds) && r.income ? `<span class="amt in">+${C.esc(shortAmt(r.income))}</span>` : ''}</button>`);
    }
    const sel = billSel ? (r.days[billSel] || []) : [];
    let line = '';
    if (r.balance && r.balance.points.length > 1) {
        const pts = r.balance.points; const vals = pts.map(p => p.value); const lo = Math.min(0, ...vals), hi = Math.max(...vals, 1); const W = 320, H = 80;
        const x = i => Math.round((i / (pts.length - 1)) * W); const yv = v => Math.round(H - 8 - ((v - lo) / (hi - lo || 1)) * (H - 16));
        const li = pts.findIndex(p => p.date === r.balance.lowest.date);
        line = `<div class="fin-card"><div class="fin-row-h"><b>${C.esc(r.balance.account)} through ${C.esc(MON_L[m - 1])}</b><span class="muted small">after bills</span></div>
          <svg viewBox="0 0 ${W} ${H + 12}" width="100%" height="${H + 12}" class="fin-balline" role="img" aria-label="Balance after bills"><line x1="0" y1="${yv(0)}" x2="${W}" y2="${yv(0)}" class="zero"/><polyline points="${pts.map((p, i) => `${x(i)},${yv(p.value)}`).join(' ')}"/><circle cx="${x(li)}" cy="${yv(r.balance.lowest.value)}" r="3.5"/><text x="${Math.min(W - 120, x(li) + 6)}" y="${Math.max(10, yv(r.balance.lowest.value) - 6)}">lowest ${C.esc(money(r.balance.lowest.value, cur, { whole: true }))} on ${C.esc(fmtDay(r.balance.lowest.date))}</text></svg>
          <div class="muted small">Bills and pay only, not day-to-day spending.</div></div>`;
    }
    return `<div class="fin-card">
        <div class="fin-mhead"><button class="icon-btn" data-mm="-1" aria-label="Previous month">${C.icon('back')}</button><div><b>${C.esc(MON_L[m - 1])} ${y}</b><div class="muted small">${r.count} bill${r.count === 1 ? '' : 's'} · <b>${C.esc(money(r.total, cur, { whole: true }))}</b>${r.paydays.length ? ` · pay on ${r.paydays.map(p => Number(p.slice(8))).join(', ')}` : ''}</div></div><button class="icon-btn" data-mm="1" aria-label="Next month">${C.icon('chevron')}</button></div>
        <div class="fin-cal">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => `<span class="wd">${d}</span>`).join('')}${cells.join('')}</div>
        <div class="fin-callegend"><span><i class="lg big"></i>£100 or more</span><span><i class="lg"></i>a bill</span><span><i class="lg pay"></i>payday</span></div>
      </div>
      ${billSel ? `<div class="fin-h2">${C.esc(new Date(`${billSel}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' }))}</div><div class="fin-card fin-billlist">${sel.length ? sel.map(x => `<button class="fin-billrow" data-bill="${x.id}">${billIcon(x)}<span class="t"><span class="n">${C.esc(x.name)}${x.change ? ' <span class="tag flare">price up</span>' : ''}</span><span class="muted small">${x.paid ? 'Paid' : 'Expected'}</span></span><span class="a">${C.esc(money(x.amount, cur))}</span></button>`).join('') : `<p class="muted small" style="margin:4px 0">No bills on this day.${r.paydays.includes(billSel) ? ' Payday.' : ''}</p>`}</div>` : ''}
      ${line}`;
}
const shortAmt = v => (v >= 100000 ? `£${(v / 100000).toFixed(1).replace(/\.0$/, '')}k` : `£${Math.round(v / 100)}`);
// One bill's own page.
async function renderBill(el, id) {
    const b = await C.api(`/api/finance/bills/${id}/detail`); const cur = S.ov.homeCurrency;
    const max = Math.max(1, ...b.months.map(x => x.amount));
    el.innerHTML = `<button class="text-btn fin-billback" data-bback>${C.icon('back')}Bills</button>
      <div class="fin-bhead">${billIcon(b)}<div><h2>${C.esc(b.name)}</h2><div class="muted small">${C.esc(b.category ? catOf(b.category).title : 'Bill')}${b.ended ? ' · ended' : ''}</div></div></div>
      <div class="fin-facts">
        <div><span class="k">Next payment</span><span class="v">${b.next ? `${C.esc(money(b.next.amount, cur))} · ${C.esc(fmtDay(b.next.date))}` : b.ended ? 'Ended' : '–'}</span></div>
        <div><span class="k">How often</span><span class="v">${C.esc(b.notice ? `${b.notice.length} payments from a notice` : `${CAD[b.cadence] || b.cadence}${b.day ? `, around the ${ordinal(b.day)}` : ''}`)}</span></div>
        <div><span class="k">From</span><span class="v">${C.esc(b.accountName || '–')}</span></div>
        <div><span class="k">A year</span><span class="v">${C.esc(money(b.yearly, cur, { whole: true }))}</span></div>
      </div>
      <div class="fin-card"><div class="fin-row-h"><b>Last 12 months</b>${b.change ? `<span class="tag flare">${b.change.to > b.change.from ? 'up' : 'down'} ${C.esc(money(Math.abs(b.change.to - b.change.from), cur, { whole: true }))}</span>` : ''}</div>
        <div class="fin-bhist">${b.months.map((x, i) => `<button data-bm="${i}" title="${C.esc(money(x.amount, cur))}"><i style="height:${x.amount ? Math.max(4, Math.round((x.amount / max) * 60)) : 2}px" class="${b.change && x.month >= b.change.since.slice(0, 7) ? 'rise' : ''}"></i><span>${MON_L[Number(x.month.slice(5)) - 1].slice(0, 1)}</span></button>`).join('')}</div>
        <div class="muted small" data-bmline>${b.change ? `${C.esc(money(b.change.from, cur))} before ${C.esc(fmtDay(b.change.since))}, ${C.esc(money(b.change.to, cur))} from then (${b.change.to > b.change.from ? '+' : ''}${Math.round(((b.change.to - b.change.from) / b.change.from) * 100)}%). ` : ''}Tap a bar for that month.</div></div>
      <div class="fin-h2 fin-row-h"><span>Payments</span>${b.count > 3 ? `<button class="text-btn small" data-blines>All ${b.count} in Spending ›</button>` : ''}</div>
      <div class="fin-card fin-list">${b.payments.slice(0, 3).map(p => `<div class="fin-coming"><span>${C.esc(fmtDay(p.date))}</span><b>${C.esc(money(p.amount, cur))}</b></div>`).join('') || '<p class="muted small" style="margin:0">None yet.</p>'}</div>
      ${b.notice ? `<div class="fin-h2">From your email</div><div class="fin-card fin-list">${b.notice.map(x => `<div class="fin-coming"><span>${C.esc(fmtDay(x.date))}</span><b>${C.esc(money(x.amount, cur))}</b></div>`).join('')}</div>` : ''}
      <div class="fin-h2">Manage</div>
      <div class="fin-card fin-manage">
        ${b.links.length ? b.links.map(l => `<div class="fin-mlink"><a href="${C.esc(l.url)}" target="_blank" rel="noopener noreferrer nofollow" referrerpolicy="no-referrer">${C.icon('external')}<span><b>${C.esc(l.title)}</b><span class="fin-host">${C.esc(l.host)}${l.url.replace(/^https:\/\/[^/]+/, '').length > 1 ? C.esc(l.url.replace(/^https:\/\/[^/]+/, '').slice(0, 40)) : ''}</span></span></a>
          <span class="fin-msrc ${l.source}">${l.source === 'known' ? 'Known link' : l.source === 'you' ? 'Yours' : l.source === 'email' ? 'From your email' : 'Found on the web'}</span>${l.source !== 'known' ? `<button class="icon-btn sm" data-ldel="${C.esc(l.id)}" aria-label="Remove link">${C.icon('x')}</button>` : ''}</div>
          ${(l.source === 'web' || l.source === 'email') && !l.onSite ? '<p class="fin-mwarn">Check the address before you sign in: Finance could not confirm this is their own site.</p>' : ''}`).join('') : `<p class="muted small" style="margin:0 0 6px">No link yet. Add your own, or let Finance look for their official page (the bill's name only goes to a web search).</p>`}
        ${b.directDebit ? '<p class="muted small fin-ddnote">Paid by direct debit: you can also cancel it in your bank\'s app. The Direct Debit Guarantee covers payments taken in error.</p>' : ''}
        <div class="fin-mbtns"><button class="text-btn small" data-ladd>${C.icon('plus')}Add your own link</button>${!b.links.some(l => l.source !== 'known' || l.kind !== 'site') ? `<button class="text-btn small" data-lfind>${C.icon('search')}Find it for me</button>` : ''}</div>
      </div>
      <div class="fin-h2">What you can do</div>
      <div class="fin-acts2">
        <div class="fin-act"><span>Alert me 2 days before<span class="muted small">A message the morning it is two days away</span></span><button class="fin-pill ${b.alert ? 'on' : ''}" data-balert role="switch" aria-checked="${b.alert}"><span class="k"></span>${b.alert ? 'On' : 'Off'}</button></div>
        <button class="fin-act" data-bamt><span>Change the amount<span class="muted small">If it will not be ${C.esc(money(b.amount, cur))} next time</span></span>${C.icon('chevron')}</button>
        <button class="fin-act" data-bask><span>Ask Finance about it<span class="muted small">In the chat</span></span>${C.icon('chevron')}</button>
        <button class="fin-act" data-bend><span>${b.ended ? 'It is back' : 'It has ended'}<span class="muted small">${b.ended ? 'Expect it again' : 'Stop expecting it from now'}</span></span>${C.icon('chevron')}</button>
        <button class="fin-act danger" data-bnot><span>Not a bill<span class="muted small">Never show it here</span></span>${C.icon('chevron')}</button>
      </div>`;
    const back = () => { billOpen = null; renderBills(el).catch(() => {}); };
    el.querySelector('[data-bback]').onclick = back;
    el.querySelectorAll('[data-bm]').forEach(x => x.onclick = () => { const mm = b.months[Number(x.dataset.bm)]; el.querySelector('[data-bmline]').textContent = `${MON_L[Number(mm.month.slice(5)) - 1]} ${mm.month.slice(0, 4)}: ${mm.amount ? money(mm.amount, cur) : 'no payment'}`; });
    el.querySelector('[data-blines]')?.addEventListener('click', () => { billOpen = null; S.cat = ''; S.tag = ''; S.check = false; S.q = b.name; load('spending'); });
    el.querySelectorAll('[data-ldel]').forEach(x => x.onclick = async () => { try { await C.api(`/api/finance/bills/${id}/links/${x.dataset.ldel}/delete`, { method: 'POST', body: {} }); renderBill(el, id); } catch (e) { C.toast(e.message, true); } });
    el.querySelector('[data-ladd]').onclick = () => {
        const { panel, close } = C.openDialog(`<h2>${C.icon('link')}A link for ${C.esc(b.name)}</h2>
          <label class="fin-field">Web address<input name="u" placeholder="https://…" inputmode="url" autocapitalize="off" spellcheck="false"></label>
          <label class="fin-field">What it is<select name="k"><option value="manage">Manage your account</option><option value="cancel">Cancel</option><option value="help">Help</option></select></label>
          <div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>Add</button></div>`, { size: 'small' });
        C.$('[data-ok]', panel).onclick = async () => { const k = C.$('[name=k]', panel).value; try { await C.api(`/api/finance/bills/${id}/links`, { method: 'POST', body: { url: C.$('[name=u]', panel).value.trim(), kind: k, title: { manage: 'Manage your account', cancel: 'Cancel', help: 'Help' }[k] } }); close(); renderBill(el, id); } catch (e) { C.toast(e.message, true); } };
    };
    el.querySelector('[data-lfind]')?.addEventListener('click', async () => { if (!(await C.confirmDialog({ title: 'Look for their official pages?', text: 'An agent searches the web for where to manage or cancel your bills that have no link yet. It is given only the bills\' names, and keeps only links on each service\'s own website.', action: 'Look for them', danger: false }))) return; try { await C.api('/api/finance/agent/links', { method: 'POST', body: {} }); C.toast('Looking. Links appear on each bill as they are found.'); } catch (e) { C.toast(e.message, true); } });
    el.querySelector('[data-balert]').onclick = async () => { try { await C.api(`/api/finance/bills/${id}/alert`, { method: 'POST', body: { on: !b.alert } }); renderBill(el, id); } catch (e) { C.toast(e.message, true); } };
    el.querySelector('[data-bamt]').onclick = async () => { const v = await ask(`Next ${b.name} amount`, 'Amount (£)', (b.amount / 100).toFixed(2)); if (v === null) return; try { await C.api(`/api/finance/bills/${id}`, { method: 'POST', body: { amount: toMinor(v) } }); C.toast('Saved'); renderBill(el, id); } catch (e) { C.toast(e.message, true); } };
    el.querySelector('[data-bask]').onclick = () => openChatSheet(`About my ${b.name} bill (${money(b.amount, cur)} ${CAD[b.cadence] ? CAD[b.cadence].toLowerCase() : ''}): `);
    el.querySelector('[data-bend]').onclick = async () => { try { await C.api(`/api/finance/bills/${id}`, { method: 'POST', body: { hidden: b.ended ? 0 : 2 } }); C.toast(b.ended ? 'Expected again' : 'Marked as ended'); renderBill(el, id); } catch (e) { C.toast(e.message, true); } };
    el.querySelector('[data-bnot]').onclick = async () => { if (!(await C.confirmDialog({ title: `${b.name} is not a bill?`, text: 'It stops showing in Bills and in what is due. Its payments stay in Spending.', action: 'Not a bill' }))) return; try { await C.api(`/api/finance/bills/${id}`, { method: 'POST', body: { hidden: true } }); back(); } catch (e) { C.toast(e.message, true); } };
}
const ordinal = n => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;

// What they owe: card balances (in the net already) and pay-later and payment plans (taken off the net here), with
// what is left, the next payment and how many are paid. Nothing when nothing is owed.
const PLAN_KIND = p => (/^(klarna|clearpay|paypal|zilch|laybuy)/.test(p.provider || '') ? (p.count === 3 ? 'Pay in 3' : `Pay in ${p.count}`) : 'Payment plan');
function owedHTML(ow, cur) {
    if (!ow?.items?.length) return '';
    const row = x => x.kind === 'card'
        ? `<button class="fin-ow" data-owacc="${C.esc(x.id)}"><span>${C.esc(x.name)}<span class="k">${x.accountKind === 'pay-later' ? 'pay later' : 'card'}</span></span><b>${C.esc(money(x.owed, cur))}</b><span class="s">Balance on the account · in your net already</span></button>`
        : `<button class="fin-ow" data-owplan="${C.esc(x.id)}"><span>${C.esc(x.name)}<span class="k">${C.esc(PLAN_KIND(x))}</span></span><b>${C.esc(money(x.owed, cur))}</b><span class="s">${x.next ? `Next ${C.esc(money(x.next.amount, cur))} ${/^(Today|Tomorrow|Yesterday)$/.test(fmtDay(x.next.date)) ? fmtDay(x.next.date).toLowerCase() : `on ${C.esc(fmtDay(x.next.date))}`} · ` : ''}${x.paid} of ${x.count} paid${x.inAccount ? ' · in its account' : ''}${x.from === 'email' ? ' · <em>from email</em>' : ''}</span>${x.count <= 24 ? `<span class="dots">${Array.from({ length: x.count }, (_, i) => `<i class="${i < x.paid ? 'p' : ''}"></i>`).join('')}</span>` : ''}</button>`;
    return `<div class="fin-h2 fin-row-h"><span>Owed</span><span class="muted small">${C.esc(money(ow.total, cur, { whole: true }))}${ow.dueBeforePayday ? ` · ${C.esc(money(ow.dueBeforePayday, cur, { whole: true }))} due before payday` : ''}</span></div>
      <div class="fin-card fin-list fin-owed">${ow.items.map(row).join('')}${ow.items.length > 1 ? `<div class="fin-ow tot"><span>Total owed</span><b>${C.esc(money(ow.total, cur))}</b></div>` : ''}</div>`;
}
// ---------- limits ----------
async function renderLimits(el) {
    const r = await fget('/api/finance/limits'); const cur = S.ov.homeCurrency; const fc = r.forecast;
    const per = r.period; const elapsed = per.days - per.daysLeft;
    el.innerHTML = `<div class="fin-sub fin-top"><span>${C.esc(fmtDay(per.start))} to ${C.esc(fmtDay(per.end))} · day ${elapsed} of ${per.days}</span><span>white mark = where you'll land</span></div>
      <div class="fin-card fin-list">${r.limits.map(l => {
        const pct = Math.min(100, Math.round((l.spent / l.amount) * 100)); const proj = Math.min(100, Math.round((l.forecast / l.amount) * 100)); const icon = l.state === 'over' ? 'zap' : l.state === 'warn' ? 'clock' : 'check';
        const words = l.scope === 'saving' ? (l.spent >= l.amount ? 'Done for this period' : `${money(l.amount - l.spent, cur, { whole: true })} to go`) : l.state === 'over' ? `Over by ${money(l.spent - l.amount, cur, { whole: true })}` : l.forecast > l.amount ? `Forecast ${money(l.forecast, cur, { whole: true })} · heading past it` : `Forecast ${money(l.forecast, cur, { whole: true })}${l.state === 'warn' ? ' · close to it' : ' · fine'}`;
        return `<div class="fin-lim"><div class="top"><span>${C.esc(limName(l))}</span><span class="muted"><b>${C.esc(money(l.spent, cur, { whole: true }))}</b> of ${C.esc(money(l.amount, cur, { whole: true }))}</span></div>
          <div class="fin-bar ${l.scope === 'saving' ? 'save' : l.state}"><i style="width:${pct}%"></i>${l.scope === 'saving' ? '' : `<b style="left:${proj}%"></b>`}</div>
          <div class="st ${l.state}">${C.icon(icon)}<span>${C.esc(words)}</span>${l.id ? `<button class="text-btn" data-ledit="${l.id}">Change</button>` : '<span class="muted small">from Settings</span>'}</div></div>`;
    }).join('') || '<p class="muted">No limits yet.</p>'}</div>
      <button class="fin-card fin-add" data-ladd>${C.icon('plus')}<span>Add a limit</span></button>
      <p class="muted small">Forecast: spent so far, plus what usually goes out from here to payday (the last ${fc.history || 'few'} pay periods, bills left out), plus the bills still due (${C.esc(money(fc.bills, cur, { whole: true }))}). Alerts go out at a limit's warning level and when the forecast passes it.</p>`;
    el.querySelector('[data-ladd]').onclick = () => limitDialog();
    el.querySelectorAll('[data-ledit]').forEach(b => b.onclick = () => limitDialog(r.limits.find(l => l.id === b.dataset.ledit)));
}
function limitDialog(l = null) {
    const { panel, close } = C.openDialog(`<h2>${l ? 'Change limit' : 'Add a limit'}</h2>
      ${l ? `<p class="muted">${C.esc(limName(l))}</p>` : `<label class="fin-field">On<select name="scope"><option value="category">A category</option><option value="tag">A #tag</option><option value="month">All spending this period</option></select></label>
      <label class="fin-field" data-tcat>Category<select name="cat">${S.cats.filter(c => !['income', 'money-in', 'transfer', 'saving', 'investing'].includes(c.id)).map(c => `<option value="${c.id}">${C.esc(c.title)}</option>`).join('')}</select></label>
      <label class="fin-field" data-ttag hidden>Tags <span class="muted small" style="text-transform:none;letter-spacing:0">one, or several counted together</span><input name="tag" placeholder="#coffee #lunch-out"></label>`}
      <label class="fin-field">Amount per pay period<input name="amt" inputmode="decimal" value="${l ? (l.amount / 100).toFixed(0) : ''}"></label>
      <label class="fin-field">Warn at (% of the limit)<input name="at" type="number" min="10" max="100" value="${l ? l.alertAt : 80}"></label>
      <div class="buttons">${l ? '<button class="danger" data-del>Remove</button>' : ''}<button data-close>Cancel</button><button class="primary" data-ok>Save</button></div>`, { size: 'small' });
    const sc = C.$('[name=scope]', panel); if (sc) sc.onchange = () => { C.$('[data-tcat]', panel).hidden = sc.value !== 'category'; C.$('[data-ttag]', panel).hidden = sc.value !== 'tag'; };
    C.$('[data-ok]', panel).onclick = async () => {
        const amount = toMinor(C.$('[name=amt]', panel).value); const alertAt = Number(C.$('[name=at]', panel).value);
        try {
            if (l) await C.api(`/api/finance/limits/${l.id}`, { method: 'POST', body: { amount, alertAt } });
            else await C.api('/api/finance/limits', { method: 'POST', body: { scope: sc.value, target: sc.value === 'category' ? C.$('[name=cat]', panel).value : sc.value === 'tag' ? C.$('[name=tag]', panel).value : null, amount, alertAt } });
            close(); await load('limits');
        } catch (e) { C.toast(e.message, true); }
    };
    C.$('[data-del]', panel)?.addEventListener('click', async () => { try { await C.api(`/api/finance/limits/${l.id}/delete`, { method: 'POST', body: {} }); close(); await load('limits'); } catch (e) { C.toast(e.message, true); } });
}

// ---------- patterns ----------
const CATNAME = id => catOf(id).title;
async function renderPatterns(el) {
    const r = await fget('/api/finance/patterns'); const cur = S.ov.homeCurrency; const n = r.nights; const t = r.trips; const rp = r.repeats; const w = r.when;
    const maxM = Math.max(1, ...n.months.map(m => m.total));
    const maxG = Math.max(1, ...w.grid.flat());
    const mon = m => new Date(m + '-01T12:00:00Z').toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
    el.innerHTML = `
      <div class="fin-card fin-pat fin-tc" data-tc></div>
      <div class="fin-card fin-pat"><h3>${C.icon('zap')}Nights out</h3>
        <p class="muted small">Evenings with bars or clubs, plus late food and taxis that night, grouped per night.${n.nights.length ? ` <b>About ${n.perMonth || 0} a month, ${C.esc(money(n.avgNight, cur, { whole: true }))} a night.</b>` : ''}</p>
        ${n.tonight ? `<div class="fin-tonight"><b>Tonight: ${C.esc(money(n.tonight.total, cur))}</b><span class="muted small">${n.tonight.places} place${n.tonight.places === 1 ? '' : 's'}${n.tonight.taxis ? ' + taxi' : ''}${n.tonight.first ? ` · since ${C.esc(n.tonight.first)}` : ''}</span></div>` : ''}
        <div class="fin-bars">${n.months.map((m, i) => `<div class="${i === n.months.length - 1 ? 'now' : ''}" title="${m.nights} nights"><em>${C.esc(money(m.total, cur, { whole: true }))}</em><i style="height:${Math.max(3, Math.round((m.total / maxM) * 100))}%"></i><span>${C.esc(mon(m.month))}</span></div>`).join('')}</div>
        ${n.nights.slice(0, 4).map(x => `<div class="fin-night"><span>${C.esc(fmtDay(x.date))} · ${x.places} place${x.places === 1 ? '' : 's'}${x.taxis ? ' + taxi' : ''}</span><b>${C.esc(money(x.total, cur))}</b></div>`).join('') || '<p class="muted small">No nights out found yet (they need lines in the Nights out category).</p>'}
      </div>
      <div class="fin-card fin-pat"><h3>${C.icon('globe')}Trips abroad</h3>
        ${t.trips.length ? `<p class="muted small">From runs of spending abroad. <b>About ${t.perDayForeign && t.currency ? `${C.esc(money(t.perDayForeign, t.currency, { whole: true }))} (${C.esc(money(t.perDay, cur, { whole: true }))})` : C.esc(money(t.perDay, cur, { whole: true }))} a day</b> on your last ${t.basedOn} trip${t.basedOn === 1 ? '' : 's'}.</p>
          ${t.trips.slice(0, 5).map(x => `<div class="fin-night"><span>${x.country ? `${C.esc(x.country)} · ` : ''}${C.esc(fmtDay(x.from))} – ${C.esc(fmtDay(x.to))} · ${x.days} day${x.days === 1 ? '' : 's'}${x.topCategory ? ` · ${x.topShare}% ${C.esc(CATNAME(x.topCategory).toLowerCase())}` : ''}</span><b>${x.foreignTotal && x.currency ? C.esc(money(x.foreignTotal, x.currency, { whole: true })) : C.esc(money(x.total, cur, { whole: true }))} · ${x.perDayForeign && x.currency ? C.esc(money(x.perDayForeign, x.currency, { whole: true })) : C.esc(money(x.perDay, cur, { whole: true }))}/day</b></div>`).join('')}` : '<p class="muted small">No trips found yet. A euro account, or card payments abroad, show here as trips.</p>'}
      </div>
      <div class="fin-card fin-pat"><h3>${C.icon('clock')}When you spend</h3>
        ${w.lines ? `<div class="fin-heat"><span></span>${w.slots.map(s => `<span class="hd">${s}</span>`).join('')}${w.grid.map((row, d) => `<span>${w.days[d]}</span>${row.map(v => `<i style="opacity:${v ? Math.max(0.08, v / maxG).toFixed(2) : 0.04}" title="${C.esc(money(v, cur, { whole: true }))}"></i>`).join('')}`).join('')}</div>
          <p class="muted small">Last 90 days, bills left out. Friday and Saturday after 8 pm: <b>${w.lateWeekendShare}%</b> of it.</p>` : '<p class="muted small">Needs lines with a time (a live bank gives them; most statements do not).</p>'}
      </div>
      <div class="fin-card fin-pat"><h3>${C.icon('refresh')}Repeats</h3>
        <div class="fin-night"><span>${rp.subscriptions.length} subscription${rp.subscriptions.length === 1 ? '' : 's'}</span><b>${C.esc(money(rp.subscriptionsMonthly, cur))} / month</b></div>
        <div class="fin-night"><span>All ${rp.count} repeat payments</span><b>${C.esc(money(rp.repeatsMonthly, cur, { whole: true }))} / month</b></div>
        ${rp.newOnes.map(x => `<div class="fin-night"><span>New: ${C.esc(merchantTitle(x.merchant))} since ${C.esc(fmtDay(x.first))}</span><b>${C.esc(money(x.amount, cur))}</b></div>`).join('')}
      </div>`;
    tagCloud(el.querySelector('[data-tc]')).catch(() => {});
}
const merchantTitle = k => String(k || '').replace(/\b\w/g, c => c.toUpperCase());

// ---------- tag cloud ----------
// Each tag sized by what it cost (or by its number of lines), tags that share lines kept together in one group.
// Colour only marks the group (the first four groups; the rest stay grey, never a fifth hue); size carries the amount
// and the picked tag's figures are spelled out. On a phone it's a card on Patterns; on wide Spending it sits above
// the table and picking a tag filters the table.
const TC = { by: 'spent', span: 'year', sel: '', mode: 'cloud', view: '', tby: 'month', hide: new Set(), pt: -1 };
const TC_OPEN = 'plato.fin.tagcloud';
const tcOpen = () => localStorage.getItem(TC_OPEN) === '1';
const tcSeg = (k, opts) => `<span class="fin-tcseg" role="group">${opts.map(([v, l]) => `<button data-tcseg="${k}" data-v="${v}" class="${TC[k] === v ? 'on' : ''}" aria-pressed="${TC[k] === v}">${l}</button>`).join('')}</span>`;
const tcGo = (tag, wide, onPick) => { if (wide && onPick) return onPick(tag); S.tag = tag; S.cat = ''; S.q = ''; S.check = false; S.page = 0; S.chatLines = ''; load('spending'); };
async function tagCloud(host, { wide = false, onPick = null } = {}) {
    if (TC.mode === 'time') return tagTrend(host, { wide, onPick });
    const r = await fget(`/api/finance/tags/cloud?span=${TC.span}`); if (!host.isConnected) return;
    const cur = S.ov.homeCurrency;
    if (!wide && !r.tags.length && TC.span === 'all') { host.hidden = true; return; }
    const val = t => TC.by === 'count' ? t.count : Math.max(0, t.spent);
    const max = Math.max(1, ...r.tags.map(val));
    const [lo, hi] = wide ? [12, 38] : [12, 30];
    const by = new Map(r.tags.map(t => [t.tag, t]));
    const picked = wide ? S.tag : TC.sel;
    const sum = t => `${money(Math.max(0, t.spent), cur, { whole: true })} on ${t.count} line${t.count === 1 ? '' : 's'}`;
    const word = t => `<button class="fin-tct g${t.cluster >= 0 && t.cluster < 4 ? t.cluster + 1 : 5} ${picked === t.tag ? 'on' : ''}" data-tct="${C.esc(t.tag)}" style="font-size:${Math.round(lo + (hi - lo) * Math.sqrt(val(t) / max))}px" title="#${C.esc(t.tag)}: ${C.esc(sum(t))}" aria-pressed="${picked === t.tag}">#${C.esc(t.tag)}</button>`;
    const inGroup = new Set(r.clusters.flat());
    const seg = tcSeg;
    const sel = !wide && TC.sel && by.get(TC.sel);
    host.innerHTML = `<div class="fin-tch"><b>${C.icon('tag')}${wide ? 'Tags' : 'Your tags'}</b>${seg('mode', [['cloud', 'Cloud'], ['time', 'Over time']])}</div>
      <div class="fin-tcspan">${seg('span', [['period', 'Pay period'], ['year', 'This year'], ['all', 'All time']])}${seg('by', [['spent', 'Spent'], ['count', 'Lines']])}</div>
      ${r.tags.length ? `<div class="fin-tcloud">${r.clusters.map(c => `<div class="fin-tcl">${c.map(t => word(by.get(t))).join('')}</div>`).join('')}${r.tags.filter(t => !inGroup.has(t.tag)).map(word).join('')}</div>`
        : `<p class="muted small">No tagged lines ${TC.span === 'period' ? 'this pay period' : TC.span === 'year' ? 'this year' : 'yet'}.</p>`}
      ${sel ? `<div class="fin-tctip"><b>#${C.esc(sel.tag)}</b> · ${C.esc(sum(sel))} since ${C.esc(fmtDay(sel.since))}
        ${sel.with.length || sel.top ? `<div class="r">${sel.with.length ? `<span>Goes with</span><b>${sel.with.map(w => `#${C.esc(w.tag)} ${w.n}`).join(' · ')}</b>` : ''}${sel.top ? `<span>Most at</span><b>${C.esc(sel.top.name)}, ${sel.top.n}</b>` : ''}</div>` : ''}
        <button class="text-btn small" data-tcgo>See its lines ›</button></div>` : ''}
      ${wide ? '<p class="muted small fin-tcnote">Hover a tag for its total; click it to show just its lines below.</p>' : ''}`;
    const again = () => tagCloud(host, { wide, onPick }).catch(e => C.toast(e.message, true));
    host.querySelectorAll('[data-tcseg]').forEach(b => b.onclick = () => { TC[b.dataset.tcseg] = b.dataset.v; again(); });
    host.querySelectorAll('[data-tct]').forEach(b => b.onclick = () => { const g = b.dataset.tct; if (wide && onPick) onPick(g === S.tag ? '' : g); else { TC.sel = TC.sel === g ? '' : g; again(); } });
    host.querySelector('[data-tcgo]')?.addEventListener('click', () => tcGo(TC.sel, false, null));
}

// ---------- tags over time ----------
// Each series (a tag, or a combo of tags counted once per line) as a line by month or week. "All tags" draws every
// tag (untick to hide); saved views keep a chosen set. The first eight series get the validated categorical hues in
// a fixed order (a series keeps its colour when others are hidden); later ones are grey. Every line is named at its
// end, and the picked month's figures are spelled out below, so colour is never the only clue.
const TPAL = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
async function tagTrend(host, { wide = false, onPick = null } = {}) {
    const again = () => tagCloud(host, { wide, onPick }).catch(e => C.toast(e.message, true));
    const [vs, r] = await Promise.all([fget('/api/finance/tags/views'), fget(`/api/finance/tags/trend?by=${TC.tby}${TC.view ? `&view=${TC.view}` : ''}`).catch(e => { if (TC.view) { TC.view = ''; return null; } throw e; })]);
    if (!r) return again();
    if (!host.isConnected) return;
    const cur = S.ov.homeCurrency; const seg = tcSeg;
    const all = r.series.map((x, i) => ({ ...x, c: i < TPAL.length ? TPAL[i] : '#5b6577', grey: i >= TPAL.length }));
    const shown = TC.view ? all : all.filter(x => !TC.hide.has(x.name));
    if (TC.pt < 0 || TC.pt > 11) TC.pt = 11;
    const label = (b, short) => TC.tby === 'week' ? new Date(`${b}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : new Date(`${b}T12:00:00Z`).toLocaleDateString('en-GB', { month: short ? 'short' : 'long', ...(short ? {} : { year: 'numeric' }), timeZone: 'UTC' });
    const fmt = v => TC.by === 'count' ? `${v} line${v === 1 ? '' : 's'}` : money(v, cur, { whole: true });
    const val = (x, i) => TC.by === 'count' ? x.lines[i] : x.spent[i];
    const view = vs.views.find(v => v.id === TC.view);
    host.innerHTML = `<div class="fin-tch"><b>${C.icon('tag')}${wide ? 'Tags' : 'Your tags'}</b>${seg('mode', [['cloud', 'Cloud'], ['time', 'Over time']])}</div>
      <div class="fin-tviews" role="group" aria-label="Views">${[['', 'All tags'], ...vs.views.map(v => [v.id, v.name])].map(([id, n]) => `<button class="fin-tview ${TC.view === id ? 'on' : ''}" data-tview="${id}" aria-pressed="${TC.view === id}">${C.esc(n)}</button>`).join('')}<button class="fin-tview add" data-tvnew>+ New view</button></div>
      <div class="fin-tcspan">${seg('tby', [['month', 'Months'], ['week', 'Weeks']])}${seg('by', [['spent', 'Spent'], ['count', 'Lines']])}</div>
      ${all.length ? `<div class="fin-tw ${wide ? 'wide' : ''}"><div><div class="fin-tchart" data-tchart></div><div class="fin-tread" data-tread aria-live="polite"></div></div>
        <div class="fin-tleg">${TC.view ? '' : `<div class="fin-tlegh"><span>${shown.length} of ${all.length} shown</span><span><button class="text-btn small" data-tall>All</button><button class="text-btn small" data-tnone>None</button></span></div>`}
          ${all.map(x => `<div class="fin-tli ${TC.view || !TC.hide.has(x.name) ? 'on' : ''}">${TC.view ? '' : `<input type="checkbox" data-tsh="${C.esc(x.name)}" aria-label="Show ${C.esc(x.name)}" ${TC.hide.has(x.name) ? '' : 'checked'}>`}<i style="background:${x.c}"></i><button class="text-btn" data-tgo="${C.esc(x.tags.length === 1 ? x.tags[0] : '')}" ${x.tags.length === 1 ? '' : 'disabled'} title="${x.tags.length === 1 ? 'Show its lines' : C.esc(x.tags.map(t => '#' + t).join(' + '))}">${C.esc(x.name)}</button><em>${C.esc(TC.by === 'count' ? String(x.count) : money(x.total, cur, { whole: true }))}</em></div>`).join('')}
          ${TC.view ? `<button class="text-btn small" data-tvedit>Edit this view</button>` : `<button class="text-btn small" data-tvsave ${shown.length ? '' : 'disabled'}>Save these as a view…</button>`}
        </div></div>` : `<p class="muted small">No tagged lines in the last 12 ${TC.tby === 'week' ? 'weeks' : 'months'}.</p>`}`;
    const draw = () => {
        const box = host.querySelector('[data-tchart]'); if (!box) return;
        const W = Math.max(260, box.clientWidth || 340), H = wide ? 250 : 210, P = { l: 44, r: shown.length > 6 ? 96 : 84, t: 10, b: 22 };
        const vals = shown.flatMap(x => r.buckets.map((_, i) => val(x, i)));
        const top = Math.max(1, ...vals), bot = Math.min(0, ...vals);
        const x = i => P.l + i * (W - P.l - P.r) / 11, y = v => H - P.b - (v - bot) / (top - bot) * (H - P.t - P.b);
        const tick = v => TC.by === 'count' ? String(Math.round(v)) : money(v, cur, { whole: true });
        let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Spending by tag per ${TC.tby}">`;
        for (const v of [bot, (top + bot) / 2, top]) svg += `<line class="gl" x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${P.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${C.esc(tick(v))}</text>`;
        if (bot < 0) svg += `<line class="zl" x1="${P.l}" x2="${W - P.r}" y1="${y(0)}" y2="${y(0)}"/>`;
        r.buckets.forEach((b, i) => { if (W > 520 || i % 2 === 1) svg += `<text class="ax" x="${x(i)}" y="${H - 6}" text-anchor="middle">${C.esc(label(b, true))}</text>`; });
        svg += `<line class="xh" x1="${x(TC.pt)}" x2="${x(TC.pt)}" y1="${P.t}" y2="${H - P.b}"/>`;
        const order = [...shown].sort((a, b) => (a.grey === b.grey ? 0 : a.grey ? -1 : 1));
        for (const s of order) svg += `<path class="ln ${s.grey ? 'grey' : ''}" stroke="${s.c}" d="${r.buckets.map((_, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(val(s, i)).toFixed(1)}`).join('')}"/>`;
        for (const s of order) svg += `<circle class="dt" cx="${x(TC.pt)}" cy="${y(val(s, TC.pt))}" r="${s.grey ? 3 : 4.5}" fill="${s.c}"/>`;
        // End labels for the coloured lines (grey ones are named in the readout and the list), nudged apart and kept
        // above the axis.
        const ends = shown.filter(s => !s.grey).map(s => ({ s, yy: y(val(s, 11)) })).sort((a, b) => a.yy - b.yy);
        for (let i = 1; i < ends.length; i++) if (ends[i].yy - ends[i - 1].yy < 12) ends[i].yy = ends[i - 1].yy + 12;
        for (let i = ends.length - 1; i >= 0; i--) ends[i].yy = Math.min(ends[i].yy, i === ends.length - 1 ? H - P.b - 4 : ends[i + 1].yy - 12);
        for (const e of ends) svg += `<text class="lab" x="${x(11) + 7}" y="${e.yy + 4}">${C.esc(e.s.name.length > 14 ? e.s.name.slice(0, 13) + '…' : e.s.name)}</text>`;
        svg += `<rect class="hit" x="${P.l - 10}" y="0" width="${W - P.l - P.r + 20}" height="${H}"/></svg>`;
        box.innerHTML = svg;
        const read = host.querySelector('[data-tread]');
        const rows = shown.map(s => ({ s, v: val(s, TC.pt) })).sort((a, b) => b.v - a.v);
        read.innerHTML = `<b>${C.esc(label(r.buckets[TC.pt]))}</b>${rows.slice(0, 12).map(({ s, v }) => `<span><i style="background:${s.c}"></i>${C.esc(s.name)}</span><em>${C.esc(fmt(v))}</em>`).join('')}${rows.length > 12 ? `<span class="muted">${rows.length - 12} more</span><em></em>` : ''}`;
        const hit = box.querySelector('.hit');
        const pick = e => { const bx = box.querySelector('svg').getBoundingClientRect(); const px = (e.clientX - bx.left) * (W / bx.width); const i = Math.max(0, Math.min(11, Math.round((px - P.l) / ((W - P.l - P.r) / 11)))); if (i !== TC.pt) { TC.pt = i; draw(); } };
        hit.addEventListener('pointermove', pick); hit.addEventListener('click', pick);
    };
    draw();
    host.querySelectorAll('[data-tcseg]').forEach(b => b.onclick = () => { TC[b.dataset.tcseg] = b.dataset.v; again(); });
    host.querySelectorAll('[data-tview]').forEach(b => b.onclick = () => { TC.view = b.dataset.tview; again(); });
    host.querySelectorAll('[data-tsh]').forEach(b => b.onchange = () => { if (b.checked) TC.hide.delete(b.dataset.tsh); else TC.hide.add(b.dataset.tsh); again(); });
    host.querySelector('[data-tall]')?.addEventListener('click', () => { TC.hide.clear(); again(); });
    host.querySelector('[data-tnone]')?.addEventListener('click', () => { for (const x of all) TC.hide.add(x.name); again(); });
    host.querySelectorAll('[data-tgo]').forEach(b => b.onclick = () => { if (b.dataset.tgo) tcGo(b.dataset.tgo, wide, onPick); });
    host.querySelector('[data-tvnew]')?.addEventListener('click', () => viewEditor(null, [], again));
    host.querySelector('[data-tvsave]')?.addEventListener('click', () => viewEditor(null, shown.slice(0, 8).map(x => ({ name: '', tags: x.tags })), again));
    host.querySelector('[data-tvedit]')?.addEventListener('click', () => viewEditor(view, null, again));
}
// Make or change a view: a name and up to eight lines, each one tag or several together. Tags come from a dropdown
// of every tag, A to Z.
async function viewEditor(view, preset, done) {
    const { tags } = await fget('/api/finance/tags');
    const az = [...tags].sort((a, b) => a.tag.localeCompare(b.tag));
    let ser = (view ? view.series : preset || []).map(x => ({ name: x.name || '', tags: [...x.tags] }));
    const { panel, close } = C.openDialog(`<div class="fin-row-h" style="margin-bottom:8px"><h2 style="margin:0">${view ? 'Edit view' : 'New view'}</h2><button class="icon-btn" data-close aria-label="Close">${C.icon('x')}</button></div>
      <label class="fin-field">Name<input name="vn" maxlength="40" value="${C.esc(view?.name || '')}" placeholder="e.g. Nights and gifts"></label>
      <div class="fin-vser" data-vser></div>
      <div class="fin-acts" style="margin-top:14px">${view ? '<button class="btn danger" data-vdelv>Delete view</button>' : ''}<span style="flex:1"></span><button class="btn" data-close>Cancel</button><button class="btn primary-ish" data-vsave>Save view</button></div>`, { size: 'sheet' });
    const opts = (skip = []) => az.filter(t => !skip.includes(t.tag)).map(t => `<option value="${C.esc(t.tag)}">#${C.esc(t.tag)} (${t.count})</option>`).join('');
    const paint = () => {
        const box = panel.querySelector('[data-vser]');
        box.innerHTML = ser.map((x, i) => `<div class="fin-vline"><i style="background:${i < TPAL.length ? TPAL[i] : '#5b6577'}"></i><div>
            ${x.tags.length > 1 ? `<input class="fin-vname" data-vname="${i}" maxlength="40" value="${C.esc(x.name)}" placeholder="${C.esc(x.tags.map(t => '#' + t).join(' + '))}" aria-label="Name for this combo">` : ''}
            <div class="fin-vtags">${x.tags.map((t, j) => `<span class="fin-vchip">#${C.esc(t)}<button data-vrm="${i}:${j}" aria-label="Take #${C.esc(t)} out">×</button></span>`).join('')}
            <select data-vplus="${i}" aria-label="Add a tag to this line"><option value="">+ tag</option>${opts(x.tags)}</select></div></div>
            <button class="icon-btn" data-vdel="${i}" aria-label="Remove this line">${C.icon('x')}</button></div>`).join('')
          + (ser.length < 8 ? `<label class="fin-field">Add a line<select data-vadd><option value="">Pick a tag…</option>${opts()}</select></label>` : '<p class="muted small">Eight lines at most.</p>');
        box.querySelectorAll('[data-vname]').forEach(n => n.oninput = () => { ser[+n.dataset.vname].name = n.value; });
        box.querySelectorAll('[data-vrm]').forEach(b => b.onclick = () => { const [i, j] = b.dataset.vrm.split(':').map(Number); ser[i].tags.splice(j, 1); if (!ser[i].tags.length) ser.splice(i, 1); paint(); });
        box.querySelectorAll('[data-vplus]').forEach(s => s.onchange = () => { if (s.value) { ser[+s.dataset.vplus].tags.push(s.value); paint(); } });
        box.querySelectorAll('[data-vdel]').forEach(b => b.onclick = () => { ser.splice(+b.dataset.vdel, 1); paint(); });
        box.querySelector('[data-vadd]')?.addEventListener('change', e => { if (e.target.value) { ser.push({ name: '', tags: [e.target.value] }); paint(); } });
    };
    paint();
    panel.querySelector('[data-vsave]').onclick = async () => {
        try { const v = await C.api('/api/finance/tags/views', { method: 'POST', body: { id: view?.id, name: panel.querySelector('[name=vn]').value, series: ser } }); TC.view = v.id; close(); done(); }
        catch (e) { C.toast(e.message, true); }
    };
    panel.querySelector('[data-vdelv]')?.addEventListener('click', async e => {
        const b = e.currentTarget; if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to delete (tags stay)'; return; }
        try { await C.api(`/api/finance/tags/views/${view.id}/delete`, { method: 'POST', body: {} }); TC.view = ''; close(); done(); } catch (e) { C.toast(e.message, true); }
    });
}

// ---------- plans ----------
async function renderPlans(el) {
    S.planTab = S.planTab || 'active';
    const { plans } = await fget('/api/finance/plans'); const cur = S.ov.homeCurrency;
    const shown = plans.filter(p => (S.planTab === 'done' ? p.status === 'done' : S.planTab === 'paylater' ? p.kind === 'paylater' && p.status === 'active' : p.status === 'active' && p.kind !== 'paylater'));
    el.innerHTML = `<div class="fin-seg2">${[['active', 'Active'], ['paylater', 'Pay later'], ['done', 'Done']].map(([k, l]) => `<button data-pt="${k}" class="${S.planTab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${shown.map(p => planCard(p, cur)).join('') || `<p class="muted fin-none">${S.planTab === 'done' ? 'Finished plans stay here as a record of what they cost.' : 'Nothing here yet.'}</p>`}
      <button class="fin-card fin-add" data-padd>${C.icon('plus')}<span>New plan</span></button>`;
    el.querySelectorAll('[data-pt]').forEach(b => b.onclick = () => { S.planTab = b.dataset.pt; renderPlans(el).catch(e => C.toast(e.message, true)); });
    el.querySelector('[data-padd]').onclick = () => planDialog();
    el.querySelectorAll('[data-ptag]').forEach(b => b.onclick = () => { S.tag = b.dataset.ptag; S.cat = ''; S.q = ''; S.check = false; load('spending'); });
    el.querySelectorAll('[data-pinst]').forEach(b => b.onclick = async () => { try { await C.api(`/api/finance/plans/${b.dataset.pid}`, { method: 'POST', body: { paid: Number(b.dataset.pinst) } }); await load('plans'); } catch (e) { C.toast(e.message, true); } });
    el.querySelectorAll('[data-padd2]').forEach(b => b.onclick = async () => { const v = await ask('Add to this goal', 'Amount', ''); if (!v) return; try { await C.api(`/api/finance/plans/${b.dataset.padd2}`, { method: 'POST', body: { add: toMinor(v) } }); await load('plans'); } catch (e) { C.toast(e.message, true); } });
    el.querySelectorAll('[data-pdone]').forEach(b => b.onclick = async () => { try { await C.api(`/api/finance/plans/${b.dataset.pdone}`, { method: 'POST', body: { status: b.dataset.st } }); await load('plans'); } catch (e) { C.toast(e.message, true); } });
    el.querySelectorAll('[data-pdel]').forEach(b => b.onclick = async () => { if (!(await C.confirmDialog({ title: 'Delete this plan?', text: 'Its payments keep their #tag.', action: 'Delete' }))) return; try { await C.api(`/api/finance/plans/${b.dataset.pdel}/delete`, { method: 'POST', body: {} }); await load('plans'); } catch (e) { C.toast(e.message, true); } });
}
function planCard(p, cur) {
    const when = p.start === p.end || !p.end ? fmtDay(p.start) : `${fmtDay(p.start)} – ${fmtDay(p.end)}`;
    const acts = `<div class="fin-acts fin-pacts">${(p.tags || [p.tag]).map(g => `<button class="fin-ptag" data-ptag="${C.esc(g)}" title="Its payments">#${C.esc(g)}</button>`).join('')}<span class="sp"></span>${p.kind === 'goal' && p.status === 'active' ? `<button class="text-btn" data-padd2="${p.id}">Add money</button>` : ''}<button class="text-btn" data-pdone="${p.id}" data-st="${p.status === 'done' ? 'active' : 'done'}">${p.status === 'done' ? 'Reopen' : 'Done'}</button><button class="icon-btn sm danger" data-pdel="${p.id}" aria-label="Delete plan">${C.icon('trash')}</button></div>`;
    if (p.kind === 'budget' || p.kind === 'record') {
        const pct = Math.min(100, Math.round((p.spent / p.amount) * 100)); const st = p.spent > p.amount ? 'over' : pct >= 80 ? 'warn' : 'ok';
        return `<div class="fin-card fin-plan"><div class="fin-row-h"><b>${C.esc(p.name)}</b><span class="tag ${p.status === 'done' ? 'dim' : 'kelp'}">${p.status === 'done' ? 'Done' : 'Budget'}</span></div><div class="muted small">${C.esc(when)}${p.category ? ` · ${C.esc(CATNAME(p.category))}` : ''}${p.tags ? ` · lines tagged ${C.esc(p.tags.map(g => `#${g}`).join(' or '))}` : ''}</div>
          <div class="fin-bar ${st}"><i style="width:${pct}%"></i></div><div class="fin-sub"><span>Spent <b>${C.esc(money(p.spent, cur))}</b> of ${C.esc(money(p.amount, cur, { whole: true }))}</span><span>${p.linked} payment${p.linked === 1 ? '' : 's'}</span></div>${acts}</div>`;
    }
    if (p.kind === 'goal') {
        const pct = Math.max(0, Math.min(100, Math.round((p.saved / p.amount) * 100)));
        return `<div class="fin-card fin-plan"><div class="fin-row-h"><b>${C.esc(p.name)}</b><span class="tag brass">Saving</span></div><div class="muted small">${p.monthly ? `${C.esc(money(p.monthly, cur, { whole: true }))} a month` : 'No monthly amount'}${p.end ? ` · by ${C.esc(fmtDay(p.end))}` : ''}</div>
          <div class="fin-bar warn"><i style="width:${pct}%"></i></div><div class="fin-sub"><span>Saved <b>${C.esc(money(p.saved, cur, { whole: true }))}</b> of ${C.esc(money(p.amount, cur, { whole: true }))}</span><span>${p.left ? (p.eta ? (p.onTrack === false ? `<span class="fin-warn">At this rate ${C.esc(fmtDay(p.eta))}${p.needMonthly ? ` · needs ${C.esc(money(p.needMonthly, cur, { whole: true }))} a month` : ''}</span>` : p.saved ? `On track for ${C.esc(fmtDay(p.eta))}` : `Done by ${C.esc(fmtDay(p.eta))} at this pace`) : p.needMonthly ? `Needs ${C.esc(money(p.needMonthly, cur, { whole: true }))} a month` : '') : 'Reached'}</span></div>
          <p class="muted small">Savings moves tagged #${C.esc(p.tag)} count towards it.</p>${acts}</div>`;
    }
    const pct = Math.min(100, Math.round((p.paid / p.amount) * 100));
    return `<div class="fin-card fin-plan"><div class="fin-row-h"><b>${C.esc(p.name)}</b><span class="tag">${C.esc(merchantTitle(p.provider))}</span></div><div class="muted small">${p.instalments.length} instalments</div>
      <div class="fin-bar"><i style="width:${pct}%;background:var(--dock)"></i></div><div class="fin-sub"><span>Paid <b>${C.esc(money(p.paid, cur))}</b> of ${C.esc(money(p.amount, cur))}</span><span>${p.next ? `Next ${C.esc(money(p.next.amount, cur))} on ${C.esc(fmtDay(p.next.date))}` : 'All paid'}</span></div>
      <div class="fin-inst">${p.instalments.map((i, n) => `<button data-pid="${p.id}" data-pinst="${n}" class="${i.paid ? 'paid' : ''}" title="Tap to mark paid or not">${C.esc(fmtDay(i.date))}<b>${C.esc(money(i.amount, cur))}</b>${i.paid ? C.icon('check') : ''}</button>`).join('')}</div>${acts}</div>`;
}
function planDialog() {
    const today = new Date().toISOString().slice(0, 10);
    const { panel, close } = C.openDialog(`<h2>${C.icon('plus')}New plan</h2>
      <label class="fin-field">Kind<select name="kind"><option value="budget">A budget (an evening, a weekend, an event)</option><option value="goal">A savings goal (a holiday, a deposit)</option><option value="paylater">A pay-later agreement</option></select></label>
      <label class="fin-field">Name<input name="name" placeholder="Bowling tonight" maxlength="60"></label>
      <label class="fin-field" data-l-amt>Amount<input name="amt" inputmode="decimal"></label>
      <div data-k="budget"><div class="fin-row"><label class="fin-field">From<input name="start" type="date" value="${today}"></label><label class="fin-field">To<input name="end" type="date" value="${today}"></label></div>
        <label class="fin-field">Your tags <span class="muted small" style="text-transform:none;letter-spacing:0">Optional. Counts your lines with any of them in these dates</span><input name="btags" placeholder="#paris"></label></div>
      <div data-k="goal" hidden><label class="fin-field">Each month<input name="monthly" inputmode="decimal"></label><label class="fin-field">By<input name="by" type="date"></label></div>
      <div data-k="paylater" hidden><div class="fin-row"><label class="fin-field">Provider<select name="prov"><option value="klarna">Klarna</option><option value="clearpay">Clearpay</option><option value="paypal">PayPal Pay in 3</option><option value="zilch">Zilch</option><option value="laybuy">Laybuy</option></select></label><label class="fin-field">Instalments<input name="n" type="number" min="1" max="24" value="3"></label></div>
        <div class="fin-row"><label class="fin-field">Every<select name="every"><option value="month">Month</option><option value="fortnight">2 weeks</option><option value="week">Week</option></select></label><label class="fin-field">First payment<input name="first" type="date" value="${today}"></label></div></div>
      <div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>Save plan</button></div>`, { size: 'small' });
    const kind = C.$('[name=kind]', panel); const sync = () => C.$$('[data-k]', panel).forEach(x => { x.hidden = x.dataset.k !== kind.value; }); kind.onchange = sync; sync();
    C.$('[data-ok]', panel).onclick = async () => {
        const k = kind.value; const v = n => C.$(`[name=${n}]`, panel).value;
        const body = { kind: k, name: v('name'), amount: toMinor(v('amt')) };
        if (k === 'budget') Object.assign(body, { start: v('start'), end: v('end') || v('start'), tags: v('btags') });
        if (k === 'goal') Object.assign(body, { monthly: toMinor(v('monthly')) || null, end: v('by') || null });
        if (k === 'paylater') Object.assign(body, { provider: v('prov'), instalments: Number(v('n')), every: v('every'), first: v('first') });
        try { await C.api('/api/finance/plans', { method: 'POST', body }); close(); S.planTab = k === 'paylater' ? 'paylater' : 'active'; await load('plans'); } catch (e) { C.toast(e.message, true); }
    };
}

// ---------- Google Sheet source ----------
// "2 h ago", "yesterday 21:54", "Mon 21:54", or a date further back.
const agoT = ts => { if (!ts) return ''; const s = (Date.now() - ts) / 1000; if (s < 90) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 6 * 3600) return `${Math.round(s / 3600)} h ago`; const d = new Date(ts); const t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 864e5); return days === 0 ? `today ${t}` : days === 1 ? `yesterday ${t}` : days < 7 ? `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${t}` : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };
function sheetCard(src, accounts) {
    const sh = src.sheet || {};
    if (!sh.connected) return `<div class="fin-card fin-src"><div class="fin-row-h"><b>Google Sheet bank feed</b><span class="tag dim">not connected</span></div>
      <p class="muted small">For banks with no API of their own (Santander, Amex, Barclaycard…): a bank-feed service such as GetBankFeed writes your transactions into your own Google Sheet a few times a day, and Finance reads it (read-only, with a Google service account you share the sheet with).</p>
      <button class="btn primary-ish" data-sh-connect>${C.icon('link')}Connect a sheet</button></div>`;
    const opts = v => `<option value="skip" ${v === 'skip' ? 'selected' : ''}>Skip</option><option value="new" ${!v || v === 'new' ? 'selected' : ''}>New account</option>${accounts.map(a => `<option value="${a.id}" ${v === a.id ? 'selected' : ''}>${C.esc(a.name)}</option>`).join('')}`;
    return `<div class="fin-card fin-src"><div class="fin-row-h"><b>Google Sheet bank feed</b><span class="tag ${sh.error ? 'flare' : 'kelp'}">${sh.error ? 'needs a look' : 'connected'}</span></div>
      <p class="muted small">Read as <code>${C.esc(sh.email)}</code>${sh.lastSync ? ` · read ${C.esc(agoT(sh.lastSync))}` : ''} · every 3 hours and when you open Finance.</p>
      ${sh.error ? `<p class="fin-warn small">${C.esc(sh.error)}</p>` : ''}
      <div class="fin-tabmap"><div class="muted small">Each tab of the sheet goes to</div>${sh.available.map(t => `<label class="fin-tabrow"><span>${C.esc(t)}</span><select data-tab="${C.esc(t)}">${opts(sh.tabs[t])}</select></label>`).join('')}</div>
      <div class="fin-acts fin-srcacts"><button class="btn" data-sh-sync>${C.icon('refresh')}Read now</button><button class="btn primary-ish" data-sh-save hidden>Save tabs</button><span class="sp"></span><button class="text-btn small danger" data-sh-off>Disconnect</button></div></div>`;
}
function wireSheet(el) {
    el.querySelector('[data-sh-connect]')?.addEventListener('click', () => {
        const { panel, close } = C.openDialog(`<h2>${C.icon('link')}Connect a Google Sheet</h2>
          <ol class="muted small fin-steps"><li>In Google Cloud, make a project, turn on the Google Sheets API, and create a service account. Add a key (JSON) and download it.</li><li>Share your bank-feed sheet with the service account's address as <b>Viewer</b>.</li><li>Paste the sheet's link and the key below. The key is kept encrypted on this box.</li></ol>
          <label class="fin-field">Sheet link<input name="sheet" placeholder="https://docs.google.com/spreadsheets/d/…"></label>
          <label class="fin-field">Service account key (JSON)<textarea name="key" rows="5" spellcheck="false"></textarea></label>
          <div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>Connect</button></div>`, { size: 'small' });
        C.$('[data-ok]', panel).onclick = async () => { try { await C.api('/api/finance/sources/sheet', { method: 'POST', body: { sheet: C.$('[name=sheet]', panel).value, key: C.$('[name=key]', panel).value } }); close(); C.toast('Connected. Choose an account for each tab.'); await load('accounts'); } catch (e) { C.toast(e.message, true); } };
    });
    // "Save tabs" shows once a tab's choice is changed.
    el.querySelectorAll('[data-tab]').forEach(s => s.addEventListener('change', () => { const b = el.querySelector('[data-sh-save]'); if (b) b.hidden = false; }));
    el.querySelector('[data-sh-save]')?.addEventListener('click', async () => { const tabs = {}; el.querySelectorAll('[data-tab]').forEach(s => { tabs[s.dataset.tab] = s.value; }); try { await C.api('/api/finance/sources/sheet/tabs', { method: 'POST', body: { tabs } }); C.toast('Saved. Reading the sheet…'); await load('accounts'); } catch (e) { C.toast(e.message, true); } });
    el.querySelector('[data-sh-sync]')?.addEventListener('click', async e => { const b = e.currentTarget; b.disabled = true; try { const r = await C.api('/api/finance/sources/sheet/sync', { method: 'POST', body: {} }); C.toast(r.error || `${r.added} new`, !!r.error); await load('accounts'); } catch (err) { C.toast(err.message, true); } finally { b.disabled = false; } });
    el.querySelector('[data-sh-off]')?.addEventListener('click', async () => { if (!(await C.confirmDialog({ title: 'Disconnect the sheet?', text: 'The key is deleted from this box; lines already read stay.', action: 'Disconnect' }))) return; try { await C.api('/api/finance/sources/sheet/disconnect', { method: 'POST', body: { confirm: true } }); await load('accounts'); } catch (e) { C.toast(e.message, true); } });
}

// ---------- chat ----------
let chatPoll = null;
// Speech to text where the browser has it (Safari and Chrome); the keyboard's own dictation works everywhere.
const SpeechRec = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null;
const CHAT_STARTERS = ['Help me label my spending', 'What if I go out tonight?', 'How am I doing this pay period?', 'Where could I cut back?', 'Plan a weekend away', 'What did nights out cost last month?'];
const CHAT_QUICK = ['Help me label', 'What if I…', 'Where could I cut back?', 'Make that a plan', 'How am I doing?'];
const chatTime = at => { const d = new Date(at); const today = new Date().toDateString() === d.toDateString(); return today ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };
async function renderChat(el) {
    clearTimeout(chatPoll);
    const r = await C.api('/api/finance/chat'); const cur = S.ov.homeCurrency;
    const card = m => { const p = m.plan; const st = m.planStatus; const lim = p.kind === 'limit'; return `<div class="fin-plancard ${st || ''}"><div class="t"><span>${C.esc(p.name)}</span><span>${C.esc(money(p.amount, cur, { whole: true }))}${lim ? '<small class="muted"> a pay period</small>' : ''}</span></div>
      ${p.tags?.length && (lim || p.name !== tagsName(p.tags)) ? `<div class="fin-pctags">${p.tags.map(t => `<span>#${C.esc(t)}</span>`).join(lim ? '<i>+</i>' : '')}</div>` : ''}
      <div class="r"><span>${lim ? (p.tags?.length ? (p.tags.length > 1 ? 'Lines with any of these, each counted once' : 'Lines with this tag') : C.esc(CATNAME(p.category))) + ` · warn at ${p.alertAt || 80}%` : p.kind === 'budget' ? `${C.esc(fmtDay(p.start || new Date().toISOString().slice(0, 10)))}${p.end && p.end !== p.start ? ` – ${C.esc(fmtDay(p.end))}` : ''}${p.tags?.length ? ' · your tagged lines' : ''}` : p.kind === 'goal' ? `${p.monthly ? `${C.esc(money(p.monthly, cur, { whole: true }))} a month` : 'Savings goal'}${p.end ? ` · by ${C.esc(fmtDay(p.end))}` : ''}` : `${C.esc(merchantTitle(p.provider || 'Pay later'))} · ${p.instalments || 3} instalments`}</span><span class="muted">${lim ? 'Limit' : p.kind === 'budget' ? 'Budget' : p.kind === 'goal' ? 'Savings goal' : 'Pay later'}</span></div>
      ${st === 'confirmed' ? `<div class="muted small">${lim ? 'Saved in Limits.' : 'Saved in Plans.'}</div>` : st === 'dismissed' ? '<div class="muted small">Not saved.</div>' : `<div class="fin-acts"><button class="mini y" data-cconf="${m.id}">${lim ? 'Set limit' : 'Confirm plan'}</button><button class="mini" data-cdis="${m.id}">Not now</button></div>`}</div>`; };
    el.innerHTML = `<div class="fin-chat">${r.messages.length ? r.messages.map((m, i, all) => m.role === 'system' ? `<div class="fin-sys">${C.esc(m.text)}</div>` : `<div class="fin-bub ${m.role === 'me' ? 'me' : 'pl'} ${m.queued ? 'queued' : ''}">${C.esc(m.text).replace(/\n/g, '<br>')}${m.queued ? '<span class="fin-q">Waiting: sent when this answer is done</span>' : ''}</div>${m.plan ? card(m) : ''}${m.lines?.length ? `<button class="fin-clines" data-clines="${C.esc(m.id)}">${C.icon('search')}Show ${m.lines.length === 1 ? 'this line' : `these ${m.lines.length} lines`}</button>` : ''}${all[i + 1]?.role !== m.role && m.at ? `<div class="fin-when ${m.role === 'me' ? 'me' : ''}">${m.role === 'me' ? '' : 'Finance · '}${C.esc(chatTime(m.at))}</div>` : ''}`).join('') : `<div class="fin-empty">${C.icon('claude')}<h3>Ask about your money</h3><p class="muted">Answers come from your own figures; a plan is only saved when you confirm it.</p><div class="fin-starters">${CHAT_STARTERS.map(s => `<button class="fin-starter" data-start="${C.esc(s)}">${C.esc(s)}</button>`).join('')}</div></div>`}
      ${r.pending ? `<div class="fin-bub pl typing" aria-label="Working it out">${C.icon('claude')}<span class="dots"><i></i><i></i><i></i></span><span class="muted small">Working it out from your figures</span></div>` : ''}${r.failed ? `<div class="fin-sys">${C.esc(r.failed)}</div>` : ''}</div>
      ${r.messages.length && !r.pending ? `<div class="fin-quick">${CHAT_QUICK.map(s => `<button class="fin-idea" data-start="${C.esc(s)}">${C.esc(s)}</button>`).join('')}</div>` : ''}
      <form class="fin-input" id="fin-chat-f"><input name="t" placeholder="${r.pending ? 'Add another; it goes when this answer is done' : 'Ask, tell it about a day, or a plan…'}" autocomplete="off">${SpeechRec ? `<button type="button" class="icon-btn fin-mic" data-mic aria-label="Speak">${C.icon('mic')}</button>` : ''}<button class="icon-btn" aria-label="Send">${C.icon('send')}</button></form>
      ${r.messages.length ? '<button class="text-btn fin-clear" data-cclear>Clear the chat</button>' : ''}`;
    const f = el.querySelector('#fin-chat-f');
    const mic = el.querySelector('[data-mic]');
    if (mic) mic.onclick = () => {
        if (mic._rec) { mic._rec.stop(); return; }
        const rec = new SpeechRec(); rec.lang = 'en-GB'; rec.interimResults = true; rec.continuous = false; mic._rec = rec; mic.classList.add('on');
        const before = f.t.value ? `${f.t.value} ` : '';
        rec.onresult = e => { f.t.value = before + [...e.results].map(x => x[0].transcript).join(''); };
        rec.onend = () => { mic._rec = null; mic.classList.remove('on'); f.t.focus(); };
        rec.onerror = e => { if (e.error !== 'aborted' && e.error !== 'no-speech') C.toast(e.error === 'not-allowed' ? 'Allow the microphone for this site to speak to Finance.' : `Speech: ${e.error}`, true); };
        try { rec.start(); } catch { mic._rec = null; mic.classList.remove('on'); }
    };
    el.querySelectorAll('[data-start]').forEach(b => b.onclick = () => { f.t.value = b.dataset.start.replace(/…$/, ' '); f.t.focus(); f.t.setSelectionRange(f.t.value.length, f.t.value.length); });
    f.onsubmit = async e => { e.preventDefault(); const t = f.t.value.trim(); if (!t) return; f.t.disabled = true; try { await C.api('/api/finance/chat', { method: 'POST', body: { text: t } }); } catch (err) { C.toast(err.message, true); } renderChat(el).catch(() => {}); };
    el.querySelectorAll('[data-cconf]').forEach(b => b.onclick = async () => { try { await C.api(`/api/finance/chat/${b.dataset.cconf}/confirm`, { method: 'POST', body: {} }); C.toast(b.textContent.includes('limit') ? 'Limit saved' : 'Plan saved'); renderChat(el); } catch (e) { C.toast(e.message, true); } });
    el.querySelectorAll('[data-cdis]').forEach(b => b.onclick = async () => { try { await C.api(`/api/finance/chat/${b.dataset.cdis}/dismiss`, { method: 'POST', body: {} }); renderChat(el); } catch (e) { C.toast(e.message, true); } });
    el.querySelector('[data-cclear]')?.addEventListener('click', async () => { if (!(await C.confirmDialog({ title: 'Clear the chat?', text: 'Plans you confirmed stay.', action: 'Clear' }))) return; await C.api('/api/finance/chat/clear', { method: 'POST', body: {} }); renderChat(el); });
    el.querySelectorAll('[data-clines]').forEach(b => b.onclick = () => {
        S.chatLines = b.dataset.clines; S.keepChat = true; S.cat = ''; S.tag = ''; S.q = ''; S.check = false; S.page = 0;
        if (el.closest('#dialog')) document.querySelector('#dialog .dialog-backdrop')?.click();
        load('spending').catch(e => C.toast(e.message, true));
    });
    // The lines the latest answer was about are highlighted in the Spending table beside a docked chat.
    chatHl = new Set([...r.messages].reverse().find(m => m.lines?.length)?.lines || []);
    document.querySelectorAll('#fin-body .fin-tr.ln').forEach(row => row.classList.toggle('hl', chatHl.has(row.dataset.tx)));
    // Scroll the chat's own box only: scrollIntoView also scrolls the page (and on iPhone the whole window), which
    // pushed the Finance header off the top.
    const box = el.querySelector('.fin-chat'); if (box && box.scrollHeight > box.clientHeight) box.scrollTop = box.scrollHeight;
    else if (!el.closest('.fin-chatsheet')) { const pg = document.getElementById('page-finance'); if (pg) pg.scrollTop = pg.scrollHeight; }
    // While an answer is on its way, look again every few seconds (only while this screen is open).
    if (r.pending) chatPoll = setTimeout(() => { if (el.isConnected && (el.closest('.fin-chatsheet') || (S.tab === 'chat' && !document.getElementById('page-finance')?.hidden))) renderChat(el).catch(() => {}); }, 4000);
}
const SEEN = 'porthole.finance.chatSeen';
async function chatDot() {
    const r = await C.api('/api/finance/chat'); const last = [...(r.messages || [])].reverse().find(m => m.role !== 'me' && m.role !== 'system');
    const dot = document.querySelector('#fin-ask .dot'); if (dot) dot.hidden = !(r.pending || (last && last.at > Number(localStorage.getItem(SEEN) || 0)));
}
// The chat as a sheet over any Finance tab (the chat button in the header; close it and open it again any time).
// On a wide screen the chat docks beside the page instead (the page narrows to make room), and stays open across tabs.
const dockable = () => window.matchMedia('(min-width: 1100px)').matches;
async function openChatDock(prefill = '') {
    const page = document.getElementById('page-finance'); if (!page) return;
    let dock = document.getElementById('fin-dock');
    if (!dock) {
        dock = document.createElement('aside'); dock.id = 'fin-dock'; dock.className = 'fin-dock'; dock.setAttribute('aria-label', 'Ask Finance');
        dock.innerHTML = `<div class="fin-row-h"><h2>${C.icon('claude')}Ask Finance</h2><button class="icon-btn" data-dclose aria-label="Close the chat">${C.icon('x')}</button></div>
          <p class="muted small" style="margin:0 0 10px">Your own figures, not advice. Anything it suggests becomes a plan only if you confirm it.</p>
          <div class="fin-chatsheet" data-chatbox></div>`;
        page.appendChild(dock);
        dock.querySelector('[data-dclose]').onclick = () => closeChatDock();
    }
    const was = page.classList.contains('fin-docked'); page.classList.add('fin-docked'); dock.hidden = false;
    document.getElementById('fin-ask')?.classList.add('on');
    const box = dock.querySelector('[data-chatbox]');
    await renderChat(box).catch(e => C.toast(e.message, true));
    const f = box.querySelector('#fin-chat-f'); if (f) { if (prefill) f.t.value = prefill; f.t.focus(); }
    if (!was) load().catch(() => {});   // the page is narrower now: lay the open tab out again
}
function closeChatDock() {
    const page = document.getElementById('page-finance'); const dock = document.getElementById('fin-dock');
    if (!dock || dock.hidden) return;
    dock.hidden = true; page?.classList.remove('fin-docked'); document.getElementById('fin-ask')?.classList.remove('on');
    chatHl = new Set(); clearTimeout(chatPoll);
    load().catch(() => {});
}
let chatHl = new Set();
async function openChatSheet(prefill = '') {
    localStorage.setItem(SEEN, String(Date.now())); const dot = document.querySelector('#fin-ask .dot'); if (dot) dot.hidden = true;
    if (dockable()) return openChatDock(prefill);
    const { panel, close } = C.openDialog(`<div class="fin-row-h" style="margin-bottom:6px"><h2 style="margin:0">${C.icon('claude')}Ask Finance</h2><button class="icon-btn" data-close aria-label="Close">${C.icon('x')}</button></div>
      <p class="muted small" style="margin:0 0 10px">Your own figures, not advice. Anything it suggests becomes a plan only if you confirm it.</p>
      <div class="fin-chatsheet" data-chatbox></div>`, { size: 'sheet' });
    const box = panel.querySelector('[data-chatbox]');
    await renderChat(box).catch(e => C.toast(e.message, true));
    const f = box.querySelector('#fin-chat-f'); if (f && prefill) { f.t.value = prefill; f.t.focus(); }
    const done = () => { if (S.tab === 'today' && !document.getElementById('page-finance')?.hidden) load('today').catch(() => {}); };
    panel.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', done));
    document.querySelector('#dialog .dialog-backdrop')?.addEventListener('click', done, { once: true });
    void close;
}

// ---------- donut (part of a whole: categories, wrappers) ----------
// Up to four slices plus "Everything else", in a fixed validated order (dataviz check: dark surface, CVD-safe). Labels
// sit beside it (colour is never the only cue). Tap or hover a slice or its row: the middle shows its amount and share;
// tap the same one again to open it (e.g. those lines in Spending).
const DONUT_C = ['#338ced', '#e76624', '#00a888', '#d28e05', '#6b7689'];
function donutParts(list, label) {
    const top = list.slice(0, 4).map(x => ({ key: x.key, label: label(x), value: x.value }));
    const rest = list.slice(4).reduce((a, x) => a + x.value, 0);
    if (rest > 0) top.push({ key: null, label: 'Everything else', value: rest });
    return top.filter(p => p.value > 0);
}
function donutHTML(parts, center, sub, cur, size = 150) {
    const tot = parts.reduce((a, p) => a + p.value, 0); if (!tot) return `<div class="fin-empty small muted">Nothing yet.</div>`;
    const r = 54, C2 = 2 * Math.PI * r; let off = 0;
    const segs = parts.map((p, i) => { const L = (p.value / tot) * C2; const s = `<circle class="seg" data-di="${i}" r="${r}" cx="75" cy="75" fill="none" stroke="${DONUT_C[i]}" stroke-width="20" stroke-dasharray="${Math.max(0.5, L - (parts.length > 1 ? 2.5 : 0)).toFixed(1)} ${C2.toFixed(1)}" stroke-dashoffset="${(-off).toFixed(1)}" transform="rotate(-90 75 75)"><title>${C.esc(p.label)}: ${C.esc(money(p.value, cur))}</title></circle>`; off += L; return s; }).join('');
    return `<div class="fin-donut" data-tot="${tot}"><svg viewBox="0 0 150 150" width="${size}" height="${size}" role="img" aria-label="${C.esc(sub)}">${segs}<text class="c1" x="75" y="72" text-anchor="middle">${C.esc(center)}</text><text class="c2" x="75" y="91" text-anchor="middle">${C.esc(sub)}</text></svg>
      <div class="fin-dleg">${parts.map((p, i) => `<button data-di="${i}"><i style="background:${DONUT_C[i]}"></i><span>${C.esc(p.label)}</span><b>${C.esc(money(p.value, cur, { whole: true }))}</b><em>${Math.round((p.value / tot) * 100)}%</em></button>`).join('')}</div></div>`;
}
function wireDonut(root, parts, center, sub, cur, onOpen) {
    const box = root.querySelector('.fin-donut'); if (!box) return; const tot = Number(box.dataset.tot) || 1;
    let sel = null; const c1 = box.querySelector('.c1'), c2 = box.querySelector('.c2');
    const show = i => {
        box.querySelectorAll('[data-di]').forEach(e => e.classList.toggle('dim', i !== null && Number(e.dataset.di) !== i));
        if (i === null) { c1.textContent = center; c2.textContent = sub; return; }
        c1.textContent = money(parts[i].value, cur, { whole: true }); c2.textContent = `${parts[i].label.slice(0, 16)} · ${Math.round((parts[i].value / tot) * 100)}%`;
    };
    box.querySelectorAll('[data-di]').forEach(e => {
        const i = Number(e.dataset.di);
        e.addEventListener('mouseenter', () => { if (sel === null) show(i); });
        e.addEventListener('mouseleave', () => { if (sel === null) show(null); });
        e.addEventListener('click', () => { if (sel === i && onOpen && parts[i].key !== null) { onOpen(parts[i]); return; } sel = sel === i ? null : i; show(sel); });
    });
}

// ---------- Today (what Finance opens on): a quick check in the moment ----------
// What is left today (or tonight), this week and until payday, each against where a usual day would be by now; "can I
// afford…?" (it changes nothing, it only shows the effect); where it has gone today / this week / this pay period
// against the usual; a night out as it happens; yesterday's lines waiting for a tag; the latest payments. Why a pay
// period went over, and the ways back, open from one line (a sheet), so Today stays a glance.
let todaySpan = 'week', todayBills = false, affordAmt = null;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const longDay = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
const YDONE = 'finance-tagged-days';
const ydone = () => { try { return JSON.parse(localStorage.getItem(YDONE) || '[]'); } catch { return []; } };
function gaugeHTML(label, g, cur, { main = false, sub = '', spentLabel = '' } = {}) {
    if (!g) return '';
    // Nothing left to share (the pay period is already over): spent so far against a usual day or week by now.
    if (g.budget === 0 && spentLabel) {
        const mx = Math.max(g.spent, g.usual || 0, 1); const st = g.usual && g.spent > g.usual * 1.1 + 100 ? 'over' : g.usual && g.spent > g.usual * 0.85 ? 'tight' : 'calm';
        return `<div class="fin-g ${main ? 'main' : ''} ${st}"><div class="l">${C.esc(spentLabel)}</div><div class="v">${C.esc(money(g.spent, cur, { whole: true }))}</div><div class="of">${g.usual ? `usual${main ? ' by now' : ''} ${C.esc(money(g.usual, cur, { whole: true }))}` : 'nothing usual yet'}</div>
          <div class="fin-gbar"><i style="width:${Math.round((g.spent / mx) * 100)}%"></i>${g.usual ? `<u style="left:${Math.round((g.usual / mx) * 100)}%" title="A usual ${C.esc(label.toLowerCase())} by now"></u>` : ''}</div></div>`;
    }
    const left = g.left; const budget = g.budget ?? null;
    const used = budget ? Math.min(1, Math.max(0, (budget - left) / budget)) : left < 0 ? 1 : (g.mark ?? 0);
    const state = left < 0 ? 'over' : budget && left < budget * 0.15 ? 'tight' : '';
    const v = left < 0 ? `−${money(-left, cur, { whole: true })}` : money(left, cur, { whole: true });
    return `<div class="fin-g ${main ? 'main' : ''} ${state}"><div class="l">${C.esc(label)}</div><div class="v">${C.esc(v)}</div><div class="of">${sub}</div>
      <div class="fin-gbar"><i style="width:${Math.round(used * 100)}%"></i>${g.mark !== null && g.mark !== undefined ? `<u style="left:${Math.round(Math.min(1, g.mark) * 100)}%" title="Where you'd usually be by now"></u>` : ''}</div></div>`;
}
function affordHTML(t, a, cur) {
    const G = t.gauges; const night = !!t.night;
    const first = night ? (G.day ? G.day.left - t.night.keep : null) : G.day?.left ?? null;
    // With nothing left to share out (the period is already over), only "to payday" means anything.
    const empty = G.day?.budget === 0 && G.week?.budget === 0;
    const rows = (empty ? [['To payday', G.payday?.left ?? null]] : [[night ? 'Tonight' : 'Today', first], ['This week', G.week?.left ?? null], ['To payday', G.payday?.left ?? null]]).filter(r => r[1] !== null);
    if (!rows.length) return '';
    const fmt = v => (v < 0 ? `${money(-v, cur, { whole: true })} over` : `${money(v, cur, { whole: true })} left`);
    const fits = rows.map(r => r[1] - a >= 0);
    let head, cls, note = '';
    const firstName = night ? 'tonight\'s' : 'today\'s';
    if (fits[0]) { head = `Fits: ${money(rows[0][1] - a, cur, { whole: true })} left ${night ? 'tonight' : 'today'} after it`; cls = 'ok'; }
    else if (fits[1] !== false && rows[1]) { head = `${money(a - Math.max(0, rows[0][1]), cur, { whole: true })} past ${firstName} budget`; cls = 'tight'; note = 'Fine for the week: the rest of it would be a little tighter.'; }
    else if (fits[2] !== false && rows[2]) { head = `Over this week's budget by ${money(a - Math.max(0, rows[1][1]), cur, { whole: true })}`; cls = 'tight'; note = 'Still within what is left until payday.'; }
    else { head = `${money(a - Math.max(0, rows[rows.length - 1][1]), cur, { whole: true })} more than is left until payday`; cls = 'over'; note = t.payday ? `Payday is ${longDay(t.payday)}${t.daysLeft <= 7 ? `, in ${t.daysLeft} day${t.daysLeft === 1 ? '' : 's'}` : ''}: could it wait?` : ''; }
    return `<div class="fin-card fin-afres ${cls}"><b>${C.esc(head)}</b>
      <div class="fin-after">${rows.map(r => `<span class="muted">${C.esc(r[0])}</span><s>${C.esc(fmt(r[1]))}</s><b class="${r[1] - a < 0 ? 'fin-down' : ''}">${C.esc(fmt(r[1] - a))}</b>`).join('')}</div>
      ${note ? `<div class="muted small" style="margin-top:8px">${C.esc(note)}</div>` : ''}
      <div class="fin-quick"><button data-afask>${C.icon('chat')}Ask about it</button><button data-afclear>Done</button></div></div>`;
}
async function renderToday(el) {
    const t = await fget('/api/finance/today');
    if (!t?.spend || !t.week || !t.cats) return;   // an older cached answer: the fresh one follows
    if (S.tab !== 'today') return;   // another tab was opened while this loaded
    const cur = t.homeCurrency; const G = t.gauges || {};
    const clock = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
    const isToday = t.day === new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const nt = t.night;
    // Gauges: today (tonight on a night out, keeping back the usual taxi home), this week, until payday.
    const first = nt && G.day ? gaugeHTML('Left tonight', { ...G.day, left: G.day.left - nt.keep }, cur, { main: true, spentLabel: 'Spent today', sub: nt.keep ? `keeps ${C.esc(money(nt.keep, cur, { whole: true }))} for the taxi` : `of ${C.esc(money(G.day.budget, cur, { whole: true }))} today` })
        : gaugeHTML('Left today', G.day, cur, { main: true, spentLabel: 'Spent today', sub: G.day ? `of ${C.esc(money(G.day.budget, cur, { whole: true }))} · spent ${C.esc(money(G.day.spent, cur, { whole: true }))}` : '' });
    const gauges = G.day || G.week || G.payday ? `<div class="fin-gauges">${first}${gaugeHTML('This week', G.week, cur, { spentLabel: 'This week', sub: G.week ? `of ${C.esc(money(G.week.budget, cur, { whole: true }))}` : '' })}${gaugeHTML('To payday', G.payday, cur, { sub: G.payday ? `${G.payday.daysLeft} day${G.payday.daysLeft === 1 ? '' : 's'}` : '' })}</div>
      <div class="muted small fin-gnote">${G.day && G.day.budget === 0 ? 'Nothing is left to share out until payday, so today and the week show what you\'ve spent against a usual day and week by now.' : G.day && G.day.left < 0 ? `${C.esc(money(-G.day.left, cur, { whole: true }))} past today's share.` : G.week && G.week.mark !== null && G.week.budget && (G.week.spent / G.week.budget) > G.week.mark + 0.1 ? 'Ahead of a usual week.' : 'The white mark is where a usual day or week would be by now.'}${G.week?.set ? '' : ' <button class="linkish" data-wkset>Set a weekly budget</button>'}</div>`
        : `<p class="muted small">${t.incomeSet ? 'No pay seen yet, so there is nothing to measure against.' : 'Set your main income in Settings to see what is left.'}</p>`;
    // Where it has gone.
    const spanKey = { day: 'day', week: 'week', period: 'period' }[todaySpan] || 'week';
    const part = t.cats[spanKey][todayBills ? 'all' : 'noBills'];
    const parts = donutParts(part.list.map(x => ({ key: x.category || '', value: x.spent })), x => catOf(x.key || null).title);
    const usualOf = k => part.list.find(x => (x.category || '') === k)?.usual ?? null;
    const rowsHTML = `<div class="fin-tcats">${parts.map((p, i) => { const u = p.key !== null ? usualOf(p.key) : null; const mx = Math.max(p.value, u || 0, 1); return `<button data-di="${i}" class="fin-tcat"><i style="background:${DONUT_C[i]}"></i><span class="n">${C.esc(p.label)}</span><b>${C.esc(money(p.value, cur, { whole: true }))}</b>
        <span class="sub"><span class="fin-gbar small"><i style="width:${Math.round((p.value / mx) * 100)}%;background:${u !== null && p.value > u * 1.1 + 100 ? 'var(--flare)' : DONUT_C[i]}"></i>${u ? `<u style="left:${Math.round((u / mx) * 100)}%"></u>` : ''}</span><em>${u === null ? '' : p.value > u * 1.1 + 100 ? `${C.esc(money(p.value - u, cur, { whole: true }))} over usual` : p.value < u * 0.9 - 100 ? `${C.esc(money(u - p.value, cur, { whole: true }))} under usual` : 'about usual'}</em></span></button>`; }).join('')}</div>`;
    const spanSub = { day: 'today', week: 'this week', period: `since ${fmtDay(t.periodStart)}` }[spanKey];
    const donut = parts.length ? donutHTML(parts, money(part.total, cur, { whole: true }), spanSub, cur, 118).replace(/<div class="fin-dleg">[\s\S]*<\/div><\/div>$/, `${rowsHTML}</div>`) : `<p class="muted small" style="margin:4px 2px">Nothing ${spanKey === 'day' ? 'today' : 'yet'}.</p>`;
    // Latest payments: the last few, with moves between their own accounts folded into one line.
    const wide = el.clientWidth >= 760;   // a desk: three columns, so room for more of the latest
    const recent = (nt ? nt.lines : t.lines).filter(x => x.kind !== 'transfer').slice(0, nt || wide ? 8 : 5);
    const moves = t.lines.filter(x => x.kind === 'transfer' && x.date === t.day).length;
    // Tag yesterday?
    const y = t.yesterday && !ydone().includes(t.yesterday.date) ? t.yesterday : null;
    // Three columns on a wide screen (what you decide with / where it's gone / what wants an answer); one column,
    // in this order, on a phone.
    el.innerHTML = `
      <div class="fin-today"><div class="fin-dayline fin-row-h"><b>${C.esc(isToday ? `${longDay(t.day)} ${clock}` : longDay(t.day))}</b><span class="muted small">${t.payday ? (t.payday === t.day ? 'payday today' : `payday in ${t.daysLeft} day${t.daysLeft === 1 ? '' : 's'}`) : ''}${nt && nt.first ? ` · out since ${C.esc(nt.first)}` : ''}</span></div>
      <div class="fin-tgrid"><div class="fin-tcol a">
      ${nt ? `<div class="fin-card fin-tnight"><div class="fin-row-h"><div><div class="small fin-nl">Tonight</div><div class="fin-big">${C.esc(money(nt.total, cur))}</div></div><div style="text-align:right">${nt.usual ? `<div class="muted small">a usual night</div><b>${C.esc(money(nt.usual, cur, { whole: true }))}</b>` : ''}</div></div>
        <div class="fin-pace">${(() => { const mx = Math.max(1, ...nt.hours.map(h => Math.max(h.spent, h.usual))); return nt.hours.map(h => `<div title="${h.hour}:00 · ${C.esc(money(h.spent, cur))}${h.usual ? `, usually ${C.esc(money(h.usual, cur, { whole: true }))}` : ''}"><span class="bars"><i class="u" style="height:${Math.round((h.usual / mx) * 44)}px"></i><i style="height:${Math.round((h.spent / mx) * 44)}px"></i></span>${h.hour === 0 ? '12' : h.hour > 12 ? h.hour - 12 : h.hour}</div>`).join(''); })()}</div>
        <div class="muted small" style="margin-top:6px">${nt.places} place${nt.places === 1 ? '' : 's'}${nt.taxis ? ` · ${C.esc(money(nt.taxis, cur))} on taxis` : nt.usualTaxi ? ` · a taxi home is usually about ${C.esc(money(nt.usualTaxi, cur, { whole: true }))}` : ''}</div></div>` : ''}
      ${gauges}
      ${t.over ? `<button class="fin-overline" data-why>${C.icon('info')}<span>Over by <b>${C.esc(money(t.over, cur, { whole: true }))}</b> until payday.</span><span class="brass">Why, and ways back ›</span></button>` : ''}
      <div class="fin-afford"><span class="q">${nt ? 'Another round?' : 'Can I afford…'}</span><span class="amt">${(nt ? [600, 1200, 2000] : [1000, 2500, 5000]).map(a => `<button data-af="${a}" class="${affordAmt === a ? 'on' : ''}">${C.esc(money(a, cur, { whole: true }))}</button>`).join('')}<button data-afcustom class="${affordAmt !== null && ![600, 1200, 2000, 1000, 2500, 5000].includes(affordAmt) ? 'on' : ''}">£…</button></span></div>
      <div data-afres>${affordAmt !== null ? affordHTML(t, affordAmt, cur) : ''}</div></div>
      <div class="fin-tcol b"><div class="fin-h2 fin-row-h"><span>Where it's gone</span><div class="fin-tg small" data-span>${[['day', 'Today'], ['week', 'Week'], ['period', 'Pay period']].map(([k, l]) => `<button data-v="${k}" class="${spanKey === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="fin-card fin-where">${donut}
        <div class="fin-row-h" style="margin-top:8px"><span class="muted small">${todayBills ? 'With rent and bills.' : 'Rent and bills left out.'} Tap one for its lines.</span><button class="fin-pill ${todayBills ? 'on' : ''}" data-bills role="switch" aria-checked="${todayBills}"><span class="k"></span>Bills</button></div></div>
      <div class="fin-h2 fin-row-h"><span>${nt ? 'Tonight\'s payments' : 'Latest'}</span><button class="text-btn small" data-golines>All of it ›</button></div>
      ${recent.length || moves ? `<div class="fin-card fin-list">${recent.map(txRow).join('')}${moves ? `<button class="fin-moves" data-moves>${C.icon('refresh')}<span>${moves} move${moves === 1 ? '' : 's'} between your accounts today</span><span class="muted small">not spending</span></button>` : ''}</div>` : '<p class="muted small" style="margin:0 2px 12px">Nothing in the last few days.</p>'}
      </div><div class="fin-tcol c">
      ${y ? `<div class="fin-card fin-ytag"><div class="fin-row-h"><b>Tag ${y.night ? 'last night' : 'yesterday'}?</b><button class="icon-btn" data-ynot aria-label="Not now">${C.icon('x')}</button></div>
        <div class="muted small">${y.untagged} of ${y.count} payment${y.count === 1 ? '' : 's'} on ${C.esc(fmtDay(y.date))} have no tag yet · ${C.esc(money(y.total, cur))}</div>
        <div class="fin-quick">${y.tags.map(g => `<button data-ytag="${C.esc(g)}">#${C.esc(g)}</button>`).join('')}<button data-ynew>＋ New tag</button><button class="b" data-ytalk>${C.icon('chat')}Talk about it</button></div></div>` : ''}
      ${t.coming.length ? `<div class="fin-h2">Coming up</div><div class="fin-card fin-list">${t.coming.map(b => `<div class="fin-coming"><div><div>${C.esc(b.name)}</div><div class="muted small">${C.esc(fmtDay(b.date))}</div></div><div class="a ${b.income ? 'fin-up' : ''}">${b.income ? '+' : ''}${C.esc(money(b.amount, cur, { whole: !!b.income }))}</div></div>`).join('')}</div>` : ''}
      <div data-checkins></div></div></div></div>`;
    const re = () => renderToday(el).catch(() => {});
    el.querySelector('[data-golines]').onclick = () => { S.cat = ''; S.tag = ''; S.q = ''; S.check = false; load('spending'); };
    el.querySelectorAll('.fin-tcol.b [data-tx]').forEach(b => b.onclick = () => openTx(b.dataset.tx));   // Latest: the line's details, receipt included
    el.querySelector('[data-moves]')?.addEventListener('click', () => { S.cat = 'transfer'; S.tag = ''; S.q = ''; S.check = false; load('spending'); });
    el.querySelectorAll('[data-span] button').forEach(b => b.onclick = () => { todaySpan = b.dataset.v; re(); });
    el.querySelector('[data-bills]').onclick = () => { todayBills = !todayBills; re(); };
    if (parts.length) wireDonut(el, parts, money(part.total, cur, { whole: true }), spanSub, cur, p => { S.cat = p.key; S.tag = ''; S.q = ''; S.check = !p.key; load('spending'); });
    el.querySelector('[data-why]')?.addEventListener('click', () => overDialog(t, cur));
    el.querySelector('[data-wkset]')?.addEventListener('click', () => load('settings'));
    // Can I afford…
    el.querySelectorAll('[data-af]').forEach(b => b.onclick = () => { const a = Number(b.dataset.af); affordAmt = affordAmt === a ? null : a; re(); });
    el.querySelector('[data-afcustom]').onclick = async () => { const v = await ask('Can I afford…', 'Amount', affordAmt ? (affordAmt / 100).toFixed(2) : ''); const a = toMinor(v); if (a > 0) { affordAmt = a; re(); } };
    el.querySelector('[data-afclear]')?.addEventListener('click', () => { affordAmt = null; re(); });
    el.querySelector('[data-afask]')?.addEventListener('click', () => openChatSheet(`Can I afford ${money(affordAmt, cur)} ${nt ? 'tonight' : 'today'}? It's for `));
    // Tag yesterday?
    if (y) {
        const hide = () => { localStorage.setItem(YDONE, JSON.stringify([...ydone(), y.date].slice(-14))); re(); };
        const tag = async g => { try { const r = await C.api(`/api/finance/day/${y.date}/tag`, { method: 'POST', body: { tag: g, night: y.night } }); C.toast(`Tagged ${r.tagged} line${r.tagged === 1 ? '' : 's'} #${r.tag}.`); lastWrite = Date.now(); hide(); } catch (e) { C.toast(e.message, true); } };
        el.querySelectorAll('[data-ytag]').forEach(b => b.onclick = () => tag(b.dataset.ytag));
        el.querySelector('[data-ynew]').onclick = async () => { const g = await ask(`Tag ${y.night ? 'last night' : 'yesterday'}`, 'Tag', ''); if (g) tag(g.replace(/^#/, '')); };
        el.querySelector('[data-ytalk]').onclick = () => openChatSheet(`About ${y.night ? 'last night' : 'yesterday'} (${y.date}): `);
        el.querySelector('[data-ynot]').onclick = hide;
    }
    checkinCards(el).catch(() => {});
    clearTimeout(chatPoll);
}
// Why the pay period is over, and options that would free money up (information; the choice is theirs).
function overDialog(t, cur) {
    const { panel, close } = C.openDialog(`<h2>Over by ${C.esc(money(t.over, cur, { whole: true }))}</h2>
      <p class="muted small">Until payday${t.payday ? ` on ${C.esc(longDay(t.payday))}` : ''}, after your saving and plans.${t.above.length ? ` More than usual so far: ${t.above.map(a => `${C.esc(catOf(a.category).title.toLowerCase())} ${C.esc(money(a.spent, cur, { whole: true }))} (usually about ${C.esc(money(a.usual, cur, { whole: true }))} by now)`).join(', ')}.` : ''}</p>
      ${t.options.length ? `<div class="fin-h2">Ways back <span class="muted small">your choice</span></div><div class="fin-card fin-list">${t.options.map(o => `<button class="fin-opt" data-opt="${C.esc(o.id)}"><div><div>${C.esc(o.text)}</div><div class="muted small">${C.esc(o.detail)}</div></div><b>+${C.esc(money(o.frees, cur, { whole: true }))}</b></button>`).join('')}</div>` : ''}
      <div class="buttons"><button data-close>Close</button><button class="primary" data-overview>Open Overview</button></div>`, { size: 'small' });
    panel.querySelectorAll('[data-opt]').forEach(b => b.onclick = () => { const o = t.options.find(x => x.id === b.dataset.opt); close(); if (o.category) { S.cat = o.category; S.tag = ''; S.q = ''; S.check = false; load('spending'); } else if (o.plan) load('plans'); else load('settings'); });
    panel.querySelector('[data-overview]').onclick = () => { close(); load('overview'); };
}

// ---------- check-ins ----------
async function checkinCards(el) {
    const box = el.querySelector('[data-checkins]'); if (!box) return;
    const { checkins } = await C.api('/api/finance/checkins');
    box.innerHTML = checkins.map(q => `<div class="fin-card fin-ci"><div class="fin-bub pl">${C.esc(q.question)}</div>
      <div class="fin-chips">${q.options.map(o => `<button class="fin-chip" data-cio="${q.id}" data-v="${C.esc(o)}">${C.esc(o)}</button>`).join('')}<button class="fin-chip" data-cis="${q.id}">Skip</button></div>
      ${q.kind === 'night' ? `<form class="fin-row" data-cif="${q.id}"><input name="t" placeholder="e.g. Sam's birthday, 6 of us" maxlength="200"><button class="btn">Save</button></form>` : ''}</div>`).join('');
    const send = async (id, body) => { try { await C.api(`/api/finance/checkins/${id}`, { method: 'POST', body }); C.toast('Thanks, tagged'); checkinCards(el); } catch (e) { C.toast(e.message, true); } };
    box.querySelectorAll('[data-cio]').forEach(b => b.onclick = () => { const f = box.querySelector(`[data-cif="${b.dataset.cio}"]`); send(b.dataset.cio, { option: b.dataset.v, text: f?.t.value.trim() || '' }); });
    box.querySelectorAll('[data-cis]').forEach(b => b.onclick = () => send(b.dataset.cis, { skip: true }));
    box.querySelectorAll('[data-cif]').forEach(f => f.onsubmit = e => { e.preventDefault(); send(f.dataset.cif, { option: '', text: f.t.value.trim() }); });
}

// ---------- agents (Settings) ----------
async function agentCard(el) {
    const box = el.querySelector('[data-agents]'); if (!box) return;
    const r = await C.api('/api/finance/agent');
    const st = j => j.status === 'running' ? '<span class="tag kelp">running</span>' : j.status === 'paused' ? `<span class="tag brass">paused · carries on ${j.nextTry ? C.esc(new Date(j.nextTry).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })) : 'later'}</span>` : j.status === 'done' ? '<span class="tag dim">done</span>' : j.status === 'failed' ? '<span class="tag flare">stopped</span>' : '';
    const conn = r.connectors;
    box.innerHTML = `<h3>Agents</h3><p class="muted small">They work on your own figures with the Finance tools only: they can place merchants, tag lines and save what they read in email, never move money, and never see the ledger or your keys.</p>
      ${conn && !conn.mail ? `<div class="fin-alert fin-card">${C.icon('info')}<span><b>No mail connector.</b> To read receipts, bills and pay-later emails, connect Gmail or Outlook in the Claude app (Settings → Connectors) for the account the box's agents use, then run it again.</span></div>` : ''}
      ${r.jobs.filter(j => j.kind !== 'chat').map(j => `<div class="fin-job"><div><b>${C.esc(j.title)}</b> ${st(j)}<div class="muted small">${j.summary ? C.esc(j.summary) : j.note ? C.esc(j.note) : j.reason ? C.esc(j.reason) : j.kind === 'email' ? 'Uses your mail connector (Claude app). Reads only shops, billers and pay-later emails, and keeps only amounts, dates and item names.' : (JOB_IDLE[j.kind] || (k => k))(r.toCheck)}${j.kind === 'email' && j.cursor ? ` · read up to ${C.esc(j.cursor)}` : ''}</div></div><button class="btn" data-job="${j.kind}" ${j.status === 'running' ? 'disabled' : ''}>${j.status === 'paused' ? 'Carry on now' : 'Run'}</button></div>`).join('')}`;
    box.querySelectorAll('[data-job]').forEach(b => b.onclick = async () => { b.disabled = true; try { await C.api(`/api/finance/agent/${b.dataset.job}`, { method: 'POST', body: {} }); C.toast('Started. It works in the background.'); agentCard(el); } catch (e) { b.disabled = false; C.toast(e.message, true); } });
}

// ---------- iPhone Shortcuts (Settings): presets made on the Shortcuts page's engine ----------
const PRESETS = {
    tap: { title: 'Log Apple Pay taps', trigger: { kind: 'wallet', detail: '' }, calls: [{ action: 'finance.tap' }], ending: 'none', note: 'Every Apple Pay payment lands in Finance at once (night-out alerts work for that card too); the bank line folds into it later.' },
    left: { title: 'How much left', trigger: { kind: 'button', detail: 'How much left' }, calls: [{ action: 'finance.left' }], ending: 'show', note: 'Siri or the Action button: what is left until payday.' },
};
async function shortcutCard(el) {
    const box = el.querySelector('[data-shortcuts]'); if (!box) return;
    const r = await C.api('/api/finance/shortcut');
    const accOpts = v => `<option value="any" ${!v || v === 'any' ? 'selected' : ''}>Any account (a card wrapper, e.g. Curve)</option>${r.accounts.map(a => `<option value="${a.id}" ${v === a.id ? 'selected' : ''}>${C.esc(a.name)}</option>`).join('')}`;
    box.innerHTML = `<h3>${C.icon('zap')}iPhone Shortcuts</h3>
      <p class="muted small">Make one in a tap; the steps to build it on your iPhone come up straight away. Manage them, or design others with an agent, under More → Shortcuts.</p>
      <div class="fin-acts"><button class="btn" data-preset="tap">${C.icon('plus')}Log Apple Pay taps</button><button class="btn" data-preset="left">${C.icon('plus')}How much left?</button><button class="text-btn" data-goshortcuts>All Shortcuts</button></div>
      ${r.seen.length ? `<div class="fin-tok"><b>Cards seen</b><p class="muted small">Which account each card's payments land in, so a tap and the bank's line are matched.</p><div class="fin-tabs">${r.seen.map(c => `<label class="fin-field small">${C.esc(c)}<select data-card="${C.esc(c)}">${accOpts(r.cards[c])}</select></label>`).join('')}</div><button class="btn" data-cardsave>Save cards</button></div>` : ''}`;
    box.querySelectorAll('[data-preset]').forEach(b => b.onclick = async () => { try { const sc = await C.shortcutsUI(); const x = await C.api('/api/shortcuts', { method: 'POST', body: PRESETS[b.dataset.preset] }); sc.showRecipe(x.recipe.title, x.steps, { fresh: true }); } catch (e) { C.toast(e.message, true); } });
    box.querySelector('[data-goshortcuts]').onclick = () => { C.go('more'); C.push('shortcuts'); };
    box.querySelector('[data-cardsave]')?.addEventListener('click', async () => { const cards = {}; box.querySelectorAll('[data-card]').forEach(s => { cards[s.dataset.card] = s.value; }); try { await C.api('/api/finance/shortcut/cards', { method: 'POST', body: { cards } }); C.toast('Saved'); } catch (e) { C.toast(e.message, true); } });
}

// ---------- investments and strategy ----------
const KIND_T = { fund: 'Funds', stock: 'Shares', crypto: 'Crypto', cash: 'Cash', pension: 'Pension', property: 'Property', other: 'Other' };
const KIND_C = { fund: 'var(--dock)', stock: '#B38CFF', crypto: 'var(--brass)', cash: 'var(--kelp)', pension: '#2EC4B6', property: '#FF7AA8', other: 'var(--mist)' };
const WRAP_T = { isa: 'ISA', lisa: 'Lifetime ISA', sipp: 'Pension (SIPP)', gia: 'General account', none: '' };
function valueLine(hist, cur) {
    if (hist.length < 2) return '<p class="muted small">The line fills in day by day from here.</p>';
    const W = 340, H = 96, pad = 4; const vals = hist.flatMap(h => [h.value, h.cost ?? h.value]); const lo = Math.min(...vals) * 0.98, hi = Math.max(...vals) * 1.02 || 1;
    const x = i => pad + (i / (hist.length - 1)) * (W - pad * 2); const y = v => H - 14 - ((v - lo) / (hi - lo || 1)) * (H - 24);
    const line = k => hist.map((h, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(h[k] ?? h.value).toFixed(1)}`).join(' ');
    return `<svg class="fin-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Value over time, ending at ${C.esc(money(hist[hist.length - 1].value, cur, { whole: true }))}">
      ${hist.some(h => h.cost !== null) ? `<path d="${line('cost')}" fill="none" stroke="var(--mist)" stroke-width="1.5" stroke-dasharray="3 3"/>` : ''}<path d="${line('value')}" fill="none" stroke="var(--kelp)" stroke-width="2" stroke-linejoin="round"/>
      <text x="${pad}" y="${H - 2}" class="ax">${C.esc(fmtDay(hist[0].day))}</text><text x="${W - pad}" y="${H - 2}" class="ax" text-anchor="end">${C.esc(fmtDay(hist[hist.length - 1].day))}</text></svg>
      <div class="legend fin-leg"><span><i style="border-color:var(--kelp)"></i>Value</span>${hist.some(h => h.cost !== null) ? '<span><i class="d"></i>Paid in</span>' : ''}</div>`;
}
let investMix = 'wrapper';
const WRAP_L = { isa: 'ISA', lisa: 'Lifetime ISA', sipp: 'Pension', gia: 'General', none: 'Other' };
const fmtUnits = n => Number(n).toLocaleString('en-GB', { maximumFractionDigits: 4 });
const fmtPrice = p => (p >= 10000 ? `£${(p / 100).toLocaleString('en-GB', { maximumFractionDigits: 2 })}` : `${Number(p).toLocaleString('en-GB', { maximumFractionDigits: 3 })}p`);
const shortMoney = m => (m >= 1e6 ? `£${(m / 1e5).toFixed(1).replace(/\.0$/, '')}k` : money(m, S.ov.homeCurrency, { whole: true }));
const fmtAgoDays = t => { const d = Math.round((Date.now() - t) / 864e5); return d >= 60 ? `${Math.round(d / 30)} months ago` : `${d} days ago`; };
async function renderInvest(el) {
    const r = await fget('/api/finance/invest'); const cur = S.ov.homeCurrency; const src = r.sources;
    const mixParts = investMix === 'wrapper' ? donutParts((r.byWrapper || []).map(w => ({ key: w.wrapper, value: w.value })).sort((a, b) => b.value - a.value), x => WRAP_L[x.key]) : donutParts((r.mix || []).map(m => ({ key: m.kind, value: m.value })).sort((a, b) => b.value - a.value), x => KIND_T[x.key]);
    const units = r.holdings.filter(h => h.byUnits);
    const srcRow = (k, t, help) => src[k].connected
        ? `<div class="fin-job"><div><b>${t}</b> <span class="tag ${src[k].error ? 'flare' : 'kelp'}">${src[k].error ? 'needs a look' : 'connected'}</span>${src[k].wrapper && src[k].wrapper !== 'none' ? ` <span class="tag dim">${C.esc(WRAP_T[src[k].wrapper])}</span>` : ''}<div class="muted small">${src[k].error ? C.esc(src[k].error) : src[k].lastSync ? `Read ${C.esc(new Date(src[k].lastSync).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }))}` : ''}</div></div><button class="text-btn danger" data-indis="${k}">Disconnect</button></div>`
        : `<div class="fin-job"><div><b>${t}</b><div class="muted small">${help}</div></div><button class="btn primary-ish" data-incon="${k}">Connect</button></div>`;
    el.innerHTML = `
      <div class="fin-card fin-hero"><div class="muted">Investments and savings, value now</div>
        <div class="fin-big">${C.esc(money(r.value, cur))}</div>
        <div class="fin-sub">${r.cost !== null ? `<span>Paid in <b>${C.esc(money(r.cost, cur, { whole: true }))}</b>${r.coverage < 100 ? ` <span class="muted">(${r.coverage}% of holdings know it)</span>` : ''}</span><span>Change <b class="${r.change >= 0 ? 'fin-up' : 'fin-down'}">${r.change >= 0 ? '+' : '−'}${C.esc(money(Math.abs(r.change), cur, { whole: true }))} (${r.changePct}%)</b></span>` : '<span>Paid in not known yet</span>'}</div>
        ${valueLine(r.history, cur)}</div>
      ${r.value ? `<div class="fin-card"><div class="fin-toggles"><div class="fin-tg" data-mixby>${[['wrapper', 'Account type'], ['kind', 'Kind']].map(([k, l]) => `<button data-v="${k}" class="${investMix === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>${donutHTML(mixParts, shortMoney(r.value), 'invested', cur, 140)}</div>` : ''}
      <div class="fin-h2">Holdings</div>
      <div class="fin-card fin-list">${r.holdings.map(h => `<button class="fin-tx" data-hold="${h.id}"><span class="ico" style="color:${KIND_C[h.kind]}">${C.icon(h.kind === 'crypto' ? 'cpu' : h.kind === 'cash' ? 'anchor' : 'activity')}</span><span class="mid"><span class="t">${C.esc(h.name)}</span><span class="m">${h.wrapper !== 'none' ? `<span class="tag">${C.esc(WRAP_T[h.wrapper])}</span>` : `<span class="tag dim">${C.esc(KIND_T[h.kind])}</span>`}<span>${h.byUnits ? `${C.esc(fmtUnits(h.quantity))} units${h.unitPrice ? ` × ${C.esc(fmtPrice(h.unitPrice))}` : ''}` : C.esc(h.source === 'manual' ? 'value you entered' : `from ${{ t212: 'Trading 212', kraken: 'Kraken', coinbase: 'Coinbase' }[h.source] || h.source}, live`)}</span></span>${h.needsPrice ? '<span class="fin-psrc warn">needs a price: tap to enter one, or Check prices</span>' : h.byUnits && h.priceDay ? `<span class="fin-psrc">price ${C.esc(fmtDay(h.priceDay))} · ${C.esc(h.priceSrc === 'you' ? 'you entered it' : h.priceSrc || '')}</span>` : h.stale ? `<span class="fin-psrc warn">entered ${C.esc(fmtAgoDays(h.updated))} · update it?</span>` : ''}</span><span class="a">${C.esc(money(h.value, cur))}${h.change !== null && !h.needsPrice ? `<small class="${h.change >= 0 ? 'fin-up' : 'fin-down'}">${h.change >= 0 ? '+' : '−'}${C.esc(money(Math.abs(h.change), cur, { whole: true }))}</small>` : ''}</span></button>`).join('') || '<p class="muted fin-none">Nothing yet: connect a broker or exchange below, or add a holding by hand (a pension, a savings app, a fund elsewhere).</p>'}</div>
      ${units.length ? `<div class="fin-pricebar"><button class="btn" data-prices>${C.icon('refresh')}Check prices</button><span class="muted small">${units.filter(h => h.priceDay).length} of ${units.length} priced${units.some(h => h.priceDay) ? `, latest ${C.esc(fmtDay(units.map(h => h.priceDay).filter(Boolean).sort().pop()))}` : ''}</span></div>` : ''}
      <button class="fin-card fin-add" data-hadd>${C.icon('plus')}<span>Add a holding: units of a fund or shares, or a value</span></button>
      <div class="fin-card"><h3>Read-only keys</h3>${srcRow('t212', 'Trading 212', 'Invest and Stocks ISA. In the app: Settings → API → generate a key with only the account and portfolio permissions (no orders).')}${srcRow('kraken', 'Kraken', 'Settings → API → create a key with only “Query Funds”. No trading or withdrawals.')}${srcRow('coinbase', 'Coinbase', 'Settings → API (Coinbase Developer Platform) → create a key with only the View permission. No trade or transfer.')}<button class="text-btn" data-insync>${C.icon('refresh')}Read now</button></div>
      <div class="fin-h2">Strategy</div>
      <div class="fin-card fin-list">${r.strategy.checks.map(c => `<div class="fin-chk ${c.state}">${C.icon(c.state === 'ok' ? 'check' : c.state === 'warn' ? 'clock' : 'info')}<div><b>${C.esc(c.title)}</b><div class="muted small">${C.esc(c.text)}</div></div></div>`).join('')}</div>
      <form class="fin-card" id="fin-isa"><h3>ISA payments</h3><p class="muted small">Words in the payments that go into your ISA (e.g. “trading 212”, “vanguard”), and anything paid in this tax year that Finance can't see.</p><div class="fin-row"><input name="m" value="${C.esc((r.settings.isaMatch || []).join(', '))}" placeholder="trading 212"><input name="a" inputmode="decimal" placeholder="Added elsewhere (£)" value="${r.settings.isaAdded ? (r.settings.isaAdded / 100).toFixed(0) : ''}"><button class="btn">Save</button></div></form>
      <form class="fin-card" id="fin-wi"><h3>What if…</h3><div class="fin-row"><label class="fin-field">Each month (£)<input name="m" inputmode="decimal" value="150"></label><label class="fin-field">Years<input name="y" type="number" min="1" max="60" value="10"></label><label class="fin-field">Starting from (£)<input name="s" inputmode="decimal" value="0"></label></div><div data-wi></div></form>
      <p class="muted small fin-note">Figures here are information, not advice: Finance never says what to buy or sell. The value of investments can fall as well as rise, and past changes don't predict future ones.</p>`;
    const wi = el.querySelector('#fin-wi'); const runWi = async () => { const q = new URLSearchParams({ monthly: String(toMinor(wi.m.value) || 0), years: wi.y.value, start: String(toMinor(wi.s.value) || 0) }); const w = await C.api(`/api/finance/invest/whatif?${q}`); wi.querySelector('[data-wi]').innerHTML = `<div class="fin-night"><span>You'd put in</span><b>${C.esc(money(w.paidIn, cur, { whole: true }))}</b></div>${w.rows.map(x => `<div class="fin-night"><span>At ${x.rate}% a year</span><b>${C.esc(money(x.value, cur, { whole: true }))}</b></div>`).join('')}<p class="muted small">An illustration with steady growth, before fees and inflation; real returns go up and down.</p>`; };
    wi.oninput = () => { clearTimeout(wi._t); wi._t = setTimeout(() => runWi().catch(() => {}), 300); }; wi.onsubmit = e => e.preventDefault(); runWi().catch(() => {});
    el.querySelector('#fin-isa').onsubmit = async e => { e.preventDefault(); try { await C.api('/api/finance/invest/settings', { method: 'POST', body: { isaMatch: e.target.m.value, isaAdded: toMinor(e.target.a.value) || 0 } }); C.toast('Saved'); await load('invest'); } catch (err) { C.toast(err.message, true); } };
    el.querySelector('[data-insync]').onclick = async () => { try { await C.api('/api/finance/invest/sync', { method: 'POST', body: {} }); await load('invest'); } catch (e) { C.toast(e.message, true); } };
    el.querySelectorAll('[data-indis]').forEach(b => b.onclick = async () => { if (!(await C.confirmDialog({ title: 'Disconnect?', text: 'Its key is deleted from this box and its holdings are removed from Finance. Revoke the key at the provider too.', action: 'Disconnect' }))) return; try { await C.api(`/api/finance/invest/${b.dataset.indis}/disconnect`, { method: 'POST', body: { confirm: true } }); await load('invest'); } catch (e) { C.toast(e.message, true); } });
    el.querySelectorAll('[data-incon]').forEach(b => b.onclick = () => investConnect(b.dataset.incon));
    el.querySelector('[data-hadd]').onclick = () => holdingDialog();
    el.querySelectorAll('[data-mixby] button').forEach(b => b.onclick = () => { investMix = b.dataset.v; renderInvest(el).catch(() => {}); });
    wireDonut(el, mixParts, shortMoney(r.value), 'invested', cur, null);
    el.querySelector('[data-prices]')?.addEventListener('click', () => checkPrices());
    el.querySelectorAll('[data-hold]').forEach(b => b.onclick = () => holdingDialog(r.holdings.find(h => h.id === b.dataset.hold)));
}
function investConnect(kind) {
    const t212 = kind === 't212'; const cb = kind === 'coinbase';
    const { panel, close } = C.openDialog(`<h2>${C.icon('link')}Connect ${t212 ? 'Trading 212' : cb ? 'Coinbase' : 'Kraken'}</h2>
      <p class="muted small">${t212 ? 'Use a key with only the account and portfolio permissions.' : cb ? 'Use a key with only the View permission.' : 'Use a key with only “Query Funds”.'} Finance only reads. Kept encrypted on this box and used only by PlatOpypus itself.</p>
      <label class="fin-field">${cb ? 'Key name (organizations/…/apiKeys/…)' : 'API key'}<input name="k" autocomplete="off" spellcheck="false"></label>
      <label class="fin-field">${t212 ? 'API secret' : 'Private key'}${cb ? '<textarea name="s" rows="4" spellcheck="false"></textarea>' : '<input name="s" type="password" autocomplete="off" spellcheck="false">'}</label>
      ${t212 ? '<label class="fin-field">Account<select name="w"><option value="gia">Invest</option><option value="isa">Stocks ISA</option></select></label><label class="fin-field">Environment<select name="e"><option value="live">Live</option><option value="demo">Practice (demo)</option></select></label>' : ''}
      <div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>Connect</button></div>`, { size: 'small' });
    C.$('[data-ok]', panel).onclick = async () => { const b = C.$('[data-ok]', panel); b.disabled = true; try { await C.api(`/api/finance/invest/${kind}`, { method: 'POST', body: { key: C.$('[name=k]', panel).value, secret: C.$('[name=s]', panel).value, wrapper: C.$('[name=w]', panel)?.value, env: C.$('[name=e]', panel)?.value } }); close(); await load('invest'); } catch (e) { b.disabled = false; C.toast(e.message, true); } };
}
// The price checker: a separate agent with web search that is given only fund names and ISINs or tickers.
async function checkPrices(quiet = false) {
    if (!quiet && !(await C.confirmDialog({ title: 'Check prices on the web?', text: 'A separate agent looks up the latest price per unit for each fund or share you hold by units. It is given only their names and ISINs or tickers, never your units, values or anything else, and it can only save prices.', action: 'Check prices' }))) return;
    try { await C.api('/api/finance/agent/prices', { method: 'POST', body: {} }); C.toast('Checking prices. They appear here as they are found.'); } catch (e) { C.toast(e.message, true); }
}
function holdingDialog(h = null) {
    const manual = !h || h.source === 'manual';
    const { panel, close } = C.openDialog(`<h2>${h ? C.esc(h.name) : 'Add a holding'}</h2>
      ${manual ? `<label class="fin-field">Name<input name="n" value="${C.esc(h?.name || '')}" placeholder="e.g. a global index fund, Workplace pension"></label>
      <div class="fin-field">How you hold it<div class="fin-tg" data-how>${[['units', 'Units'], ['value', 'A value']].map(([k, l]) => `<button type="button" data-v="${k}" class="${(h ? h.byUnits : true) === (k === 'units') ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div data-units-f><label class="fin-field">ISIN or ticker (optional, helps find the price)<input name="ref" value="${C.esc(h?.ticker || '')}" placeholder="GB00B0CNH163, VWRL…" autocapitalize="characters" spellcheck="false"></label>
        <div class="fin-row"><label class="fin-field">Units<input name="u" inputmode="decimal" value="${h?.quantity ?? ''}" placeholder="1,234.567"></label><label class="fin-field">Price per unit (p, optional)<input name="p" inputmode="decimal" value="${h?.unitPrice ?? ''}" placeholder="658.2"></label></div>
        ${h ? '' : '<label class="fin-check-l fin-findprice"><input type="checkbox" name="find" checked> <span><b>Find its price for me</b><span class="muted small">The price checker gets only the name and ISIN or ticker (never units or values), looks up the latest price per unit on the web, and saves it with its source.</span></span></label>'}</div>
      <label class="fin-field" data-value-f>Value now (£)<input name="v" inputmode="decimal" value="${h ? (h.value / 100).toFixed(2) : ''}"></label>
      <label class="fin-field">Kind<select name="k">${Object.entries(KIND_T).map(([k, t]) => `<option value="${k}" ${h?.kind === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="fin-field">Paid in so far (£, optional)<input name="c" inputmode="decimal" value="${h?.cost !== null && h?.cost !== undefined ? (h.cost / 100).toFixed(2) : ''}"></label>` : `<p class="muted small">From ${C.esc({ t212: 'Trading 212', kraken: 'Kraken', coinbase: 'Coinbase' }[h.source] || h.source)}: value ${C.esc(money(h.value, S.ov.homeCurrency))}${h.quantity ? ` · ${h.quantity} held` : ''}.</p>`}
      <label class="fin-field">Account type<select name="w">${Object.entries(WRAP_T).map(([k, t]) => `<option value="${k}" ${h?.wrapper === k ? 'selected' : ''}>${t || 'Not set'}</option>`).join('')}</select></label>
      <label class="fin-field">Yearly fee (%, optional)<input name="f" inputmode="decimal" value="${h?.feeBps ? (h.feeBps / 100).toFixed(2) : ''}" placeholder="0.22"></label>
      <div class="buttons">${h && manual ? '<button class="danger" data-del>Remove</button>' : ''}<button data-close>Cancel</button><button class="primary" data-ok>Save</button></div>`, { size: 'small' });
    const fee = () => { const v = C.$('[name=f]', panel).value.trim(); return v === '' ? null : Math.round(Number(v) * 100); };
    let how = h ? (h.byUnits ? 'units' : 'value') : 'units';
    const showHow = () => { const uf = C.$('[data-units-f]', panel), vf = C.$('[data-value-f]', panel); if (uf) uf.hidden = how !== 'units'; if (vf) vf.hidden = how !== 'value'; C.$$('[data-how] button', panel).forEach(b => b.classList.toggle('on', b.dataset.v === how)); };
    C.$$('[data-how] button', panel).forEach(b => b.onclick = () => { how = b.dataset.v; showHow(); }); showHow();
    C.$('[data-ok]', panel).onclick = async () => {
        try {
            const body = { wrapper: C.$('[name=w]', panel).value, feeBps: fee() };
            const units = manual && how === 'units' ? C.$('[name=u]', panel).value.replace(/,/g, '').trim() : '';
            const price = manual && how === 'units' ? C.$('[name=p]', panel).value.replace(/[p,\s]/g, '').trim() : '';
            if (manual && how === 'units' && !units) { C.toast('Enter the units you hold (from your statement).', true); return; }
            if (manual) Object.assign(body, { name: C.$('[name=n]', panel).value, kind: C.$('[name=k]', panel).value, cost: C.$('[name=c]', panel).value.trim() === '' ? null : toMinor(C.$('[name=c]', panel).value) },
                how === 'units' ? { units, ref: C.$('[name=ref]', panel).value, ...(h ? {} : { price: price || null }) } : { value: toMinor(C.$('[name=v]', panel).value) });
            let saved;
            if (h) { saved = await C.api(`/api/finance/invest/holdings/${h.id}`, { method: 'POST', body }); if (how === 'units' && price && Number(price) !== h.unitPrice) await C.api(`/api/finance/invest/holdings/${h.id}/price`, { method: 'POST', body: { price: Number(price) } }); }
            else saved = await C.api('/api/finance/invest/holdings', { method: 'POST', body });
            close(); await load('invest');
            if (!h && how === 'units' && !price && C.$('[name=find]', panel)?.checked) checkPrices(true);
        } catch (e) { C.toast(e.message, true); }
    };
    C.$('[data-del]', panel)?.addEventListener('click', async () => { try { await C.api(`/api/finance/invest/holdings/${h.id}/delete`, { method: 'POST', body: {} }); close(); await load('invest'); } catch (e) { C.toast(e.message, true); } });
}

// ---------- accounts and import ----------
function ask(title, label, value) {
    return new Promise(resolve => {
        const { panel, close } = C.openDialog(`<h2>${C.esc(title)}</h2><label class="fin-field">${C.esc(label)}<input name="v" value="${C.esc(value)}"></label><div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>OK</button></div>`, { size: 'small' });
        const inp = C.$('[name=v]', panel); inp.focus(); inp.select();
        const ok = () => { const v = inp.value.trim(); close(); resolve(v); };
        C.$('[data-ok]', panel).onclick = ok; inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
        C.$('[data-close]', panel).addEventListener('click', () => resolve(null), { once: true });
    });
}
const AKINDS = [['current', 'Current account'], ['savings', 'Savings'], ['credit', 'Credit card'], ['investment', 'Investments'], ['pay-later', 'Pay later'], ['cash', 'Cash'], ['other', 'Other']];
async function renderAccounts(el) {
    const [{ accounts }, { imports }] = await Promise.all([fget('/api/finance/accounts'), fget('/api/finance/imports')]);
    const src = await fget('/api/finance/sources');
    const keys = await C.api('/api/vault/usage').then(u => u.owners.find(o => o.owner === 'finance')?.keys || []).catch(() => []);
    el.innerHTML = `${keysCard(keys)}${sourcesCard(src)}${monzoCard(src)}${sheetCard(src, accounts)}
      ${accounts.map(a => `<div class="fin-card fin-acc">
        <div class="fin-row-h"><span><b>${C.esc(a.name)}</b> <span class="tag dim">${C.esc((AKINDS.find(k => k[0] === a.kind) || [0, a.kind])[1])}</span>${a.currency !== S.ov.homeCurrency ? ` <span class="tag">${C.esc(a.currency)}</span>` : ''}</span><span class="v">${C.esc(money(a.balance, a.currency))}</span></div>
        <div class="muted small">${a.count ? `${a.count} lines · ${C.esc(a.first)} to ${C.esc(a.last)}` : 'No lines yet'}${a.balanceAt ? ` · balance on ${C.esc(a.balanceAt)}` : ''}</div>
        <div class="fin-acts">${a.source === 'starling' ? '<span class="muted small"><i class="fin-live"></i>From Starling</span>' : a.source === 'manual' ? `<button class="btn" data-bal="${a.id}">Set balance</button>` : `<button class="btn primary-ish" data-imp="${a.id}">${C.icon('upload')}Import statement</button>`}<button class="btn" data-ren="${a.id}">Rename</button><button class="btn danger" data-del="${a.id}">Remove</button></div>
      </div>`).join('')}
      <button class="fin-card fin-add" data-add>${C.icon('plus')}<span>Add an account</span></button>
      ${imports.length ? `<div class="fin-h2">Imports</div><div class="fin-card fin-list">${imports.slice(0, 20).map(i => `<div class="fin-imp"><span>${C.esc((accounts.find(a => a.id === i.account) || {}).name || '')} · ${C.esc(i.format.toUpperCase())} · ${new Date(i.at).toLocaleDateString('en-GB')}</span><span class="muted small">${i.added} added, ${i.skipped} already there</span><button class="text-btn" data-undo="${i.id}">Undo</button></div>`).join('')}</div>` : ''}`;
    el.querySelector('[data-add]').onclick = () => addAccountDialog();
    wireSources(el, src); wireSheet(el); wireMonzo(el);
    el.querySelectorAll('[data-vkey]').forEach(b => b.onclick = () => { const k = keys.find(x => x.id === b.dataset.vkey); if (k?.item) C.openVaultItem(k.item.id); });
    el.querySelectorAll('[data-vadd]').forEach(b => b.onclick = () => { const k = keys.find(x => x.id === b.dataset.vadd); C.addAppKey(k.provider, 'finance', () => { C.go('apps'); C.push('finance'); load('accounts'); }); });
    el.querySelectorAll('[data-imp]').forEach(b => b.onclick = () => importDialog(accounts.find(a => a.id === b.dataset.imp)));
    el.querySelectorAll('[data-bal]').forEach(b => b.onclick = async () => { const v = await ask('Balance now', 'Balance', ''); if (v === null) return; try { await C.api(`/api/finance/accounts/${b.dataset.bal}`, { method: 'POST', body: { balance: toMinor(v) } }); await load(); } catch (e) { C.toast(e.message, true); } });
    el.querySelectorAll('[data-ren]').forEach(b => b.onclick = async () => { const a = accounts.find(x => x.id === b.dataset.ren); const v = await ask('Rename account', 'Name', a.name); if (!v) return; try { await C.api(`/api/finance/accounts/${a.id}`, { method: 'POST', body: { name: v } }); await load(); } catch (e) { C.toast(e.message, true); } });
    el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { const a = accounts.find(x => x.id === b.dataset.del); if (!(await C.confirmDialog({ title: `Remove ${a.name}?`, text: `Its ${a.count || 0} lines go too. Statements can be imported again later.`, action: 'Remove' }))) return; try { await C.api(`/api/finance/accounts/${a.id}/delete`, { method: 'POST', body: { confirm: true } }); await load(); } catch (e) { C.toast(e.message, true); } });
    el.querySelectorAll('[data-undo]').forEach(b => b.onclick = async () => { if (!(await C.confirmDialog({ title: 'Undo this import?', text: 'The lines it added are removed.', action: 'Undo' }))) return; try { await C.api(`/api/finance/imports/${b.dataset.undo}/undo`, { method: 'POST', body: {} }); await load(); } catch (e) { C.toast(e.message, true); } });
}
// Finance's keys live in the Vault ("App only": no shell or agent gets them). Each row opens its Vault entry, or the
// Vault's add form prefilled, which comes back here after saving.
function keysCard(keys) {
    if (!keys.length) return '';
    return `<div class="fin-card fin-keys"><div class="fin-row-h"><b>Keys</b><span class="muted small">${C.icon('lock')}In the Vault, App only</span></div>
      ${keys.map(k => `<div class="fin-keyrow"><div><div>${C.esc(k.title)}</div><div class="muted small">${k.set ? (k.item?.incomplete?.length ? `Missing ${C.esc(k.item.incomplete.join(', '))}` : C.esc(k.line || 'Saved')) : C.esc(k.purpose)}</div></div>
        ${k.set ? `<button class="text-btn" data-vkey="${k.id}">Vault ›</button>` : `<button class="text-btn" data-vadd="${k.id}">${C.icon('plus')}Add in the Vault</button>`}</div>`).join('')}
    </div>`;
}
// A new category of their own: a name and an icon. Resolves to the new category (or null).
const OWN_ICONS = ['pin', 'package', 'zap', 'globe', 'briefcase', 'user', 'image', 'rocket', 'anchor', 'activity', 'clock', 'home'];
function newCategoryDialog() {
    return new Promise(resolve => {
        let icon = 'pin';
        const { panel, close } = C.openDialog(`<h2>${C.icon('plus')}New category</h2>
          <label class="fin-field">Name<input name="t" maxlength="40" placeholder="e.g. Dance classes, Dog, Gaming"></label>
          <div class="fin-field">Icon<div class="fin-iconpick">${OWN_ICONS.map(i => `<button type="button" data-ic="${i}" class="${i === icon ? 'on' : ''}" aria-label="${i}">${C.icon(i)}</button>`).join('')}</div></div>
          <div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>Add</button></div>`, { size: 'small' });
        C.$$('[data-ic]', panel).forEach(b => b.onclick = () => { icon = b.dataset.ic; C.$$('[data-ic]', panel).forEach(x => x.classList.toggle('on', x === b)); });
        C.$('[data-close]', panel).addEventListener('click', () => resolve(null), { once: true });
        const ok = async () => { try { const r = await C.api('/api/finance/categories', { method: 'POST', body: { title: C.$('[name=t]', panel).value, icon } }); S.cats = r.categories; close(); C.toast(`Added ${r.title}`); resolve(r); } catch (e) { C.toast(e.message, true); } };
        C.$('[data-ok]', panel).onclick = ok; C.$('[name=t]', panel).onkeydown = e => { if (e.key === 'Enter') ok(); };
    });
}
function addAccountDialog() {
    const { panel, close } = C.openDialog(`<h2>${C.icon('plus')}Add an account</h2>
      <label class="fin-field">Name<input name="name" placeholder="e.g. Everyday, Credit card, Euro account" maxlength="60"></label>
      <label class="fin-field">Kind<select name="kind">${AKINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <label class="fin-field">Currency<input name="ccy" value="${C.esc(S.ov?.homeCurrency || 'GBP')}" maxlength="3"></label>
      <label class="fin-field">How it gets its lines<select name="src"><option value="import">Statement import (CSV, OFX, QIF)</option><option value="manual">By hand (a balance you update)</option></select></label>
      <div class="buttons"><button data-close>Cancel</button><button class="primary" data-ok>Add</button></div>`, { size: 'small' });
    C.$('[data-ok]', panel).onclick = async () => {
        try { const a = await C.api('/api/finance/accounts', { method: 'POST', body: { name: C.$('[name=name]', panel).value, kind: C.$('[name=kind]', panel).value, currency: C.$('[name=ccy]', panel).value.trim().toUpperCase(), source: C.$('[name=src]', panel).value } }); close(); await load('accounts'); if (a.source === 'import') importDialog(a); }
        catch (e) { C.toast(e.message, true); }
    };
}
const COLS = [['date', 'Date'], ['description', 'Description'], ['amount', 'Amount (one column, − for money out)'], ['debit', 'Money out'], ['credit', 'Money in'], ['balance', 'Balance'], ['time', 'Time'], ['currency', 'Currency']];
function importDialog(acc) {
    const { panel, close } = C.openDialog(`<h2>${C.icon('upload')}Import into ${C.esc(acc.name)}</h2>
      <p class="muted small">Download a statement from your bank's website as CSV, OFX or QIF. Importing the same months again never doubles anything.</p>
      <input type="file" accept=".csv,.ofx,.qfx,.qif,.txt,text/csv" data-file>
      <div data-prev></div>
      <div class="buttons"><button data-close>Cancel</button><button class="primary" data-go disabled>Import</button></div>`);
    let file = null, text = null, mapping = null;
    const prevEl = C.$('[data-prev]', panel); const go = C.$('[data-go]', panel);
    const show = async () => {
        const r = await C.api('/api/finance/preview', { method: 'POST', body: { account: acc.id, name: file.name, text, mapping } });
        mapping = r.mapping || null; go.disabled = !r.rows;
        const sample = (r.sample || []).slice(0, 6).map(s => `<tr><td>${C.esc(s.date)}</td><td>${C.esc(s.raw)}</td><td class="num">${C.esc(money(s.amount, acc.currency, { sign: true }))}</td></tr>`).join('');
        prevEl.innerHTML = `${r.format === 'csv' ? `<div class="fin-map">${r.savedMapping ? '<p class="muted small">Using the columns saved for this account.</p>' : ''}${COLS.map(([k, l]) => `<label class="fin-field small">${l}<select data-col="${k}"><option value="-1">—</option>${Array.from({ length: r.columns }, (_, i) => `<option value="${i}" ${mapping[k] === i ? 'selected' : ''}>${C.esc(r.header ? r.header[i] || `Column ${i + 1}` : `Column ${i + 1}: ${(r.raw[0] || [])[i] || ''}`)}</option>`).join('')}</select></label>`).join('')}
            <label class="fin-field small">Dates are<select data-order><option value="dmy" ${mapping.order === 'dmy' ? 'selected' : ''}>Day/month/year</option><option value="mdy" ${mapping.order === 'mdy' ? 'selected' : ''}>Month/day/year</option></select></label>
            <label class="fin-check-l small"><input type="checkbox" data-flip ${mapping.sign === -1 ? 'checked' : ''}> Money out is shown as positive (flip signs)</label></div>` : ''}
          <p class="small"><b>${r.rows}</b> lines${r.range ? `, ${C.esc(r.range.from)} to ${C.esc(r.range.to)}` : ''}${r.badCount ? ` · <span class="fin-warn">${r.badCount} rows could not be read</span>` : ''}</p>
          <table class="fin-prev">${sample}</table>`;
        C.$$('[data-col]', prevEl).forEach(s => s.onchange = () => { mapping[s.dataset.col] = Number(s.value); if (s.dataset.col === 'amount' && Number(s.value) >= 0) { mapping.debit = -1; mapping.credit = -1; } if ((s.dataset.col === 'debit' || s.dataset.col === 'credit') && Number(s.value) >= 0) mapping.amount = -1; show().catch(e => C.toast(e.message, true)); });
        C.$('[data-order]', prevEl)?.addEventListener('change', e => { mapping.order = e.target.value; show().catch(err => C.toast(err.message, true)); });
        C.$('[data-flip]', prevEl)?.addEventListener('change', e => { mapping.sign = e.target.checked ? -1 : 1; show().catch(err => C.toast(err.message, true)); });
    };
    C.$('[data-file]', panel).onchange = async e => { file = e.target.files[0]; if (!file) return; if (file.size > 8 * 1024 * 1024) return C.toast('That file is over 8 MB; split it by year.', true); text = await file.text(); mapping = null; try { await show(); } catch (err) { C.toast(err.message, true); } };
    go.onclick = async () => {
        go.disabled = true;
        try { const r = await C.api('/api/finance/import', { method: 'POST', body: { account: acc.id, name: file.name, text, mapping } }); close(); C.toast(`${r.added} added${r.skipped ? `, ${r.skipped} already there` : ''}${r.paired ? `, ${r.paired} transfers paired` : ''}`); await load(); if (!S.settings?.income?.match) incomeDialog(); }
        catch (e) { go.disabled = false; C.toast(e.message, true); }
    };
}

// ---------- settings ----------
async function incomeDialog() {
    const { candidates } = await C.api('/api/finance/income');
    if (!candidates.length) return;
    const cur = S.ov?.homeCurrency || 'GBP';
    const { panel, close } = C.openDialog(`<h2>${C.icon('briefcase')}Which is your pay?</h2><p class="muted small">Only your pay counts as income. Refunds, friends paying you back and transfers never do.</p>
      ${candidates.map((c, i) => `<label class="fin-pick"><input type="radio" name="inc" value="${i}" ${i === 0 ? 'checked' : ''}><span><b>${C.esc(c.name)}</b><br><span class="muted small">${c.months} months · about ${C.esc(money(c.average, cur, { whole: true }))} · ${C.esc(c.example)}</span></span></label>`).join('')}
      <div class="buttons"><button data-close>Not now</button><button class="primary" data-ok>This is my pay</button></div>`, { size: 'small' });
    C.$('[data-ok]', panel).onclick = async () => { const c = candidates[Number(C.$('[name=inc]:checked', panel).value)]; try { await C.api('/api/finance/settings', { method: 'POST', body: { income: { match: c.match, minAmount: Math.round(c.average * 0.5) } } }); close(); await load(); } catch (e) { C.toast(e.message, true); } };
}
async function renderSettings(el) {
    const s = S.settings; const { rules } = await fget('/api/finance/rules');
    el.innerHTML = `<form class="fin-card" id="fin-set"><h3>Pay and saving</h3>${paydayFields(s.payday)}
        <label class="fin-field">Saving objective each month<input name="save" inputmode="decimal" value="${s.savingObjective ? (s.savingObjective / 100).toFixed(2) : ''}"></label>
        <label class="fin-field">Weekly budget <span class="muted small" style="text-transform:none;letter-spacing:0">Optional. Empty: what is left until payday, shared over the weeks</span><input name="wk" inputmode="decimal" placeholder="e.g. 150" value="${s.weekBudget ? (s.weekBudget / 100).toFixed(2) : ''}"></label>
        <label class="fin-field">Main income: text in your pay's description<input name="inc" value="${C.esc(s.income?.match || '')}" placeholder="e.g. ACME LTD"></label>
        <p class="muted small">Only lines matching this count as income. <button type="button" class="text-btn" data-find>Find it for me</button></p>
        <button class="primary" type="submit">Save</button></form>
      <div class="fin-card"><div class="fin-row-h"><h3 style="margin:0">Your categories</h3><button class="btn primary-ish" data-catadd>${C.icon('plus')}New</button></div>
        <p class="muted small" style="margin:6px 0 8px">On top of the built-in ones. Removing one sends its lines back to “to check”.</p>
        ${S.cats.filter(c => c.custom).length ? `<div class="fin-owncats">${S.cats.filter(c => c.custom).map(c => `<span class="fin-owncat">${C.icon(c.icon)}${C.esc(c.title)}<button data-catdel="${C.esc(c.id)}" aria-label="Remove ${C.esc(c.title)}">${C.icon('x')}</button></span>`).join('')}</div>` : '<p class="muted small" style="margin:0">None yet. Add one here, or from the category list on any line.</p>'}</div>
      <div class="fin-card fin-setrow"><div><h3 style="margin:0">Shop logos</h3><p class="muted small" style="margin:4px 0 0">Logos for well-known shops, and for any shop whose website you give on one of its lines. Each is fetched once by the box from the shop's own website (no logo service, nothing about your spending is sent). Other lines keep their category icon.</p>${S.settings?.logos === false ? '' : `<button class="text-btn small fin-logofind" data-logofind>${C.icon('search')}Find logos for more shops</button>`}</div><button class="fin-pill ${S.settings?.logos === false ? '' : 'on'}" data-logos role="switch" aria-checked="${S.settings?.logos !== false}"><span class="k"></span>${S.settings?.logos === false ? 'Off' : 'On'}</button></div>
      <form class="fin-card" id="fin-al"><h3>Alerts</h3><p class="muted small">Through your phone app and Telegram (More → Alerts, kind “Finance”).</p>
        <label class="fin-check-l"><input type="checkbox" name="limits" ${s.alerts?.limits ?? true ? 'checked' : ''}> When a limit is near, passed, or the forecast passes it</label>
        <label class="fin-check-l"><input type="checkbox" name="short" ${s.alerts?.shortfalls ?? true ? 'checked' : ''}> When an account will be short for a bill</label>
        <label class="fin-check-l"><input type="checkbox" name="unusual" ${s.alerts?.unusual ?? true ? 'checked' : ''}> Unusual spending: somewhere new over <input name="unover" inputmode="decimal" style="width:70px" value="${((s.alerts?.unusualOver ?? 5000) / 100).toFixed(0)}">, or far more than usual somewhere</label>
        <label class="fin-check-l"><input type="checkbox" name="rises" ${s.alerts?.priceRises ?? true ? 'checked' : ''}> A subscription or bill going up</label>
        <label class="fin-check-l"><input type="checkbox" name="pace" ${s.alerts?.pace ?? true ? 'checked' : ''}> On a night out, more than <input name="paceover" inputmode="decimal" style="width:60px" value="${((s.alerts?.paceOver ?? 3000) / 100).toFixed(0)}"> in an hour (live bank only)</label>
        <label class="fin-check-l"><input type="checkbox" name="checkins" ${s.alerts?.checkins ?? true ? 'checked' : ''}> Quick questions after a big night or an order that may be a present</label>
        <label class="fin-check-l"><input type="checkbox" name="daily" ${s.alerts?.daily ? 'checked' : ''}> A daily summary at <input name="dhour" type="number" min="0" max="23" style="width:60px" value="${s.alerts?.dailyHour ?? 21}">:00</label>
        <label class="fin-check-l"><input type="checkbox" name="pay" ${s.alerts?.payments ? 'checked' : ''}> Each live payment over <input name="over" inputmode="decimal" style="width:80px" value="${s.alerts?.paymentsOver ? (s.alerts.paymentsOver / 100).toFixed(0) : '0'}"></label>
        <div class="fin-row fin-quiet"><label class="fin-check-l"><input type="checkbox" name="qon" ${s.alerts?.quiet ? 'checked' : ''}> Quiet hours</label><label class="fin-field small">From<input type="time" name="qf" value="${C.esc(s.alerts?.quiet?.from || '23:00')}"></label><label class="fin-field small">To<input type="time" name="qt" value="${C.esc(s.alerts?.quiet?.to || '08:00')}"></label></div>
        <p class="muted small">Alerts in the quiet hours are kept and sent as one message when they end. The night-out pace alert still comes through.</p>
        <button class="btn">Save alerts</button></form>
      <div class="fin-card" data-shortcuts></div>
      <div class="fin-card" data-agents></div>
      <div class="fin-card"><h3>Rules</h3><p class="muted small">Text in a description → a category and/or #tags. Rules beat everything except what you set by hand.</p>
        ${rules.map(r => `<div class="fin-rule"><span><code>${C.esc(r.match)}</code> → ${C.esc(r.category ? catOf(r.category).title : '')} ${r.tags.map(t => `<span class="fin-htag">#${C.esc(t)}</span>`).join('')}</span><button class="text-btn" data-rdel="${r.id}">Remove</button></div>`).join('') || '<p class="muted small">No rules yet.</p>'}
        <form id="fin-rule" class="fin-row"><input name="match" placeholder="Text, e.g. tesco" required><select name="cat"><option value="">No category</option>${S.cats.map(c => `<option value="${c.id}">${C.esc(c.title)}</option>`).join('')}</select><input name="tags" placeholder="#tags"><button class="btn">Add</button></form></div>`;
    const f = el.querySelector('#fin-set'); wirePayday(f);
    f.onsubmit = async e => { e.preventDefault(); try { await C.api('/api/finance/settings', { method: 'POST', body: { payday: readPayday(f), savingObjective: toMinor(f.save.value) || 0, weekBudget: toMinor(f.wk.value) || 0, income: { match: f.inc.value.trim(), minAmount: s.income?.minAmount || 0 } } }); C.toast('Saved'); await load(); } catch (err) { C.toast(err.message, true); } };
    el.querySelector('[data-catadd]')?.addEventListener('click', async () => { const c = await newCategoryDialog(); if (c) await load('settings'); });
    el.querySelectorAll('[data-catdel]').forEach(b => b.onclick = async () => { const c = S.cats.find(x => x.id === b.dataset.catdel); if (!(await C.confirmDialog({ title: `Remove ${c?.title}?`, text: 'Its lines go back to “to check”, and rules or limits for it are removed.', action: 'Remove' }))) return; try { const r = await C.api(`/api/finance/categories/${b.dataset.catdel}/delete`, { method: 'POST', body: { confirm: true } }); C.toast(`Removed. ${r.lines} line${r.lines === 1 ? '' : 's'} to check.`); await load('settings'); } catch (e) { C.toast(e.message, true); } });
    el.querySelector('[data-logofind]')?.addEventListener('click', async () => { if (!(await C.confirmDialog({ title: 'Find logos for more shops?', text: 'An agent searches the web for the own website of each shop that has no logo, most-used first. It is given only the shops\' names, never amounts or dates, and can only save a web address: never a social media, review or map page. You can change or clear any of them on one of the shop\'s lines.', action: 'Find them', danger: false }))) return; try { await C.api('/api/finance/agent/logos', { method: 'POST', body: {} }); C.toast('Looking. Logos appear as each shop\'s website is found.'); } catch (e) { C.toast(e.message, true); } });
    el.querySelector('[data-logos]')?.addEventListener('click', async () => { try { await C.api('/api/finance/settings', { method: 'POST', body: { logos: S.settings?.logos === false } }); await load('settings'); } catch (e) { C.toast(e.message, true); } });
    el.querySelector('#fin-al').onsubmit = async e => { e.preventDefault(); const g = e.target; try { await C.api('/api/finance/alerts', { method: 'POST', body: { limits: g.limits.checked, shortfalls: g.short.checked, payments: g.pay.checked, paymentsOver: toMinor(g.over.value) || 0, unusual: g.unusual.checked, unusualOver: toMinor(g.unover.value) || 0, priceRises: g.rises.checked, pace: g.pace.checked, paceOver: toMinor(g.paceover.value) || 3000, daily: g.daily.checked, dailyHour: Number(g.dhour.value), checkins: g.checkins.checked, quiet: g.qon.checked ? { from: g.qf.value, to: g.qt.value } : null } }); C.toast('Saved'); await load(); } catch (err) { C.toast(err.message, true); } };
    agentCard(el).catch(() => {}); shortcutCard(el).catch(() => {});
    el.querySelector('[data-find]').onclick = () => incomeDialog().catch(e => C.toast(e.message, true));
    el.querySelector('#fin-rule').onsubmit = async e => { e.preventDefault(); const g = e.target; try { const r = await C.api('/api/finance/rules', { method: 'POST', body: { match: g.match.value, category: g.cat.value || null, tags: g.tags.value } }); C.toast(`Rule added · ${r.checked} lines checked`); await load(); } catch (err) { C.toast(err.message, true); } };
    el.querySelectorAll('[data-rdel]').forEach(b => b.onclick = async () => { try { await C.api(`/api/finance/rules/${b.dataset.rdel}/delete`, { method: 'POST', body: {} }); await load(); } catch (e) { C.toast(e.message, true); } });
}
