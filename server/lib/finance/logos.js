// Shop logos for Finance's lines. Only for a built-in list of well-known merchants (merchant key → the shop's own
// site), fetched once by the box from that site (its touch icon, or its favicon) and cached in the Finance folder.
// No logo service is used, so no third party learns which shops someone uses; the request carries nothing about
// their spending. Anything not on the list keeps its category icon. Turned off with the "logos" setting. Cached in
// the server's own state folder, which agents cannot write to.
import fs from 'node:fs';
import path from 'node:path';

export const DOMAINS = {
    // groceries
    tesco: 'tesco.com', sainsbury: 'sainsburys.co.uk', 'sainsbury s': 'sainsburys.co.uk', sainsburys: 'sainsburys.co.uk', asda: 'asda.com', aldi: 'aldi.co.uk', lidl: 'lidl.co.uk', morrisons: 'morrisons.com', waitrose: 'waitrose.com', 'co op': 'coop.co.uk', coop: 'coop.co.uk', iceland: 'iceland.co.uk', ocado: 'ocado.com', 'marks & spencer': 'marksandspencer.com', 'm&s': 'marksandspencer.com',
    // food and drink
    'pret a manger': 'pret.co.uk', pret: 'pret.co.uk', greggs: 'greggs.co.uk', 'caffe nero': 'caffenero.com', costa: 'costa.co.uk', starbucks: 'starbucks.co.uk', mcdonalds: 'mcdonalds.com', "mcdonald's": 'mcdonalds.com', nandos: 'nandos.co.uk', deliveroo: 'deliveroo.co.uk', 'just eat': 'just-eat.co.uk', wetherspoon: 'jdwetherspoon.com', wagamama: 'wagamama.com', kfc: 'kfc.co.uk', 'five guys': 'fiveguys.co.uk', subway: 'subway.com', dominos: 'dominos.co.uk',
    // shopping
    amazon: 'amazon.co.uk', amzn: 'amazon.co.uk', 'amazon mktplace': 'amazon.co.uk', ebay: 'ebay.co.uk', argos: 'argos.co.uk', asos: 'asos.com', primark: 'primark.com', 'john lewis': 'johnlewis.com', currys: 'currys.co.uk', ikea: 'ikea.com', boots: 'boots.com', 'tk maxx': 'tkmaxx.com', uniqlo: 'uniqlo.com', etsy: 'etsy.com', apple: 'apple.com', zara: 'zara.com',
    // transport and travel
    uber: 'uber.com', 'uber trip': 'uber.com', bolt: 'bolt.eu', trainline: 'thetrainline.com', tfl: 'tfl.gov.uk', stagecoach: 'stagecoachbus.com', ryanair: 'ryanair.com', easyjet: 'easyjet.com', 'british airways': 'britishairways.com', airbnb: 'airbnb.co.uk', 'booking com': 'booking.com', 'premier inn': 'premierinn.com', travelodge: 'travelodge.co.uk', shell: 'shell.co.uk', bp: 'bp.com', esso: 'esso.co.uk',
    // bills and subscriptions
    netflix: 'netflix.com', spotify: 'spotify.com', disney: 'disneyplus.com', youtube: 'youtube.com', 'amazon prime': 'amazon.co.uk', audible: 'audible.co.uk', octopus: 'octopus.energy', 'octopus energy': 'octopus.energy', 'british gas': 'britishgas.co.uk', edf: 'edfenergy.com', 'e on': 'eonenergy.com', ovo: 'ovoenergy.com', 'virgin media': 'virginmedia.com', bt: 'bt.com', sky: 'sky.com', giffgaff: 'giffgaff.com', vodafone: 'vodafone.co.uk', ee: 'ee.co.uk', three: 'three.co.uk', o2: 'o2.co.uk', puregym: 'puregym.com', 'the gym': 'thegymgroup.com', 'david lloyd': 'davidlloyd.co.uk',
    // money
    klarna: 'klarna.com', clearpay: 'clearpay.co.uk', paypal: 'paypal.com', 'amex payment': 'americanexpress.com', 'american express': 'americanexpress.com', monzo: 'monzo.com', starling: 'starlingbank.com', revolut: 'revolut.com', 'trading 212': 'trading212.com', vanguard: 'vanguardinvestor.co.uk', coinbase: 'coinbase.com', kraken: 'kraken.com',
};
const ALLOWED = new Set(Object.values(DOMAINS));
// The longest listed key that the merchant key starts with ("tesco stores" → tesco.com).
const KEYS = Object.keys(DOMAINS).sort((a, b) => b.length - a.length);
export function domainFor(key) {
    const k = String(key || '').toLowerCase().trim(); if (!k) return null;
    const hit = KEYS.find(x => k === x || k.startsWith(`${x} `)); return hit ? DOMAINS[hit] : null;
}

