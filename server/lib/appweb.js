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
    if (within(real, FORBIDDEN()) || /(^|\/)(vault\.key|box\.key|token|security\.json|auth-sessions\.json|devices\.json|id_[a-z0-9]+|\.env)$/.test(real)) throw httpError(403, 'scope', 'That path is not reachable from the app.');
    return within(real, WORK()) ? 'ok' : 'outside';
}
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

// ---------- the allow-list (build order 1: shells, 2: home) ----------
const S = '([^/]{1,80})';
const ROWS = [
    // 1. Shells
    ['GET', /^\/api\/shells$/, 'read'],
    ['GET', /^\/api\/usage$/, 'read'],
    ['GET', /^\/api\/agents$/, 'read'],
    ['GET', /^\/api\/agent-user$/, 'read'],
    ['GET', /^\/api\/agents\/claude\/profiles$/, 'read'],
    ['POST', /^\/api\/agents\/claude\/profiles$/, 'confirm'],
    ['GET', /^\/api\/projects\/profile$/, 'read'],
    ['PUT', /^\/api\/projects\/profile$/, 'act'],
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
    ['GET', /^\/api\/files\/download$/, fileRule('read', ['path'])],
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
];
// rule for a request, or null (not bridged). ctx: { query: URLSearchParams, body }
export function rule(method, p, ctx) {
    for (const [m, re, r] of ROWS) {
        if (m !== method) continue; const mm = p.match(re); if (!mm) continue;
        return typeof r === 'function' ? r({ ...ctx, m: mm }) : r;
    }
    return null;
}
// What the challenge answers.
export const keyOf = r => (r === 'approve' ? 'approve' : r === 'confirm' ? 'confirm' : 'none');
export const needsBody = r => r === 'confirm' || r === 'approve';
export const PATH_RE = /^\/api\/[\w./%:@~-]{1,200}$/;
