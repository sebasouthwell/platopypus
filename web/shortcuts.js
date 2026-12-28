// Shortcuts: iPhone Shortcuts for anything on the box. Loaded on demand by app.js (setup(ctx) hands over its helpers).
// Describe what you want and an agent designs it from the actions apps offer, or build one yourself. Each Shortcut
// has its own token (shown once) that can call only its own actions; the steps to build it on the phone are written
// out with copy buttons (Apple only installs Shortcut files a Mac has signed).
let C = null; let poll = null;
export function setup(ctx) { C = ctx; }

// Steps come from the box (its markup, escaped values). Code marked data-copy copies on tap.
export function stepsHtml(steps) { return `<ol class="shc-steps">${steps.map(s => `<li>${s}</li>`).join('')}</ol>`; }
export function wireCopy(root) {
    root.querySelectorAll('code[data-copy]').forEach(c => { c.title = 'Tap to copy'; c.onclick = async () => { try { await navigator.clipboard.writeText(c.textContent); C.toast('Copied'); } catch { C.toast('Copy did not work here; select the text instead.', true); } }; });
}
export function showRecipe(title, steps, { fresh = false } = {}) {
    const { panel } = C.openDialog(`<h2>${C.icon('zap')}${C.esc(title)}</h2>
      ${fresh ? '<p class="shc-fresh">This is the only time the token is shown in full. Build the Shortcut now (tap any code to copy it), or make a new token later.</p>' : '<p class="muted small">The token is not shown again; if you need it, make a new token (the old one stops working).</p>'}
      ${stepsHtml(steps)}<div class="buttons"><button class="primary" data-close>Done</button></div>`);
    wireCopy(panel);
}

