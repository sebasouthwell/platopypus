// Finance store: one SQLite file (node:sqlite, built into Node) in the Finance folder. Only this module opens it.
// The browser and the app never see the file or any SQL: they get JSON from the signed-in /api/finance routes, which
// call fixed, parameterised queries in finance/index.js. The file is the service's own (mode 0600), so the agent user
// cannot read it; agents use the finance tools instead.
// Money is kept as integer minor units (pence, cents) with its ISO currency; dates as YYYY-MM-DD.
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA_VERSION = 10;
let db = null; let dbFile = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'current', source TEXT NOT NULL DEFAULT 'import',
  currency TEXT NOT NULL DEFAULT 'GBP', balance INTEGER, balance_at TEXT, mapping TEXT, closed INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL, last_sync INTEGER, cursor TEXT, status TEXT);
CREATE TABLE IF NOT EXISTS tx (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, source_key TEXT NOT NULL, booked TEXT NOT NULL, time TEXT,
  amount INTEGER NOT NULL, currency TEXT NOT NULL, amount_home INTEGER NOT NULL, fx REAL,
  raw TEXT NOT NULL, merchant TEXT, category TEXT, cat_by TEXT, confidence REAL,
  kind TEXT NOT NULL DEFAULT 'spend', pending INTEGER NOT NULL DEFAULT 0, matched_to TEXT, note TEXT,
  import_id TEXT, created INTEGER NOT NULL,
  UNIQUE (account, source_key));
