// The web bridge: the phone app reaches the web app's own JSON API at /api/app/v1/web/<path>, with its device token,
// so every screen behaves exactly as on the website (contract v0.8). Default deny: only the rows below pass, each with
// the scope it needs, checked before the website's handler runs:
//   read      no signature                 act       no signature (plain changes)
//   confirm   the confirm key (presence)   approve   the approval key (biometry) on a device allowed to approve root
//   reveal    secrets: refused unless the device holds vault.reveal (none does yet)
// Never bridged: sign-in and setup, passkeys, password, two-step codes, sessions, /app/connect, OAuth starts, /api/agent/*
// and anything returning the box token. Files: the state folder, /etc, keys and agent logins are refused at any scope;
// outside the work folders (Projects, Research, Lab, Cases, Jobs, the agent user's scratch) a read needs confirm.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import * as agentUser from './agentuser.js';
import * as files from './files.js';
import * as services from './services.js';
import * as live from './live.js';
import * as portholerun from './portholerun.js';

function httpError(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
let shellsMod = null;
export function setup({ shells }) { shellsMod = shells; }

// ---------- files ----------
const FORBIDDEN = () => [config.state, '/etc', '/root/.ssh', '/root/.platopypus', '/root/.porthole', '/root/.config', '/root/.aws', '/proc', '/sys', '/boot', '/var/lib', '/home/agent/.ssh', '/home/agent/.claude', '/home/agent/.codex', '/home/agent/.config', '/root/.claude', '/root/.codex', '/root/.agent-profiles', '/home/agent/.agent-profiles'].filter(Boolean);
const WORK = () => { const a = agentUser.info(); return ['Projects', 'Research', 'Lab', 'Cases', 'Jobs'].map(d => path.join(config.root, d)).concat(a?.home ? [path.join(a.home, 'scratch')] : []); };
const within = (p, roots) => roots.some(r => p === r || p.startsWith(r + path.sep));
// 'ok' (a work folder), 'outside' (allowed with confirm) or throws (refused).
function filePlace(rel) {
    if (rel === undefined || rel === null || rel === '') return 'outside';
    let abs; try { abs = files.resolveInRoot(String(rel)); } catch (e) { throw httpError(e.status || 400, 'bad_input', e.message); }
    let real = abs; try { real = fs.realpathSync(abs); } catch { /* new path */ }
    if (within(real, FORBIDDEN()) || /(^|\/)(vault\.key|box\.key|token|security\.json|auth-sessions\.json|devices\.json|id_[a-z0-9]+|\.env)$/.test(real) || /\/Finance\/(ledger\.sqlite|imports(\/|$))/.test(real)) throw httpError(403, 'scope', 'That path is not reachable from the app.');
    return within(real, WORK()) ? 'ok' : 'outside';
}
function wholeFolderSafe(rel) {
    let real; try { real = fs.realpathSync(files.resolveInRoot(String(rel || '.'))); } catch { return true; }
    let st; try { st = fs.statSync(real); } catch { return true; } if (!st.isDirectory()) return true;
    if (FORBIDDEN().some(f => f === real || f.startsWith(real === '/' ? '/' : real + path.sep))) throw httpError(403, 'scope', 'That folder holds files the app cannot reach; pick a folder inside it.');
    return true;
}
const folderRule = (base, keys) => ctx => { for (const k of keys) { const v = ctx.query.get(k) ?? ctx.body?.[k]; if (v !== undefined) wholeFolderSafe(v); } return fileRule(base, keys)(ctx); };
const fileRule = (base, keys) => ({ query, body }) => { let worst = 'ok'; for (const k of keys) { const v = query.get(k) ?? body?.[k]; if (v !== undefined && v !== null && filePlace(v) === 'outside') worst = 'outside'; } return worst === 'ok' ? base : base === 'read' || base === 'act' ? 'confirm' : base; };

// ---------- shells ----------
const shellRunsAsRoot = name => (shellsMod?.shellMeta(decodeURIComponent(String(name)))?.runAs || 'root') !== 'agent';
function newShellRule({ body }) {
    const kind = body?.kind || 'shell';
    if (kind === 'remote-control') return 'approve';
    let runAs = body?.runAs ?? null;
    if (runAs === null) runAs = (kind === 'agent' || kind === 'claude') && agentUser.available() && agentUser.loginsMoved() ? 'agent' : 'root';
    return runAs === 'root' ? 'approve' : 'confirm';
}

// ---------- services: what runs as root ----------
const svcRoot = async slug => { const s = (await services.list().catch(() => [])).find(x => x.slug === slug); return !s || !s.runAs || s.runAs === 'root'; };
const liveRoot = async (project, key) => { const p = (await live.list().catch(() => [])).find(x => x.project === decodeURIComponent(project)); const s = p?.services.find(x => x.key === key); return !!(s && (s.wantsRoot || s.runAs === 'root')); };
function portUids(port) { const hex = Number(port).toString(16).toUpperCase().padStart(4, '0'); const u = new Set(); for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) { let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; } for (const l of t.split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c.length > 7 && c[3] === '0A' && c[1].endsWith(`:${hex}`)) u.add(Number(c[7])); } } return [...u]; }