const MAX = 256 * 1024;
const TYPES = { png: 'image/png', ico: 'image/x-icon', svg: 'image/svg+xml', jpg: 'image/jpeg', webp: 'image/webp' };
const failed = new Map();   // domain → when it last failed (tried again after a day)
async function get(url) {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PlatOpypus)', Accept: 'text/html,image/*;q=0.9,*/*;q=0.5' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const len = Number(r.headers.get('content-length') || 0); if (len > 2 * 1024 * 1024) throw new Error('too large');
    const buf = Buffer.from(await r.arrayBuffer()); return { buf, type: String(r.headers.get('content-type') || '').split(';')[0].trim(), url: r.url };
}
const extOf = (type, buf) => type.includes('png') || buf.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : type.includes('svg') ? 'svg' : type.includes('jpeg') ? 'jpg' : type.includes('webp') ? 'webp' : 'ico';
// The cached logo for a listed domain: { file, type } or null. dir: where logos are kept.
export async function logo(domain, dir) {
    const d = String(domain || '').toLowerCase(); if (!ALLOWED.has(d)) return null;
    for (const e of Object.keys(TYPES)) { const f = path.join(dir, `${d}.${e}`); if (fs.existsSync(f)) return { file: f, type: TYPES[e] }; }
    if (Date.now() - (failed.get(d) || 0) < 864e5) return null;
    try {
        let icon = null;
        try {   // the site's own touch icon (larger and cleaner than a favicon)
            const page = await get(`https://www.${d.replace(/^www\./, '')}/`).catch(() => get(`https://${d}/`));
            const html = page.buf.subarray(0, 400_000).toString('utf8');
            const m = [...html.matchAll(/<link\b[^>]*>/gi)].map(x => x[0]).find(t => /rel=["'][^"']*apple-touch-icon/i.test(t)) || [...html.matchAll(/<link\b[^>]*>/gi)].map(x => x[0]).find(t => /rel=["'](?:shortcut )?icon["']/i.test(t) && /\.png|\.svg/i.test(t));
            const href = m?.match(/href=["']([^"']+)["']/i)?.[1];
            if (href) { const u = new URL(href.replace(/&amp;/g, '&'), page.url); if (u.protocol === 'https:') icon = await get(u.href); }
        } catch { /* fall back to the favicon */ }
        if (!icon || !icon.buf.length || icon.buf.length > MAX || /html|json|text/.test(icon.type)) icon = await get(`https://${d}/favicon.ico`);
        if (!icon.buf.length || icon.buf.length > MAX || /html|json|text/.test(icon.type)) throw new Error('not an image');
        const ext = extOf(icon.type, icon.buf);
        if (ext === 'svg' && /<script|on\w+=/i.test(icon.buf.toString('utf8'))) throw new Error('unsafe svg');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const f = path.join(dir, `${d}.${ext}`); fs.writeFileSync(f, icon.buf, { mode: 0o600 });
        return { file: f, type: TYPES[ext] };
    } catch { failed.set(d, Date.now()); return null; }
}