CREATE INDEX IF NOT EXISTS tx_booked ON tx (booked);
CREATE INDEX IF NOT EXISTS tx_merchant ON tx (merchant);
CREATE INDEX IF NOT EXISTS tx_category ON tx (category, booked);
CREATE TABLE IF NOT EXISTS tx_tags (tx TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (tx, tag));
CREATE INDEX IF NOT EXISTS tags_tag ON tx_tags (tag);
CREATE TABLE IF NOT EXISTS merchants (key TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT, tags TEXT, by TEXT, updated INTEGER);
CREATE TABLE IF NOT EXISTS rules (
  id TEXT PRIMARY KEY, match TEXT NOT NULL, field TEXT NOT NULL DEFAULT 'raw', category TEXT, tags TEXT, kind TEXT,
  priority INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL DEFAULT 'user', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS fx (day TEXT NOT NULL, ccy TEXT NOT NULL, home TEXT NOT NULL, rate REAL NOT NULL, PRIMARY KEY (day, ccy, home));
CREATE TABLE IF NOT EXISTS limits (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, target TEXT, amount INTEGER NOT NULL, alert_at INTEGER NOT NULL DEFAULT 80, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS bills (
  id TEXT PRIMARY KEY, merchant TEXT NOT NULL, name TEXT NOT NULL, account TEXT, cadence TEXT NOT NULL, day INTEGER,
  skip_months TEXT, amount_min INTEGER NOT NULL, amount_max INTEGER NOT NULL, last TEXT, next TEXT, source TEXT NOT NULL DEFAULT 'repeat',
  hidden INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hook_events (uid TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sent (key TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0, start TEXT, end TEXT,
  tag TEXT NOT NULL, category TEXT, monthly INTEGER, schedule TEXT, merchant TEXT, status TEXT NOT NULL DEFAULT 'active',
  note TEXT, created INTEGER NOT NULL, done INTEGER);
CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY, tx TEXT, merchant TEXT NOT NULL, day TEXT NOT NULL, total INTEGER NOT NULL, items TEXT, ref TEXT,
  source TEXT NOT NULL DEFAULT 'email', created INTEGER NOT NULL, UNIQUE (merchant, ref));
CREATE INDEX IF NOT EXISTS receipts_tx ON receipts (tx);
-- 9: a line split across categories by its receipt's items: its parts (amount_home each, same sign as the line, summing
-- to it). tx_cat is what category totals read: a line with parts counts once per part, any other line as itself.
CREATE TABLE IF NOT EXISTS tx_parts (tx TEXT NOT NULL, category TEXT NOT NULL, amount_home INTEGER NOT NULL, PRIMARY KEY (tx, category));
CREATE VIEW IF NOT EXISTS tx_cat AS
  SELECT id, booked, time, merchant, kind, amount, amount_home, category FROM tx WHERE id NOT IN (SELECT tx FROM tx_parts)
  UNION ALL
  SELECT t.id, t.booked, t.time, t.merchant, t.kind, CASE WHEN t.amount_home = 0 THEN 0 ELSE t.amount * p.amount_home / t.amount_home END, p.amount_home, p.category FROM tx_parts p JOIN tx t ON t.id = p.tx;
CREATE TABLE IF NOT EXISTS holdings (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, ref TEXT NOT NULL, name TEXT NOT NULL, ticker TEXT, kind TEXT NOT NULL,
  quantity REAL, value INTEGER NOT NULL, cost INTEGER, currency TEXT NOT NULL, wrapper TEXT NOT NULL DEFAULT 'none',
  fee_bps INTEGER, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS prices (
  ref TEXT NOT NULL, day TEXT NOT NULL, price REAL NOT NULL, currency TEXT NOT NULL, source TEXT, url TEXT, by TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (ref, day));
CREATE TABLE IF NOT EXISTS bill_links (
  id TEXT PRIMARY KEY, merchant TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, source TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS merchant_sites (merchant TEXT PRIMARY KEY, site TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS inv_snap (day TEXT PRIMARY KEY, value INTEGER NOT NULL, cost INTEGER);
CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, file TEXT, format TEXT, rows INTEGER, added INTEGER, skipped INTEGER, at INTEGER NOT NULL);
`;

export async function open(file) {
    if (db && dbFile === file) return db;
    if (db) close();
    let DatabaseSync;
    try { ({ DatabaseSync } = await import('node:sqlite')); } catch { const e = new Error('Finance needs Node 22.5 or newer (built-in SQLite).'); e.status = 503; throw e; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const isNew = !fs.existsSync(file);
    db = new DatabaseSync(file); dbFile = file;
    if (isNew) { try { fs.chmodSync(file, 0o600); } catch { /* windows */ } }
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA);
    // 2: accounts gain ext (the source's own id, e.g. a bank's account and category ids).
    if (!all('PRAGMA table_info(accounts)').some(c => c.name === 'ext')) db.exec('ALTER TABLE accounts ADD COLUMN ext TEXT');
    // 4: bills gain dates (exact due dates from a bill notice, e.g. council tax instalments).
    if (!all('PRAGMA table_info(bills)').some(c => c.name === 'dates')) db.exec('ALTER TABLE bills ADD COLUMN dates TEXT');
    // 3: lines gain country (where a card line happened, when the source says), for trips abroad.
    if (!all('PRAGMA table_info(tx)').some(c => c.name === 'country')) db.exec('ALTER TABLE tx ADD COLUMN country TEXT');
    // 6: holdings held by units carry their unit price (minor units per unit), its day and where it came from.
    for (const [c, t] of [['unit_price', 'REAL'], ['price_day', 'TEXT'], ['price_src', 'TEXT']]) if (!all('PRAGMA table_info(holdings)').some(x => x.name === c)) db.exec(`ALTER TABLE holdings ADD COLUMN ${c} ${t}`);
    // 6: a line can carry a tidy description and its items (written from the person's own few words about it).
    for (const [c, t] of [['label', 'TEXT'], ['items', 'TEXT']]) if (!all('PRAGMA table_info(tx)').some(x => x.name === c)) db.exec(`ALTER TABLE tx ADD COLUMN ${c} ${t}`);
    // 9: receipts can be a photo the person added to a line: its file, whether it has been read yet, and a note.
    for (const [c, t] of [['file', 'TEXT'], ['status', 'TEXT'], ['note', 'TEXT']]) if (!all('PRAGMA table_info(receipts)').some(x => x.name === c)) db.exec(`ALTER TABLE receipts ADD COLUMN ${c} ${t}`);
    // 10: a budget can count lines carrying the person's own tags (a JSON list) instead of tagging lines itself.
    if (!all('PRAGMA table_info(plans)').some(c => c.name === 'tags')) db.exec('ALTER TABLE plans ADD COLUMN tags TEXT');
    const v = Number(get('SELECT v FROM meta WHERE k = ?', 'schema')?.v || 0);
    if (v < SCHEMA_VERSION) run('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', 'schema', String(SCHEMA_VERSION));
    for (const f of [file + '-wal', file + '-shm']) { try { if (fs.existsSync(f)) fs.chmodSync(f, 0o600); } catch { /* windows */ } }
    return db;
}
export function close() { stmts.clear(); try { db?.close(); } catch { /* already closed */ } db = null; dbFile = null; }
const need = () => { if (!db) { const e = new Error('Finance is not set up yet.'); e.status = 409; throw e; } return db; };
// Prepared statements are kept and reused (an import runs the same few thousands of times); at most 300 kept.
const stmts = new Map();
const prep = sql => { let st = stmts.get(sql); if (st) { stmts.delete(sql); stmts.set(sql, st); return st; } st = need().prepare(sql); stmts.set(sql, st); if (stmts.size > 300) stmts.delete(stmts.keys().next().value); return st; };
export const run = (sql, ...a) => prep(sql).run(...a);
export const get = (sql, ...a) => prep(sql).get(...a);
export const all = (sql, ...a) => prep(sql).all(...a);
// One write transaction; rolls back on error.
export function tx(fn) {
    const d = need(); d.exec('BEGIN IMMEDIATE');
    try { const r = fn(); d.exec('COMMIT'); return r; } catch (e) { try { d.exec('ROLLBACK'); } catch { /* none open */ } throw e; }
}
export const isOpen = () => !!db;
