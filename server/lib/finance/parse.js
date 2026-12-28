// Statement files → plain rows { date, time, amount (minor units), raw, balance, key }. CSV needs a column mapping
// (guessed, confirmed by the person, then saved per account); OFX and QIF carry their own structure.
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const pad = n => String(n).padStart(2, '0');
const validYmd = (y, m, d) => y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

// ---------- CSV ----------
export function csvRows(text, max = 200_000) {
    const rows = []; let row = []; let f = ''; let q = false;
    const s = String(text).replace(/^\uFEFF/, '');
    const delim = (() => { const line = s.split(/\r?\n/, 1)[0] || ''; const c = { ',': 0, ';': 0, '\t': 0 }; let inq = false; for (const ch of line) { if (ch === '"') inq = !inq; else if (!inq && ch in c) c[ch]++; } return Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]; })();
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (q) { if (ch === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; continue; }
        if (ch === '"') q = true;
        else if (ch === delim) { row.push(f); f = ''; }
        else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some(x => x.trim() !== '')) rows.push(row.map(x => x.trim())); row = []; if (rows.length >= max) break; }
        else f += ch;
    }
    if (f !== '' || row.length) { row.push(f); if (row.some(x => x.trim() !== '')) rows.push(row.map(x => x.trim())); }
    return rows;
}
// "£1,234.50", "-12.30", "(12.30)", "12.30 DR", "1.234,50" → minor units (integer), or null.
export function money(v, { decimalComma = false } = {}) {
    let s = String(v ?? '').trim(); if (!s) return null;
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    if (/\b(DR|D)$/i.test(s)) { neg = true; s = s.replace(/\s*(DR|D)$/i, ''); } else s = s.replace(/\s*(CR|C)$/i, '');
    s = s.replace(/[£$€\s]|GBP|EUR|USD/gi, '');
    if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
    if (s.endsWith('-')) { neg = !neg; s = s.slice(0, -1); }
    if (decimalComma) s = s.replace(/\./g, '').replace(',', '.'); else s = s.replace(/,/g, '');
    if (!/^\d+(\.\d{1,4})?$/.test(s)) return null;
    const [w, d = ''] = s.split('.'); const minor = Number(w) * 100 + Math.round(Number(`0.${d || '0'}`) * 100);
    return neg ? -minor : minor;
}
// Date in a known order: 'dmy' (UK), 'mdy', 'ymd'. Accepts 01/02/2026, 1-2-26, 2026-02-01, 01 Feb 2026, 1 February 26.
export function date(v, order = 'dmy') {
    const s = String(v ?? '').trim(); if (!s) return null;
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) { const [y, mo, d] = [+m[1], +m[2], +m[3]]; return validYmd(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null; }
    m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ,]+(\d{2,4})/);
    if (m) { const mo = MON[m[2].toLowerCase()] || MON[m[2].toLowerCase().slice(0, 3)]; let y = +m[3]; if (y < 100) y += 2000; const d = +m[1]; return mo && validYmd(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null; }
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (m) { let [a, b, y] = [+m[1], +m[2], +m[3]]; if (y < 100) y += 2000; const [d, mo] = order === 'mdy' ? [b, a] : [a, b]; return validYmd(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null; }
    return null;
}
const timeOf = v => { const m = String(v ?? '').match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\b/); return m ? `${pad(+m[1])}:${m[2]}` : null; };

