// Where to manage, change or cancel a bill: a built-in list for well-known services (checked by hand; only pages that
// are stable), links the person adds, links the lookup agent finds on the web, and links the email job takes from the
// service's own emails. A link found on the web or in an email is only kept on the service's own website (when its
// site is known) and is always shown with its full address: a lookalike page must never pass as the real one.
import * as S from './store.js';
import crypto from 'node:crypto';
import { domainFor } from './logos.js';

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// merchant key prefix → known pages. kind: manage | cancel | help. Only pages that have been stable for years.
export const KNOWN = {
    netflix: [['manage', 'Your account', 'https://www.netflix.com/account'], ['cancel', 'Cancel membership', 'https://www.netflix.com/cancelplan']],
    spotify: [['manage', 'Your plan', 'https://www.spotify.com/account/overview/']],
    disney: [['manage', 'Your account', 'https://www.disneyplus.com/account']],
    'amazon prime': [['manage', 'Prime membership', 'https://www.amazon.co.uk/gp/primecentral']],
    'prime video': [['manage', 'Prime membership', 'https://www.amazon.co.uk/gp/primecentral']],
    'apple com bill': [['manage', 'App Store subscriptions', 'https://apps.apple.com/account/subscriptions']],
    'apple com': [['manage', 'App Store subscriptions', 'https://apps.apple.com/account/subscriptions']],
    itunes: [['manage', 'App Store subscriptions', 'https://apps.apple.com/account/subscriptions']],
    'google play': [['manage', 'Google Play subscriptions', 'https://play.google.com/store/account/subscriptions']],
    'google youtube': [['manage', 'YouTube memberships', 'https://www.youtube.com/paid_memberships']],
    youtube: [['manage', 'YouTube memberships', 'https://www.youtube.com/paid_memberships']],
    'google one': [['manage', 'Google One', 'https://one.google.com/settings']],
    'google storage': [['manage', 'Google One', 'https://one.google.com/settings']],
    audible: [['manage', 'Your account', 'https://www.audible.co.uk/account/overview']],
    paypal: [['manage', 'Automatic payments', 'https://www.paypal.com/myaccount/autopay/']],
    klarna: [['manage', 'Your Klarna', 'https://app.klarna.com/']],
    'virgin media': [['manage', 'My Virgin Media', 'https://www.virginmedia.com/my-virgin-media']],
    sky: [['manage', 'My Sky', 'https://www.sky.com/myaccount']],
    bt: [['manage', 'My BT', 'https://www.bt.com/myBT']],
    octopus: [['manage', 'Your Octopus account', 'https://octopus.energy/dashboard/']],
    'octopus energy': [['manage', 'Your Octopus account', 'https://octopus.energy/dashboard/']],
    microsoft: [['manage', 'Microsoft services and subscriptions', 'https://account.microsoft.com/services']],
    adobe: [['manage', 'Adobe plans', 'https://account.adobe.com/plans']],
    dropbox: [['manage', 'Dropbox plan', 'https://www.dropbox.com/account/plan']],
    github: [['manage', 'GitHub billing', 'https://github.com/settings/billing']],
    'claude ai': [['manage', 'Claude billing', 'https://claude.ai/settings/billing']],
    anthropic: [['manage', 'Claude billing', 'https://claude.ai/settings/billing']],
    patreon: [['manage', 'Patreon memberships', 'https://www.patreon.com/settings/memberships']],
};
const KEYS = Object.keys(KNOWN).sort((a, b) => b.length - a.length);
export const knownFor = merchant => { const k = String(merchant || '').toLowerCase(); const hit = KEYS.find(x => k === x || k.startsWith(`${x} `)); return hit ? KNOWN[hit] : null; };
const SITE = { 'apple com bill': 'apple.com', 'apple com': 'apple.com', itunes: 'apple.com', 'google play': 'google.com', youtube: 'youtube.com', 'google youtube': 'youtube.com', 'google one': 'google.com', 'claude ai': 'claude.ai', anthropic: 'claude.ai', github: 'github.com', microsoft: 'microsoft.com', adobe: 'adobe.com', dropbox: 'dropbox.com', patreon: 'patreon.com' };
// The service's own site: from the logo list, or this file's own list.
export function siteFor(merchant) {
    const d = domainFor(merchant); if (d) return d.replace(/^www\./, '');
    const k = String(merchant || '').toLowerCase(); const hit = Object.keys(SITE).sort((a, b) => b.length - a.length).find(x => k === x || k.startsWith(`${x} `));
    return hit ? SITE[hit] : null;
}
const SHORT = /(^|\.)(bit\.ly|t\.co|tinyurl\.com|ow\.ly|lnkd\.in|goo\.gl|rebrand\.ly|is\.gd|buff\.ly|cutt\.ly|shorturl\.at)$/i;
// A link we will keep: https, a real host name (no IP, no user:password), not a link shortener, sensible length.
export function checkUrl(raw) {
    let u; try { u = new URL(String(raw || '').trim()); } catch { throw httpError(400, 'That is not a web address.'); }
    if (u.protocol !== 'https:') throw httpError(400, 'Only https links.');
    if (u.username || u.password) throw httpError(400, 'A link with a user name in it is refused.');
    if (/^[\d.]+$/.test(u.hostname) || u.hostname.includes(':') || !u.hostname.includes('.')) throw httpError(400, 'A link to a bare address is refused.');
    if (SHORT.test(u.hostname)) throw httpError(400, 'Link shorteners are refused: use the full address.');
    if (u.href.length > 500) throw httpError(400, 'That address is too long.');
    return u;
}
const onSite = (host, site) => host === site || host.endsWith(`.${site}`);

