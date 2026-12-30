// Agent tools, declared once per app. An app registers its tools here (name, description, typed input, handler) and
// a context function that works out what a shell may act on (for example the Job Hunt folder). From that one list:
//   GET  /api/agent/tools/<app>          the tools (for bin/plato-mcp and bin/plato-tool)
//   POST /api/agent/tools/<app>/<name>   call one, as the calling agent shell (checked like every agent route)
// bin/plato-mcp <app> serves them over MCP; bin/plato-tool <app> <tool> runs one from a shell. No per-app CLI or MCP code.
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const APPS = new Map();
// app: { context(shell) → ctx (throw 403 if this shell may not use the app), tools: [{ name, description, inputSchema, run(ctx, args, by) → string|object }] }
export function registerApp(name, app) { APPS.set(name, app); }
export const apps = () => [...APPS.keys()];
// app.allowed(shell) → tool names this shell may use (null = all): e.g. a Finance email job only saves what it read.
const allowedFor = (app, shell) => { const a = app.allowed ? app.allowed(shell) : null; return a ? new Set(a) : null; };
export function list(name, shell) {
    const app = APPS.get(name); if (!app) throw httpError(404, 'No such app.'); app.context(shell);
    const ok = allowedFor(app, shell);
    return app.tools.filter(t => !ok || ok.has(t.name)).map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema || { type: 'object', properties: {} } }));
}
export async function call(name, tool, shell, args = {}, by = 'agent') {
    const app = APPS.get(name); if (!app) throw httpError(404, 'No such app.');
    const ctx = app.context(shell);
    const ok = allowedFor(app, shell);
    const t = app.tools.find(x => x.name === tool && (!ok || ok.has(x.name))); if (!t) throw httpError(ok && app.tools.some(x => x.name === tool) ? 403 : 404, ok ? `This job cannot use ${tool}. Its tools: ${[...ok].join(', ')}.` : `No tool ${tool}. Tools: ${app.tools.map(x => x.name).join(', ')}.`);
    for (const req of t.inputSchema?.required || []) if (args[req] === undefined || args[req] === null || args[req] === '') throw httpError(400, `${tool} needs ${req}.`);
    const out = await t.run(ctx, args, by);
    // A tool can show the agent a picture (e.g. a receipt photo): { text, image: { data (base64), mimeType } }.
    if (out && typeof out === 'object' && out.image?.data && /^image\/(jpeg|png|webp|gif)$/.test(out.image.mimeType || '')) return { text: String(out.text || ''), image: { data: String(out.image.data), mimeType: out.image.mimeType } };
    return typeof out === 'string' ? { text: out } : { text: JSON.stringify(out, null, 1), data: out };
}
// Small helpers for writing tool schemas.
export const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
export const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
export const bool = description => ({ type: 'boolean', description });
export const arr = (description, items = { type: 'string' }) => ({ type: 'array', description, items });
export const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });
