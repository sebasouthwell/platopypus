// Box features and apps (other than Finance, which registers itself) that read Vault keys, for the Vault's
// "Used by" lines, the "waiting for a key" list and each app's key list. See kit/keys.js.
import * as Keys from './keys.js';

const JOB_KEYS = { adzuna: ['ADZUNA_APP_ID', 'ADZUNA_APP_KEY'], reed: ['REED_API_KEY'], jooble: ['JOOBLE_API_KEY'] };
const jobsEnabled = async () => { try { const J = await import('../jobs.js'); return J.ready() ? (J.settings().sources || []) : []; } catch { return []; } };

Keys.register('jobs', {
    title: 'Job Hunt', icon: 'briefcase', page: { push: 'jobs', tab: 'setup' },
    available: async () => { try { const ad = await import('../addons.js'); return await ad.isAdded('jobs'); } catch { return false; } },
    keys: Object.entries(JOB_KEYS).map(([id, envs]) => ({
        id, provider: id, title: { adzuna: 'Adzuna', reed: 'Reed', jooble: 'Jooble' }[id] + ' key', purpose: 'to search that job site', optional: true, shareable: true,
        // Its own entries (app only or shared), or a general entry exporting the names Job Hunt reads.
        match: it => (it.apps || []).includes('jobs') ? (it.provider === id || it.fields.some(f => envs.includes(f.env))) : it.scope === 'general' && it.fields.some(f => !f.missing && envs.includes(f.env)),
    })),
    line: async id => { const on = await jobsEnabled(); return on.includes(id) ? 'Searched on each run' : 'Saved; the site is switched off in Job Hunt'; },
    // Waiting only once the site is switched on in Job Hunt (the free sites need no key).
    waitingFilter: async id => (await jobsEnabled()).includes(id),
});

Keys.register('alerts', {
    title: 'Alerts', icon: 'bell', page: { push: 'alerts' },
    keys: [{ id: 'bot', title: 'Telegram bot', purpose: 'to send alerts', match: it => it.scope === 'general' && (it.style === 'botChat' || it.provider === 'telegram-bot') }],
    line: async () => 'Sends alerts as messages',
    check: async () => { const A = await import('../alerts.js'); await A.test(); return { ok: true, text: 'Sent a test message.' }; },
});
Keys.register('backups', {
    title: 'Backups', icon: 'cloud-up', page: { push: 'backups' },
    keys: [{ id: 'storage', title: 'Backup storage', purpose: 'to store backups off the box', match: it => it.provider === 'backup-storage' && it.scope === 'general' }],
    line: async () => 'Off-box copies go here',
});
Keys.register('share', {
    title: 'Share on your domain', icon: 'globe', page: { go: 'services' },
    keys: [{ id: 'cloudflare', title: 'Cloudflare token', purpose: 'to put services on your own domain', envs: ['CLOUDFLARE_TOKEN', 'CLOUDFLARE_API_TOKEN'] }],
    line: async () => 'Creates the tunnels and DNS names',
});
Keys.register('push', {
    title: 'Phone notifications', icon: 'zap',
    keys: [{ id: 'apns', title: 'Apple push key', purpose: 'to send notifications to the iPhone app', envs: ['APNS_KEY_P8'] }],
    line: async () => 'Sends notifications to the app',
});