const NAMES = {
    date: /^(transaction |posting |value )?date$|^date( posted)?$|^completed date$|^started date$/i,
    time: /^time$/i,
    description: /^(description|details|transaction description|narrative|merchant|payee|name|counter ?party|reference|memo|transaction details)$/i,
    amount: /^(amount|value|amount \(\w+\)|transaction amount|amount gbp|amount eur|money in\/out)$/i,
    debit: /^(debit|paid out|money out|withdrawals?|out|debit amount|amount out|spent)$/i,
    credit: /^(credit|paid in|money in|deposits?|in|credit amount|amount in|received)$/i,
    balance: /^(balance|running balance|balance \(\w+\))$/i,
    currency: /^(currency|ccy)$/i,
};
// Guess the mapping from the header row (or the first data row's shape if there is no header).
export function guessMapping(rows) {
    if (!rows.length) throw httpError(400, 'The file is empty.');
    const head = rows[0].map(h => h.replace(/[_]+/g, ' ').trim());
    const hasHeader = head.some(h => Object.values(NAMES).some(re => re.test(h)));
    const m = { header: hasHeader, date: -1, time: -1, description: -1, amount: -1, debit: -1, credit: -1, balance: -1, currency: -1, order: 'dmy', decimalComma: false, sign: 1 };
    if (hasHeader) head.forEach((h, i) => { for (const [k, re] of Object.entries(NAMES)) if (m[k] === -1 && re.test(h)) { m[k] = i; break; } });
    const body = rows.slice(hasHeader ? 1 : 0, 40);
    if (m.date === -1) m.date = rows[hasHeader ? 1 : 0]?.findIndex(c => !!date(c)) ?? -1;
    if (m.amount === -1 && m.debit === -1) { const i = (rows[hasHeader ? 1 : 0] || []).findIndex((c, j) => j !== m.date && money(c) !== null && /[.,]\d{2}\b/.test(c)); m.amount = i; }
    if (m.description === -1) { const lens = (rows[hasHeader ? 1 : 0] || []).map((c, j) => (j === m.date || j === m.amount ? -1 : money(c) === null ? c.length : -1)); m.description = lens.indexOf(Math.max(...lens)); }
    // Date order: any first part > 12 means d/m; any second part > 12 means m/d.
    const parts = body.map(r => String(r[m.date] || '').match(/^(\d{1,2})[-/.](\d{1,2})[-/.]/)).filter(Boolean);
    if (parts.some(p => +p[2] > 12) && !parts.some(p => +p[1] > 12)) m.order = 'mdy';
    m.decimalComma = body.some(r => /^\s*-?[\d.]+,\d{2}\s*$/.test(r[m.amount] ?? r[m.debit] ?? ''));
    return m;
}
// rows + mapping → statement rows. Each row's key is stable across re-imports of the same statement.
export function fromCsv(rows, map) {
    const out = []; const bad = []; const seen = new Map();
    const body = rows.slice(map.header ? 1 : 0);
    body.forEach((r, n) => {
        const d = date(r[map.date], map.order); if (!d) { bad.push(n + (map.header ? 2 : 1)); return; }
        let amt = null;
        if (map.amount >= 0) amt = money(r[map.amount], map);
        else { const db = money(r[map.debit], map); const cr = money(r[map.credit], map); if (db !== null || cr !== null) amt = (cr ? Math.abs(cr) : 0) - (db ? Math.abs(db) : 0); }
        if (amt === null) { bad.push(n + (map.header ? 2 : 1)); return; }
        amt *= map.sign === -1 ? -1 : 1;
        const raw = String(r[map.description] ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || '(no description)';
        const time = map.time >= 0 ? timeOf(r[map.time]) : timeOf(r[map.date]);
        const balance = map.balance >= 0 ? money(r[map.balance], map) : null;
        const currency = map.currency >= 0 ? String(r[map.currency] || '').toUpperCase().slice(0, 3) || null : null;
        const base = `${d}|${amt}|${raw.toLowerCase()}`; const k = (seen.get(base) || 0) + 1; seen.set(base, k);
        out.push({ date: d, time, amount: amt, raw, balance, currency, key: `csv:${base}|${k}` });
    });
    return { rows: out, bad };
}

// ---------- OFX (1.x SGML and 2.x XML) ----------
export function fromOfx(text) {
    const s = String(text);
    const tag = (blk, t) => { const m = blk.match(new RegExp(`<${t}>([^<\\r\\n]*)`, 'i')); return m ? m[1].trim() : ''; };
    const currency = tag(s, 'CURDEF').toUpperCase() || null;
    const out = []; const seen = new Map();
    for (const m of s.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|(?=<\/BANKTRANLIST>))/gi)) {
        const b = m[1]; const dt = tag(b, 'DTPOSTED'); const d = dt.length >= 8 ? `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}` : null;
        const amt = money(tag(b, 'TRNAMT')); if (!d || amt === null) continue;
        const raw = [tag(b, 'NAME'), tag(b, 'MEMO')].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 300) || '(no description)';
        const fit = tag(b, 'FITID'); let key;
        if (fit) key = `ofx:${fit}`; else { const base = `${d}|${amt}|${raw.toLowerCase()}`; const k = (seen.get(base) || 0) + 1; seen.set(base, k); key = `csv:${base}|${k}`; }
        out.push({ date: d, time: dt.length >= 12 ? `${dt.slice(8, 10)}:${dt.slice(10, 12)}` : null, amount: amt, raw, balance: null, currency, key });
    }
    const bal = money(tag(s.match(/<LEDGERBAL>[\s\S]*?(?:<\/LEDGERBAL>|$)/i)?.[0] || '', 'BALAMT'));
    const balAt = tag(s.match(/<LEDGERBAL>[\s\S]*?(?:<\/LEDGERBAL>|$)/i)?.[0] || '', 'DTASOF');
    return { rows: out, bad: [], currency, balance: bal, balanceAt: balAt.length >= 8 ? `${balAt.slice(0, 4)}-${balAt.slice(4, 6)}-${balAt.slice(6, 8)}` : null };
}

// ---------- QIF ----------
export function fromQif(text, order = 'dmy') {
    const out = []; const seen = new Map(); let cur = {};
    for (const line of String(text).split(/\r?\n/)) {
        const c = line[0]; const v = line.slice(1).trim();
        if (c === 'D') cur.date = date(v.replace(/'/g, '/'), order); else if (c === 'T' || c === 'U') cur.amount = money(v); else if (c === 'P') cur.payee = v; else if (c === 'M') cur.memo = v;
        else if (c === '^') {
            if (cur.date && cur.amount !== null && cur.amount !== undefined) {
                const raw = [cur.payee, cur.memo].filter(Boolean).join(' ').slice(0, 300) || '(no description)';
                const base = `${cur.date}|${cur.amount}|${raw.toLowerCase()}`; const k = (seen.get(base) || 0) + 1; seen.set(base, k);
                out.push({ date: cur.date, time: null, amount: cur.amount, raw, balance: null, currency: null, key: `csv:${base}|${k}` });
            }
            cur = {};
        }
    }
    return { rows: out, bad: [] };
}

export function formatOf(name, text) {
    const n = String(name || '').toLowerCase(); const head = String(text).slice(0, 400);
    if (n.endsWith('.ofx') || n.endsWith('.qfx') || /OFXHEADER|<OFX>/i.test(head)) return 'ofx';
    if (n.endsWith('.qif') || /^!Type:/m.test(head)) return 'qif';
    return 'csv';
}
