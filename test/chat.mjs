// Agent chat parsing (server/lib/chat.js), in the test box: node /opt/test/chat.mjs
// A Claude Code transcript and a Codex log are parsed into chat items, read incrementally (appended lines, a half
// written line), and a Claude-style permission prompt on screen becomes options the app can answer.
import fs from 'node:fs';
const C = await import('/opt/platopypus/server/lib/chat.js');
let failures = 0, checks = 0;
const check = (name, ok, extra = '') => { checks++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) failures++; };
let screen = '';
const metas = { claudeshell: { agent: 'claude', cwd: '/tmp/chat-demo', runAs: 'root' }, codexshell: { agent: 'codex', cwd: '/tmp/codex-demo', runAs: 'root' } };
C.setup({ shells: { shellMeta: n => metas[n] || null, tmux: async () => screen } });

// ---- Claude Code ----
const dir = '/root/.claude/projects/-tmp-chat-demo'; fs.mkdirSync(dir, { recursive: true }); const f = `${dir}/s1.jsonl`;
const L = o => JSON.stringify(o) + '\n';
fs.writeFileSync(f, L({ type: 'user', uuid: 'u1', timestamp: '2026-12-03T01:00:00Z', message: { role: 'user', content: 'Fix the failing test' } })
    + L({ type: 'assistant', uuid: 'a1', timestamp: '2026-12-03T01:00:05Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Looking at **the test** first.' }, { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: '/tmp/chat-demo/app.test.js' } }] } })
    + L({ type: 'user', uuid: 'u2', timestamp: '2026-12-03T01:00:06Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'a\nb\nc' }] } })
    + L({ type: 'assistant', uuid: 'a2', timestamp: '2026-12-03T01:00:09Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu2', name: 'Edit', input: { file_path: '/tmp/chat-demo/app.js', old_string: 'x\ny', new_string: 'x\ny\nz\nw' } }] } }));
let ch = await C.get('claudeshell');
const kinds = ch.items.map(i => i.kind).join(',');
check('a Claude transcript becomes user, assistant and tool items', kinds === 'user,assistant,tool,tool' && ch.source === 'claude', kinds);
check('the Read tool shows its result as done with the line count', ch.items[2].status === 'ok' && /Read app\.test\.js \(3 lines\)/.test(ch.items[2].summary), ch.items[2].summary);
check('an Edit shows added and removed lines, still running until its result', ch.items[3].added === 4 && ch.items[3].removed === 2 && ch.items[3].status === 'running');
check('assistant text stays markdown', ch.items[1].text === 'Looking at **the test** first.');
// appended: the edit's result, and half a line
fs.appendFileSync(f, L({ type: 'user', uuid: 'u3', timestamp: '2026-12-03T01:00:10Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'ok', is_error: true }] } }) + '{"type":"assistant","uuid":"a3","mess');
let r = C.read('claudeshell');
check('appended lines are read from where it stopped (the edit failed)', r.changed.some(i => i.id === ch.items[3].id && i.status === 'error') && r.st.items.length === 4);
fs.appendFileSync(f, 'age":{"role":"assistant","content":[{"type":"text","text":"Done now."}]},"timestamp":"2026-12-03T01:01:00Z"}\n');
r = C.read('claudeshell');
check('a half-written line is read once it is complete', r.changed.length === 1 && r.changed[0].text === 'Done now.', JSON.stringify(r.changed.map(i => i.text)));
check('paging: before a cursor gives the earlier items', (await C.get('claudeshell', { before: ch.items[2].id, limit: 10 })).items.length === 2);
// ---- a prompt on screen ----
screen = ` Do you want to make this edit to app.js?\n ❯ 1. Yes\n   2. Yes, and don't ask again this session\n   3. No, and tell Claude what to do differently (esc)\n`;
ch = await C.get('claudeshell');
check('a permission prompt on screen becomes options to answer', ch.state === 'waiting' && ch.prompt?.options.map(o => o.key).join(',') === '1,2,3,esc' && /make this edit/.test(ch.prompt.text), JSON.stringify(ch.prompt));
screen = 'All tests pass.\n> ';
check('no prompt, no waiting', !(await C.get('claudeshell')).prompt);
check('the status line says waiting with the question', C.statusLine('claudeshell', { screen: ' Do you want to proceed?\n ❯ 1. Yes\n   2. No\n' }).state === 'waiting');
// ---- Codex ----
const cd = '/root/.codex/sessions/2026/12/03'; fs.mkdirSync(cd, { recursive: true }); const cf = `${cd}/rollout-test.jsonl`;
fs.writeFileSync(cf, L({ type: 'session_meta', payload: { cwd: '/tmp/codex-demo' } }) + L({ type: 'response_item', timestamp: '2026-12-03T02:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'list files' }] } })
    + L({ type: 'response_item', timestamp: '2026-12-03T02:00:02Z', payload: { type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: ['ls', '-la'] }) } })
    + L({ type: 'response_item', timestamp: '2026-12-03T02:00:03Z', payload: { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ output: 'a b', metadata: { exit_code: 0 } }) } })
    + L({ type: 'response_item', timestamp: '2026-12-03T02:00:04Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Two files.' }] } }));
const cx = await C.get('codexshell');
check('a Codex log becomes user, tool (done) and assistant items', cx.source === 'codex' && cx.items.map(i => i.kind).join(',') === 'user,tool,assistant' && cx.items[1].status === 'ok' && cx.items[1].summary === 'ls -la', cx.items.map(i => `${i.kind}:${i.summary || i.text}`).join(' | '));
fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cf, { force: true });
console.log(failures ? `\n${failures} of ${checks} chat checks failed` : `\nall ${checks} chat checks passed`);
process.exit(failures ? 1 : 0);