const bill = id => { const b = S.get('SELECT * FROM bills WHERE id = ?', String(id || '')); if (!b) throw httpError(404, 'No such bill.'); return b; };
// Everything for one bill: known links first, then the person's, then email and web ones.
export function linksFor(bid) {
    const b = bill(bid); const site = siteFor(b.merchant);
    const known = (knownFor(b.merchant) || []).map(([kind, title, url], i) => ({ id: `k${i}`, kind, title, url, host: new URL(url).hostname, source: 'known', onSite: true }));
    const saved = S.all('SELECT * FROM bill_links WHERE merchant = ? ORDER BY CASE source WHEN \'you\' THEN 0 WHEN \'email\' THEN 1 ELSE 2 END, created DESC', b.merchant)
        .map(l => ({ id: l.id, kind: l.kind, title: l.title, url: l.url, host: new URL(l.url).hostname, source: l.source, onSite: !!(site && onSite(new URL(l.url).hostname, site)), at: l.created }));
    if (!known.length && !saved.length && site) known.push({ id: 'site', kind: 'site', title: 'Their website', url: `https://${site}/`, host: site, source: 'known', onSite: true });
    const directDebit = !!S.get(`SELECT 1 FROM tx WHERE merchant = ? AND amount < 0 AND (LOWER(raw) LIKE '%direct debit%' OR LOWER(raw) LIKE 'dd %') LIMIT 1`, b.merchant);
    return { links: [...known, ...saved], site, directDebit };
}
// Save a link. source: you (any https link), email or web (on the service's own site when it is known).
export function addLink(bid, b = {}, source = 'you') {
    const x = bill(bid); const u = checkUrl(b.url); const site = siteFor(x.merchant);
    if (source !== 'you' && site && !onSite(u.hostname, site)) throw httpError(403, `Only links on ${site} are kept for ${x.name}.`);
    const kind = ['manage', 'cancel', 'help', 'site'].includes(b.kind) ? b.kind : 'manage';
    const title = clip(b.title, 60) || ({ manage: 'Manage', cancel: 'Cancel', help: 'Help', site: 'Their website' }[kind]);
    if (S.get('SELECT 1 FROM bill_links WHERE merchant = ? AND url = ?', x.merchant, u.href)) return linksFor(bid);
    if (S.get('SELECT COUNT(*) n FROM bill_links WHERE merchant = ?', x.merchant).n >= 8) throw httpError(400, 'Up to 8 links for a bill.');
    S.run('INSERT INTO bill_links (id, merchant, kind, title, url, source, created) VALUES (?, ?, ?, ?, ?, ?, ?)', `l${crypto.randomBytes(4).toString('hex')}`, x.merchant, kind, title, u.href, ['you', 'email', 'web'].includes(source) ? source : 'web', Date.now());
    return linksFor(bid);
}
export function removeLink(bid, lid) { const x = bill(bid); S.run('DELETE FROM bill_links WHERE id = ? AND merchant = ?', String(lid || ''), x.merchant); return linksFor(bid); }
// For the lookup agent: bills with no known or saved link (name and their site only; no amounts or dates).
export function billsWithoutLinks() {
    return S.all('SELECT id, name, merchant FROM bills WHERE hidden = 0').filter(b => !knownFor(b.merchant) && !S.get('SELECT 1 FROM bill_links WHERE merchant = ?', b.merchant))
        .map(b => ({ bill: b.id, name: b.name, site: siteFor(b.merchant) }));
}
// For lists: does this bill have somewhere to manage it?
export const hasLink = merchant => !!knownFor(merchant) || !!S.get('SELECT 1 FROM bill_links WHERE merchant = ? LIMIT 1', merchant);