export async function load() {
    clearTimeout(poll);
    const el = C.$('#shc-body'); const r = await C.api('/api/shortcuts');
    const acts = r.actions.filter(a => a.available);
    const d = r.design || {};
    el.innerHTML = `
      <div class="card shc-card"><h3>${C.icon('claude')}Describe a Shortcut</h3>
        <p class="muted small">“When I pay with my Curve card, log it in Finance”, “a button that tells me what's running and how much I've got left”, “at 9 pm, read me today's spending”. An agent picks from what this box offers and writes the steps; you check them and create it.</p>
        <form id="shc-design"><textarea name="t" rows="3" maxlength="1000" placeholder="What should it do, and when?">${C.esc(d.status === 'running' ? d.request || '' : '')}</textarea><button class="primary" ${d.status === 'running' ? 'disabled' : ''}>${d.status === 'running' ? 'Designing…' : 'Design it'}</button></form>
        ${d.status === 'stopped' ? '<p class="muted small">The designer stopped without a proposal (often a usage limit). Try again later, or build one yourself below.</p>' : ''}
        ${d.proposal ? proposalHtml(d.proposal, r) : ''}
      </div>
      <div class="card shc-card"><h3>${C.icon('plus')}Build one yourself</h3>
        <form id="shc-build" class="shc-build">
          <label>Name<input name="title" maxlength="60" placeholder="How much left"></label>
          <label>Starts<select name="trigger">${Object.entries(r.triggers).map(([k, t]) => `<option value="${k}">${C.esc(t)}</option>`).join('')}</select></label>
          <label>Detail <span class="muted">(which cards, what time, where)</span><input name="detail" maxlength="80"></label>
          <label>Does<select name="a1">${acts.map(a => `<option value="${a.key}">${C.esc(a.title)}</option>`).join('')}</select></label>
          <label>Then <span class="muted">(optional)</span><select name="a2"><option value="">Nothing more</option>${acts.map(a => `<option value="${a.key}">${C.esc(a.title)}</option>`).join('')}</select></label>
          <label>At the end<select name="ending"><option value="show">Show the result</option><option value="speak">Speak it</option><option value="notify">Show a notification</option><option value="none">Nothing</option></select></label>
          <button class="primary">Create Shortcut</button></form>
        <details class="shc-acts"><summary class="muted small">What Shortcuts can do on this box (${acts.length})</summary>${r.actions.map(a => `<div class="shc-act ${a.available ? '' : 'off'}"><b>${C.esc(a.title)}</b> <code>${C.esc(a.key)}</code>${a.available ? '' : ' <span class="tag dim">add its app first</span>'}<div class="muted small">${C.esc(a.description)}</div></div>`).join('')}</details>
      </div>
      <h3 class="shc-h">Your Shortcuts</h3>
      ${r.recipes.length ? r.recipes.map(x => `<div class="card shc-card shc-item"><div class="shc-row"><b>${C.esc(x.title)}</b><span class="muted small">${C.esc(r.triggers[x.trigger.kind] || '')}${x.trigger.detail ? ` · ${C.esc(x.trigger.detail)}` : ''}</span></div>
          <div class="muted small">${x.actions.map(k => C.esc((r.actions.find(a => a.key === k) || {}).title || k)).join(' → ')} · ${x.lastUsed ? `last used ${C.esc(new Date(x.lastUsed).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }))}, ${x.uses} times` : 'not used yet'}</div>
          ${x.note ? `<div class="small">${C.esc(x.note)}</div>` : ''}
          <div class="shc-acts2"><button class="btn" data-steps="${x.id}">Steps</button><button class="btn" data-rot="${x.id}">New token</button><button class="btn danger" data-del="${x.id}">Delete</button></div></div>`).join('') : '<p class="muted">None yet.</p>'}
      <div class="card shc-card"><h3>Do it on your iPhone</h3><p class="muted small">Shortcuts are built in the Shortcuts app on the phone. Open PlatOpypus there (scan this), go to More → Shortcuts, and follow the steps.</p>${C.qrDataUrl ? `<img class="shc-qr" alt="QR code to open PlatOpypus on your iPhone" src="${C.qrDataUrl(location.origin)}">` : ''}</div>`;
    const df = C.$('#shc-design', el);
    df.onsubmit = async e => { e.preventDefault(); try { await C.api('/api/shortcuts/design', { method: 'POST', body: { text: df.t.value } }); C.toast('The designer is on it.'); load(); } catch (err) { C.toast(err.message, true); } };
    const bf = C.$('#shc-build', el);
    bf.onsubmit = async e => { e.preventDefault(); const calls = [{ action: bf.a1.value }, ...(bf.a2.value ? [{ action: bf.a2.value }] : [])]; await create({ title: bf.title.value || (acts.find(a => a.key === bf.a1.value) || {}).title, trigger: { kind: bf.trigger.value, detail: bf.detail.value }, calls, ending: bf.ending.value }); };
    el.querySelector('[data-make]')?.addEventListener('click', () => create(d.proposal));
    el.querySelectorAll('[data-steps]').forEach(b => b.onclick = () => { const x = r.recipes.find(y => y.id === b.dataset.steps); showRecipe(x.title, x.steps); });
    el.querySelectorAll('[data-rot]').forEach(b => b.onclick = async () => { if (!(await C.confirmDialog({ title: 'Make a new token?', text: 'The Shortcut on your phone stops working until you paste the new one in.', action: 'New token', danger: false }))) return; try { const x = await C.api(`/api/shortcuts/${b.dataset.rot}/rotate`, { method: 'POST', body: {} }); showRecipe(x.recipe.title, x.steps, { fresh: true }); load(); } catch (err) { C.toast(err.message, true); } });
    el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { if (!(await C.confirmDialog({ title: 'Delete this Shortcut?', text: 'Its token stops working at once.', action: 'Delete' }))) return; try { await C.api(`/api/shortcuts/${b.dataset.del}/delete`, { method: 'POST', body: {} }); load(); } catch (err) { C.toast(err.message, true); } });
    wireCopy(el);
    if (d.status === 'running') poll = setTimeout(() => { if (!C.$('#page-shortcuts')?.hidden) load().catch(() => {}); }, 4000);
}
function proposalHtml(p, r) {
    if (p.missing && !(p.calls || []).length) return `<div class="shc-prop"><b>Nothing on this box does that yet.</b><div class="muted small">${C.esc(p.missing)}</div></div>`;
    return `<div class="shc-prop"><div class="shc-row"><b>${C.esc(p.title)}</b><span class="muted small">${C.esc(r.triggers[p.trigger?.kind] || '')}${p.trigger?.detail ? ` · ${C.esc(p.trigger.detail)}` : ''}</span></div>
      <div class="small">${(p.calls || []).map(c => C.esc((r.actions.find(a => a.key === c.action) || {}).title || c.action)).join(' → ')}${p.ending && p.ending !== 'none' ? ` → ${C.esc({ show: 'show the result', speak: 'speak it', notify: 'notification' }[p.ending] || '')}` : ''}</div>
      ${p.note ? `<div class="muted small">${C.esc(p.note)}</div>` : ''}<button class="primary" data-make>Create this Shortcut</button></div>`;
}
async function create(body) {
    try { const x = await C.api('/api/shortcuts', { method: 'POST', body }); showRecipe(x.recipe.title, x.steps, { fresh: true }); load(); }
    catch (e) { C.toast(e.message, true); }
}
