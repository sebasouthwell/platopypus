// Who the kernel's OOM killer takes when the box runs out of memory. Without this, everything PlatOpypus starts inherits
// its own protection (-900), and the kernel kills what is left: SSM, sshd, the system (this happened, 2.30.2).
//   protected  PLATO_PROTECT in /etc/platopypus.env: systemd units or process names, comma or space separated
//              (default: amazon-ssm-agent,ssh). Their processes get PLATO_PROTECT_SCORE (default -800). install.sh also
//              writes a systemd drop-in for each unit that exists, so they keep it when they restart.
//   shells     every shell, agent, server and build PlatOpypus starts gets PLATO_SHELL_OOM (default 300): first to go.
// Applied at start and every 5 minutes, to running processes too, so editing the list needs no reinstall (restart
// PlatOpypus to re-read the file). Reads /proc only; changes a score only where it is wrong.
import fs from 'node:fs';
import { log } from './log.js';

const num = (v, d, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : d; };
export const settings = () => ({
    protect: String(process.env.PLATO_PROTECT ?? 'amazon-ssm-agent,ssh').split(/[\s,]+/).map(s => s.trim().replace(/\.service$/, '')).filter(s => /^[\w@.-]{1,80}$/.test(s)),
    protectScore: num(process.env.PLATO_PROTECT_SCORE, -800, -1000, 0),
    shellScore: num(process.env.PLATO_SHELL_OOM, 300, 0, 1000),
});

function procs() {
    let ids = []; try { ids = fs.readdirSync('/proc').filter(d => /^\d+$/.test(d)); } catch { return []; }
    const out = [];
    for (const id of ids) { try { out.push({ id, cg: fs.readFileSync(`/proc/${id}/cgroup`, 'utf8'), comm: fs.readFileSync(`/proc/${id}/comm`, 'utf8').trim(), cmd: fs.readFileSync(`/proc/${id}/cmdline`, 'utf8'), ppid: (fs.readFileSync(`/proc/${id}/stat`, 'utf8').split(') ')[1] || '').split(' ')[1] }); } catch { /* gone */ } }
    return out;
}
function setScore(id, score, when) {
    try { const cur = Number(fs.readFileSync(`/proc/${id}/oom_score_adj`, 'utf8')); if (when(cur)) { fs.writeFileSync(`/proc/${id}/oom_score_adj`, String(score)); return 1; } } catch { /* gone, or not allowed */ }
    return 0;
}
export function apply() {
    const { protect, protectScore, shellScore } = settings(); const all = procs();
    // Protected: a process in one of the units' cgroups (unit.service, or a snap's snap.<name>.<name>.service), or one
    // whose name starts with the entry (process names are cut at 15 characters).
    const isProtected = p => protect.some(u => p.cg.includes(`/${u}.service`) || p.cg.includes(`/snap.${u}.${u}.service`) || (u.length >= 3 && p.comm.startsWith(u.slice(0, 15))));
    let prot = 0; for (const p of all) if (isProtected(p)) prot += setScore(p.id, protectScore, cur => cur > protectScore);
    // Shells: in a shell scope, or under the tmux server when there is no systemd.
    const tmuxPids = new Set(all.filter(p => /^tmux\0/.test(p.cmd) && /\0-L\0(plato|porthole)\0/.test(p.cmd) || /^tmux: server/.test(p.cmd)).map(p => p.id));
    const byId = new Map(all.map(p => [p.id, p]));
    const underTmux = p => { let q = p; for (let i = 0; i < 40 && q && q.id !== '1'; i++) { if (tmuxPids.has(q.id)) return true; q = byId.get(q.ppid); } return false; };
    let shells = 0; for (const p of all) if (!isProtected(p) && (/porthole-shells-|plato-shells-/.test(p.cg) || (tmuxPids.size && underTmux(p)))) shells += setScore(p.id, shellScore, cur => cur < shellScore);
    if (prot || shells) log('oom', `${prot ? `${prot} protected process(es) set to ${protectScore}` : ''}${prot && shells ? '; ' : ''}${shells ? `${shells} shell process(es) set to ${shellScore} (killed first under memory pressure)` : ''}`);
    return { protected: prot, shells };
}
// ---------- before starting another agent ----------
// Each agent (Claude Code, Codex, Cline, Antigravity) takes 100–250 MB and more while it works. Starting one when the
// box has less than PLATO_AGENT_MIN_MB (default 500) available asks first; unattended runs go ahead and send an alert.
const AGENT_COMMS = /^(claude|codex|\.?cline|agy|antigravity|gemini|opencode|qwen)$/;
export function memory() {
    const m = {}; try { for (const l of fs.readFileSync('/proc/meminfo', 'utf8').split('\n')) { const [k, v] = l.split(':'); if (v) m[k] = Number(v.trim().split(' ')[0]); } } catch { return null; }
    let agents = 0; try { for (const d of fs.readdirSync('/proc')) { if (!/^\d+$/.test(d)) continue; try { if (AGENT_COMMS.test(fs.readFileSync(`/proc/${d}/comm`, 'utf8').trim())) agents++; } catch { /* gone */ } } } catch { /* no /proc */ }
    return { availableMB: Math.round((m.MemAvailable || 0) / 1024), totalMB: Math.round((m.MemTotal || 0) / 1024), swapUsedMB: Math.round(((m.SwapTotal || 0) - (m.SwapFree || 0)) / 1024), agents };
}
export const agentMinMB = () => { const n = Number(process.env.PLATO_AGENT_MIN_MB); return Number.isInteger(n) && n >= 0 && n <= 65536 ? n : 500; };
// null when there is room; otherwise { message, availableMB, totalMB, agents, minMB }.
export function agentWarning() {
    const m = memory(); const min = agentMinMB(); if (!m || !m.totalMB || min === 0 || m.availableMB >= min) return null;
    return { ...m, minMB: min, message: `Memory is low: ${m.availableMB} MB free of ${m.totalMB} MB${m.agents ? ` with ${m.agents} agent process${m.agents === 1 ? '' : 'es'} running` : ''}${m.swapUsedMB > 100 ? `, ${m.swapUsedMB} MB in swap` : ''}. Another agent may push the box out of memory: close an agent you are not using first, or start it anyway.` };
}

let timer = null;
export function start() { if (timer) return; setTimeout(apply, 5000); timer = setInterval(apply, 5 * 60_000); timer.unref?.(); }