// ---------- the allow-list (build order 1: shells, 2: home, 3: services) ----------
const S = '([^/]{1,80})';
const ROWS = [
    // 1. Shells
    ['GET', /^\/api\/shells$/, 'read'],
    ['GET', /^\/api\/usage$/, 'read'],
    ['GET', /^\/api\/agents$/, 'read'],
    ['GET', /^\/api\/agent-user$/, 'read'],
    ['GET', /^\/api\/agents\/claude\/profiles$/, 'read'],
    ['POST', /^\/api\/agents\/claude\/profiles$/, 'confirm'],
    ['GET', /^\/api\/projects\/profile$/, fileRule('read', ['path', 'abs'])],
    ['PUT', /^\/api\/projects\/profile$/, fileRule('act', ['path', 'abs'])],
    ['POST', /^\/api\/shells$/, newShellRule],
    ['DELETE', new RegExp(`^/api/shells/${S}$`), 'confirm'],
    ['GET', new RegExp(`^/api/shells/${S}/scrollback$`), ({ m }) => (shellRunsAsRoot(m[1]) ? 'confirm' : 'read')],
    ['GET', new RegExp(`^/api/shells/${S}/mouse$`), 'read'],
    ['POST', new RegExp(`^/api/shells/${S}/mouse$`), 'act'],
    ['GET', new RegExp(`^/api/shells/${S}/creds$`), 'reveal'],
    ['POST', /^\/api\/creds\/[a-f0-9]+\/values$/, 'reveal'],
    ['GET', /^\/api\/history$/, 'read'],
    ['GET', /^\/api\/files$/, fileRule('read', ['path'])],
    ['GET', /^\/api\/files\/icon$/, fileRule('read', ['path'])],
    ['GET', /^\/api\/files\/read$/, fileRule('read', ['path'])],
    ['GET', /^\/api\/files\/download$/, folderRule('read', ['path'])],
    ['POST', /^\/api\/files\/mkdir$/, fileRule('act', ['path'])],
    ['PUT', /^\/api\/files\/upload$/, fileRule('act', ['path'])],
    // 2. Home
    ['GET', /^\/api\/home$/, 'read'],
    ['GET', /^\/api\/quick$/, 'read'],
    ['POST', /^\/api\/quick\/pins$/, 'act'],
    ['DELETE', /^\/api\/quick\/pins\/[a-f0-9]{12}$/, 'act'],
    ['DELETE', /^\/api\/quick\/recents$/, 'act'],
    ['GET', /^\/api\/oneshot$/, 'read'],
    ['GET', /^\/api\/services$/, 'read'],
    ['GET', /^\/api\/creds$/, ({ query }) => (query.get('values') === '1' ? 'reveal' : 'read')],
    ['GET', /^\/api\/elevate\/pending$/, 'read'],
    // 3. Services
    ['GET', /^\/api\/servers$/, 'read'],
    ['GET', /^\/api\/servers\/[a-z0-9-]{1,40}\/logs$/, 'read'],
    ['POST', /^\/api\/servers\/run$/, 'approve'],                                   // runs a command it is given, as root
    ['POST', /^\/api\/servers$/, 'confirm'],
    ['POST', /^\/api\/servers\/([a-z0-9-]{1,40})\/(start|restart)$/, async ({ m }) => (await svcRoot(m[1]) ? 'approve' : 'confirm')],
    ['POST', /^\/api\/servers\/[a-z0-9-]{1,40}\/stop$/, 'confirm'],
    ['DELETE', /^\/api\/servers\/[a-z0-9-]{1,40}$/, 'confirm'],
    ['GET', /^\/api\/live$/, 'read'],
    ['GET', /^\/api\/live\/check$/, 'read'],
    ['GET', /^\/api\/live\/[^/]{1,80}\/[a-z0-9-]{1,31}\/logs$/, 'read'],
    ['GET', /^\/api\/live\/[^/]{1,80}\/[a-z0-9-]{1,31}\/groups\/\d{1,3}$/, 'read'],
    ['POST', /^\/api\/live\/([^/]{1,80})\/([a-z0-9-]{1,31})\/(start|restart)$/, async ({ m }) => (await liveRoot(m[1], m[2]) ? 'approve' : 'confirm')],
    ['POST', /^\/api\/live\/[^/]{1,80}\/[a-z0-9-]{1,31}\/(stop|hostname|pull)$/, 'confirm'],
    ['POST', /^\/api\/live\/([^/]{1,80})\/([a-z0-9-]{1,31})\/(actions\/\d{1,3}|groups\/\d{1,3}\/actions\/\d{1,3})$/, async ({ m }) => (await liveRoot(m[1], m[2]) ? 'approve' : 'confirm')],
    ['POST', /^\/api\/live\/[^/]{1,80}\/[a-z0-9-]{1,31}\/root$/, 'approve'],          // approving a service's root run
    ['DELETE', /^\/api\/live\/[^/]{1,80}\/[a-z0-9-]{1,31}\/root$/, 'confirm'],
    ['POST', /^\/api\/live\/[^/]{1,80}\/[a-z0-9-]{1,31}\/credentials\/\d{1,3}$/, 'reveal'],
    ['GET', /^\/api\/tunnels$/, 'read'],
    ['POST', /^\/api\/tunnels$/, ({ body }) => (portUids(body?.port).includes(0) ? 'approve' : 'confirm')],   // exposing a root service is a root decision
    ['DELETE', /^\/api\/tunnels\/\d{1,5}$/, 'confirm'],
    ['POST', /^\/api\/tunnels\/\d{1,5}\/extend$/, 'act'],
    ['GET', /^\/api\/zoned$/, 'read'],
    ['GET', /^\/api\/zoned\/prereq$/, 'read'],
    ['POST', /^\/api\/zoned(\/repoint)?$/, 'confirm'],
    ['DELETE', /^\/api\/zoned\/[a-z0-9-]{1,50}$/, 'confirm'],
    // Docker is root-equivalent: starting containers from images or compose files needs approve + root.
    ['GET', /^\/api\/docker$/, 'read'],
    ['GET', /^\/api\/docker\/apps$/, 'read'],
    ['GET', /^\/api\/docker\/logo$/, 'read'],
    ['GET', /^\/api\/docker\/containers\/[^/]{1,128}\/logs$/, 'read'],
    ['POST', /^\/api\/docker\/inspect$/, 'act'],
    ['POST', /^\/api\/docker\/run$/, 'approve'],
    ['POST', /^\/api\/docker\/apps\/[a-z0-9-]+$/, 'approve'],
    ['POST', /^\/api\/docker\/compose\/[^/]{1,128}\/up$/, 'approve'],
    ['POST', /^\/api\/docker\/compose\/[^/]{1,128}\/(down|restart|pull)$/, 'confirm'],
    ['POST', /^\/api\/docker\/containers\/[^/]{1,128}\/(start|stop|restart|remove)$/, 'confirm'],
    ['GET', /^\/api\/codeserver$/, 'read'],
    ['POST', /^\/api\/codeserver\/(start|stop|share|project\/start)$/, 'confirm'],
    ['DELETE', /^\/api\/codeserver\/share$/, 'confirm'],
    ['POST', /^\/api\/codeserver\/project\/[a-z0-9_.-]+\/(stop|share|unshare)$/, 'confirm'],
    ['DELETE', /^\/api\/codeserver\/project\/[a-z0-9_.-]+\/share$/, 'confirm'],
    ['POST', /^\/api\/codeserver\/(password|password\/rotate)$/, 'reveal'],
    ['POST', /^\/api\/codeserver\/project\/[a-z0-9_.-]+\/password$/, 'reveal'],
    ['GET', /^\/api\/portholerun$/, 'read'],
    ['POST', /^\/api\/portholerun\/run$/, async ({ body }) => { try { const pl = await portholerun.plan(String(body?.abs || '')); return pl.runAs === 'service' || pl.runAs === 'agent' ? 'confirm' : 'approve'; } catch { return 'approve'; } }],
    ['POST', /^\/api\/portholerun\/stop$/, 'confirm'],
    // 4. Files, git, projects
    ['GET', /^\/api\/files\/zip(\/plan)?$/, folderRule('read', ['path'])],
    ['PUT', /^\/api\/files\/write$/, fileRule('act', ['path'])],
    ['POST', /^\/api\/files\/(create|rename)$/, fileRule('act', ['path'])],
    ['POST', /^\/api\/files\/move$/, ctx => { fileRule('act', ['path', 'to'])(ctx); return 'confirm'; }],
    ['POST', /^\/api\/files\/trash$/, ctx => { fileRule('act', ['path'])(ctx); return 'confirm'; }],
    ['POST', /^\/api\/files\/transfer$/, ctx => { folderRule('read', ['path'])(ctx); return 'confirm'; }],   // a public one-time link
    ['GET', /^\/api\/files\/transfers$/, 'read'],
    ['GET', /^\/api\/prefs$/, 'read'],
    ['PUT', /^\/api\/prefs$/, 'act'],
    ['GET', /^\/api\/agent-ready$/, fileRule('read', ['path'])],
    ['POST', /^\/api\/agent-ready$/, fileRule('act', ['path'])],
    ['GET', /^\/api\/projects\/repo$/, fileRule('read', ['path', 'abs'])],
    ['PUT', /^\/api\/projects\/repo$/, ctx => { fileRule('act', ['path', 'abs'])(ctx); return 'confirm'; }],
    ['GET', /^\/api\/projects\/repo\/all$/, 'read'],
    ['GET', /^\/api\/projects\/links$/, fileRule('read', ['path', 'abs'])],
    ['POST', /^\/api\/projects\/upgrade$/, ctx => { fileRule('act', ['path', 'abs'])(ctx); return 'confirm'; }],
    ['POST', /^\/api\/projects\/profile\/cve-checked$/, fileRule('act', ['path', 'abs'])],
    ['GET', /^\/api\/git\/status$/, fileRule('read', ['path'])],
    ['POST', /^\/api\/git\/(init|commit|push|pull|publish)$/, ctx => { fileRule('act', ['path'])(ctx); return 'confirm'; }],
    ['POST', /^\/api\/git\/clone$/, ctx => { fileRule('act', ['dest'])(ctx); return 'confirm'; }],
    ['GET', /^\/api\/github\/(account|repos|sshkey)$/, 'read'],
    // Shortcuts: reading is plain; creating, rotating or deleting one (a token) needs confirm; the designer is a plain change.
    ['GET', /^\/api\/shortcuts(\/design)?$/, 'read'],
    ['POST', /^\/api\/shortcuts\/design$/, 'act'],
    ['POST', /^\/api\/shortcuts(\/s[0-9a-f]{8}\/(delete|rotate))?$/, 'confirm'],
    // Finance: reads, imports and categorising are plain changes; removing an account or undoing an import needs confirm.
    ['GET', /^\/api\/finance(\/(accounts|imports|tx|tx\/t[0-9a-f]{8}|check|rules|tags|income|log|sources|limits|bills|patterns|plans|daily|chat|agent|checkins|shortcut|invest|invest\/whatif|today|logo\/[a-z0-9.-]{3,60}|bills\/page|bills\/month|bills\/b[0-9a-f]{8}\/detail))?$/, 'read'],
    ['POST', /^\/api\/finance\/(limits|limits\/l[0-9a-f]{8}|bills\/refresh|bills\/b[0-9a-f]{8}|alerts|sources\/starling\/sync|sources\/sheet\/sync|sources\/sheet\/tabs|plans|plans\/p[0-9a-f]{8}|chat|chat\/m[0-9a-f]{8}\/(confirm|dismiss)|checkins\/c[0-9a-f]{8}|shortcut\/cards|sources\/monzo\/sync|invest\/sync|invest\/settings|invest\/holdings|invest\/holdings\/h[0-9a-f]{8}|invest\/holdings\/h[0-9a-f]{8}\/price|tx\/t[0-9a-f]{8}\/describe|categories|bills\/b[0-9a-f]{8}\/alert|bills\/b[0-9a-f]{8}\/links|bills\/b[0-9a-f]{8}\/links\/l[0-9a-f]{8}\/delete|merchant\/site|day\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/tag)$/, 'act'],
    ['POST', /^\/api\/finance\/(sources\/starling|sources\/starling\/webhook-key|sources\/starling\/disconnect|sources\/sheet|sources\/sheet\/disconnect|limits\/l[0-9a-f]{8}\/delete|plans\/p[0-9a-f]{8}\/delete|chat\/clear|agent\/categorise|agent\/email|agent\/prices|agent\/describe|agent\/lookup|agent\/links|agent\/logos|categories\/c-[a-z0-9-]{1,45}\/delete|sources\/monzo|sources\/monzo\/disconnect|invest\/(t212|kraken|coinbase)|invest\/(t212|kraken|coinbase)\/disconnect|invest\/holdings\/h[0-9a-f]{8}\/delete)$/, 'confirm'],
    ['POST', /^\/api\/finance\/(setup|settings|accounts|accounts\/a[0-9a-f]{8}|preview|import|tx\/t[0-9a-f]{8}\/(category|tags|note)|merchant|rules)$/, 'act'],
    ['POST', /^\/api\/finance\/(accounts\/a[0-9a-f]{8}\/delete|imports\/i[0-9a-f]{8}\/undo|rules\/r[0-9a-f]{8}\/delete)$/, 'confirm'],
];
// rule for a request, or null (not bridged). ctx: { query: URLSearchParams, body }
export async function rule(method, p, ctx) {
    for (const [m, re, r] of ROWS) {
        if (m !== method) continue; const mm = p.match(re); if (!mm) continue;
        return typeof r === 'function' ? await r({ ...ctx, m: mm }) : r;
    }
    return null;
}
// What the challenge answers.
export const keyOf = r => (r === 'approve' ? 'approve' : r === 'confirm' ? 'confirm' : 'none');
export const needsBody = r => r === 'confirm' || r === 'approve';
export const PATH_RE = /^\/api\/[\w./%:@~-]{1,200}$/;
