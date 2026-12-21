// Self-check run bookkeeping (2.36): run inside the test box.   node /opt/test/selfcheck-runs.mjs
// Auto-waiting for findings bundled in a tool that already waits upstream; apt changes made by unattended-upgrades
// during a run kept apart from the run's own.
import fs from 'node:fs';
import path from 'node:path';

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : `  ${String(extra).slice(0, 300)}`}`); };
const { config } = await import('/opt/platopypus/server/lib/config.js');
const sc = await import('/opt/platopypus/server/lib/selfcheck.js');
const up = path.join(config.state, 'selfcheck', 'upstream.json');
const saved = fs.existsSync(up) ? fs.readFileSync(up, 'utf8') : null;
try {
    const TOOL = 'zz-plato-test-tool-nonexistent';   // not on npm: its "latest" lookup gives nothing, so the entry stays
    fs.mkdirSync(path.dirname(up), { recursive: true });
    fs.writeFileSync(up, JSON.stringify({ old1: { on: TOOL, ecosystem: 'npm', version: '3.0.76', why: 'test', at: Date.now() } }));
    const ts = [{ id: 'box', findings: [
        { id: 'new-same', name: 'cross-spawn', bundledIn: { name: TOOL, version: '3.0.76' } },
        { id: 'new-older', name: 'undici', bundledIn: { name: TOOL, version: '3.0.75' } },
        { id: 'new-other', name: 'tar', bundledIn: { name: 'npm', version: '11.21.3' } },
        { id: 'plain', name: 'openssl' },
    ] }];
    await sc.markWaiting(ts);
    const by = Object.fromEntries(ts[0].findings.map(x => [x.id, x]));
    check('a new finding bundled in a tool already waiting at the installed version is marked waiting', by['new-same'].waiting?.on === TOOL && JSON.parse(fs.readFileSync(up, 'utf8'))['new-same']?.auto === true);
    check('not when the installed tool is older than the version it waits at (updating it may help)', !by['new-older'].waiting);
    check('not for a different tool, nor for a finding that is not bundled', !by['new-other'].waiting && !by.plain.waiting);
    check('the target counts what waits', ts[0].waiting === 1);

    const hist = '/var/log/apt/history.log'; const hadHist = fs.existsSync(hist) ? fs.readFileSync(hist, 'utf8') : null;
    const stamp = d => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}  ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
    const now = new Date(), old = new Date(Date.now() - 3 * 3600_000);
    fs.mkdirSync(path.dirname(hist), { recursive: true });
    fs.writeFileSync(hist, [
        `Start-Date: ${stamp(old)}\nCommandline: /usr/bin/unattended-upgrade\nUpgrade: oldpkg:amd64 (1, 2)\nEnd-Date: ${stamp(old)}\n`,
        `Start-Date: ${stamp(now)}\nCommandline: /usr/bin/unattended-upgrade\nUpgrade: perl:amd64 (5.38.2-3.2ubuntu0.7, 5.38.2-3.2ubuntu0.8), libbpf1:amd64 (1:1.3.0-2build2, 1:1.3.0-2ubuntu0.1), wget:amd64 (1.21.4-1ubuntu4.5, 1.21.4-1ubuntu4.6)\nEnd-Date: ${stamp(now)}\n`,
        `Start-Date: ${stamp(now)}\nCommandline: apt-get install -y --only-upgrade nodejs\nRequested-By: agent (1001)\nUpgrade: nodejs:amd64 (22.23.5-1nodesource1, 22.24.0-1nodesource1)\nEnd-Date: ${stamp(now)}\n`,
    ].join('\n'));
    const out = sc.changedOutside(Date.now() - 5 * 60_000);
    check('packages unattended-upgrades changed during the run are told apart', out.has('perl') && out.has('libbpf1') && out.has('wget'), [...out].join(','));
    check('the run\'s own apt-get and earlier upgrades are not', !out.has('nodejs') && !out.has('oldpkg'), [...out].join(','));
    if (hadHist === null) fs.rmSync(hist); else fs.writeFileSync(hist, hadHist);
} finally { if (saved === null) fs.rmSync(up, { force: true }); else fs.writeFileSync(up, saved); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
