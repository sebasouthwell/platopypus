// /app/connect: the PlatOpypus app opened this page in the system browser to be connected to this box.
// Sign in (again, if the last sign-in was more than 10 minutes ago), then Allow: the box makes a one-time code and sends
// the browser back to plato://connected. Cancel sends plato://connected?error=cancelled. Nothing else leaves this page.
(() => {
    const $ = s => document.querySelector(s);
    const q = new URLSearchParams(location.search);
    const req = { state: q.get('state') || '', challenge: q.get('challenge') || '', dk: q.get('dk') || '', name: (q.get('name') || '').slice(0, 60), model: (q.get('model') || '').slice(0, 60) };
    const WA = window.SimpleWebAuthnBrowser;
    const show = id => { for (const s of ['#cx-signin', '#cx-allow', '#cx-done']) $(s).hidden = s !== id; };
    const okState = /^[A-Za-z0-9_-]{8,256}$/.test(req.state), okHash = s => /^[A-Za-z0-9_-]{43}$/.test(s);
    if (!okState || !okHash(req.challenge) || !okHash(req.dk)) { $('#cx-bad').hidden = false; return; }

    async function call(path, body) {
        const res = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Plato': '1' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { const e = new Error(data.error || res.statusText); e.status = res.status; e.data = data; throw e; }
        return data;
    }
    const leave = url => { show('#cx-done'); location.href = url; };
    const cancel = () => leave(`plato://connected?error=cancelled&state=${encodeURIComponent(req.state)}`);

    // ---------- signing in ----------
    let ticket = null;
    async function signIn(again) {
        let info = {}; try { info = await call('/api/login'); } catch { /* offline */ }
        show('#cx-signin'); $('#cx-signin-sub').textContent = again ? 'Sign in again to connect a device (your last sign-in was over 10 minutes ago)' : 'Sign in to connect the app';
        const canPasskey = !!(info.hasPasskeys && WA && WA.browserSupportsWebAuthn() && window.isSecureContext);
        $('#cx-passkey').hidden = !canPasskey; $('#cx-pw').hidden = !info.passwordSet; $('#cx-or').hidden = !(canPasskey && info.passwordSet); $('#cx-totp').hidden = true;
        if (!canPasskey && info.passwordSet) $('#cx-password').focus();
    }
    async function after(r) {
        if (r.needCode) { ticket = r.ticket; $('#cx-passkey').hidden = true; $('#cx-pw').hidden = true; $('#cx-or').hidden = true; $('#cx-totp').hidden = false; $('#cx-code').focus(); return; }
        start();
    }
    const err = m => { $('#cx-signin-error').textContent = m; };
    $('#cx-passkey').onclick = async () => { err(''); try { const options = await call('/api/login/passkey/options', {}); const response = await WA.startAuthentication({ optionsJSON: options }); await after(await call('/api/login/passkey/verify', { response })); } catch (e) { err(e.name === 'NotAllowedError' ? 'The passkey prompt was cancelled.' : e.message); } };
    $('#cx-pw').onsubmit = async e => { e.preventDefault(); err(''); try { await after(await call('/api/login/password', { password: $('#cx-password').value })); } catch (ex) { err(ex.message); } };
    $('#cx-totp').onsubmit = async e => { e.preventDefault(); err(''); try { await call('/api/login/totp', { ticket, code: $('#cx-code').value.trim() }); start(); } catch (ex) { err(ex.message); $('#cx-totp').hidden = true; signIn(true); } };

    // ---------- allowing ----------
    async function start() {
        let s; try { s = await call('/api/app/connect'); } catch (e) { if (e.status === 401) return signIn(false); err(e.message); return show('#cx-signin'); }
        if (!s.fresh) return signIn(true);
        show('#cx-allow');
        $('#cx-site').textContent = `${location.host} · signed in with ${s.signedInWith}`;
        $('#cx-title').textContent = `Connect “${req.name || 'this device'}” to ${s.box}?`;
        $('#cx-device').textContent = ['PlatOpypus app', req.model].filter(Boolean).join(' · ');
        $('#cx-fp').textContent = s.fingerprint;
        // The phone's own key, as the app shows it: the first 8 bytes of dk. A link made with someone else's key shows a different one.
        const raw = atob(req.dk.replace(/-/g, '+').replace(/_/g, '/')); const hex = [...raw.slice(0, 8)].map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('').toUpperCase();
        $('#cx-dk').textContent = `${hex.slice(0, 8)}-${hex.slice(8)}`;
    }
    $('#cx-yes').onclick = async () => {
        $('#cx-error').textContent = ''; $('#cx-yes').disabled = true;
        try { const r = await call('/api/app/connect/allow', { ...req, approveRoot: $('#cx-root').checked }); if (!/^plato:\/\/connected\?/.test(r.redirect)) throw new Error('Unexpected answer from the box.'); leave(r.redirect); }
        catch (e) { $('#cx-yes').disabled = false; if (e.data?.stepUp) return signIn(true); $('#cx-error').textContent = e.message; }
    };
    $('#cx-no').onclick = cancel;
    start();
})();
