// Shop logos for Finance's lines. For a built-in list of well-known merchants (merchant key → the shop's own site),
// and for shops whose own website the person gave, or the shop lookup agent found by name (finance/index.js keeps
// those). Fetched once by the box from that site (its touch icon, or its favicon), only ever from a public address,
// and cached. No logo service is used, so no third party learns which shops someone uses; the request carries
// nothing about their spending. Anything else keeps its category icon. Turned off with the "logos" setting. Cached in
// the server's own state folder, which agents cannot write to.
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';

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
    // more shops
    'one stop': 'onestop.co.uk', spar: 'spar.co.uk', farmfoods: 'farmfoods.co.uk', 'home bargains': 'homebargains.co.uk', 'b&m': 'bmstores.co.uk', 'b & m': 'bmstores.co.uk', 'b and m': 'bmstores.co.uk', poundland: 'poundland.co.uk', poundstretcher: 'poundstretcher.co.uk', wilko: 'wilko.com', 'the range': 'therange.co.uk', superdrug: 'superdrug.com', 'holland & barrett': 'hollandandbarrett.com', 'holland and barrett': 'hollandandbarrett.com', 'h&m': 'hm.com', 'h & m': 'hm.com', 'river island': 'riverisland.com', 'jd sports': 'jdsports.co.uk', 'sports direct': 'sportsdirect.com', 'new look': 'newlook.com', matalan: 'matalan.co.uk', dunelm: 'dunelm.com', 'b&q': 'diy.com', 'b & q': 'diy.com', wickes: 'wickes.co.uk', screwfix: 'screwfix.com', toolstation: 'toolstation.com', halfords: 'halfords.com', waterstones: 'waterstones.com', whsmith: 'whsmith.co.uk', 'wh smith': 'whsmith.co.uk', cex: 'uk.webuy.com', smyths: 'smythstoys.com', 'the works': 'theworks.co.uk', hmv: 'hmv.com', menkind: 'menkind.co.uk', 'flying tiger': 'flyingtiger.com', lush: 'lush.com', 'the body shop': 'thebodyshop.com', specsavers: 'specsavers.co.uk', 'vision express': 'visionexpress.com', 'pets at home': 'petsathome.com', 'card factory': 'cardfactory.co.uk', decathlon: 'decathlon.co.uk', 'go outdoors': 'gooutdoors.co.uk', 'mountain warehouse': 'mountainwarehouse.com', footasylum: 'footasylum.com', schuh: 'schuh.co.uk', clarks: 'clarks.com', 'oliver bonas': 'oliverbonas.com', 'urban outfitters': 'urbanoutfitters.com', hollister: 'hollisterco.com', superdry: 'superdry.com', boohoo: 'boohoo.com', shein: 'shein.co.uk', temu: 'temu.com', aliexpress: 'aliexpress.com', vinted: 'vinted.co.uk', depop: 'depop.com', 'royal mail': 'royalmail.com', 'post office': 'postoffice.co.uk', evri: 'evri.com', dpd: 'dpd.co.uk',
    // more food and drink
    "domino's": 'dominos.co.uk', dominos: 'dominos.co.uk', 'pizza hut': 'pizzahut.co.uk', 'papa john': 'papajohns.co.uk', "papa john's": 'papajohns.co.uk', 'papa johns': 'papajohns.co.uk', 'burger king': 'burgerking.co.uk', subway: 'subway.com', 'taco bell': 'tacobell.co.uk', itsu: 'itsu.com', wasabi: 'wasabi.uk.com', tortilla: 'tortilla.co.uk', chipotle: 'chipotle.co.uk', popeyes: 'popeyesuk.com', wingstop: 'wingstop.co.uk', 'german doner kebab': 'gdk.com', zizzi: 'zizzi.co.uk', 'pizza express': 'pizzaexpress.com', 'franco manca': 'francomanca.co.uk', 'frankie & benny': 'frankieandbennys.com', 'frankie and benny': 'frankieandbennys.com', harvester: 'harvester.co.uk', 'toby carvery': 'tobycarvery.co.uk', 'hungry horse': 'hungryhorse.co.uk', beefeater: 'beefeater.co.uk', 'yo sushi': 'yosushi.com', gails: 'gailsbread.co.uk', "gail's": 'gailsbread.co.uk', 'tim hortons': 'timhortons.co.uk', 'krispy kreme': 'krispykreme.co.uk', 'black sheep coffee': 'blacksheepcoffee.co.uk', 'joe & the juice': 'joeandthejuice.com', 'uber eats': 'ubereats.com', 'too good to go': 'toogoodtogo.co.uk', gousto: 'gousto.co.uk', hellofresh: 'hellofresh.co.uk', brewdog: 'brewdog.com', 'greene king': 'greeneking.co.uk', 'slug and lettuce': 'slugandlettuce.co.uk', 'all bar one': 'allbarone.co.uk', 'be at one': 'beatone.co.uk', "nando's": 'nandos.co.uk',
    // going out
    tenpin: 'tenpin.co.uk', 'hollywood bowl': 'hollywoodbowl.co.uk', odeon: 'odeon.co.uk', cineworld: 'cineworld.co.uk', vue: 'myvue.com', everyman: 'everymancinema.com', ticketmaster: 'ticketmaster.co.uk', 'see tickets': 'seetickets.com', eventbrite: 'eventbrite.co.uk', fatsoma: 'fatsoma.com', skiddle: 'skiddle.com', 'dice fm': 'dice.fm', ticketswap: 'ticketswap.uk', puregym: 'puregym.com', 'pure gym': 'puregym.com', 'the gym': 'thegymgroup.com', 'david lloyd': 'davidlloyd.co.uk', 'nuffield health': 'nuffieldhealth.com', 'anytime fitness': 'anytimefitness.co.uk',
    // more travel
    lner: 'lner.co.uk', 'avanti west coast': 'avantiwestcoast.co.uk', crosscountry: 'crosscountrytrains.co.uk', 'east midlands railway': 'eastmidlandsrailway.co.uk', 'northern trains': 'northernrailway.co.uk', 'transpennine': 'tpexpress.co.uk', gwr: 'gwr.com', 'national rail': 'nationalrail.co.uk', 'national express': 'nationalexpress.com', megabus: 'megabus.com', 'first bus': 'firstbus.co.uk', arriva: 'arrivabus.co.uk', 'bee network': 'tfgm.com', metrolink: 'tfgm.com', freenow: 'free-now.com', 'free now': 'free-now.com', 'addison lee': 'addisonlee.com', zipcar: 'zipcar.co.uk', ringgo: 'myringgo.co.uk', paybyphone: 'paybyphone.co.uk', justpark: 'justpark.com', jet2: 'jet2.com', tui: 'tui.co.uk', 'wizz air': 'wizzair.com', lufthansa: 'lufthansa.com', klm: 'klm.co.uk', 'air france': 'airfrance.co.uk', emirates: 'emirates.com', 'virgin atlantic': 'virginatlantic.com', eurostar: 'eurostar.com', hostelworld: 'hostelworld.com', expedia: 'expedia.co.uk', 'hotels com': 'hotels.com', lastminute: 'lastminute.com', 'holiday inn': 'ihg.com', hilton: 'hilton.com', marriott: 'marriott.com',
    // more bills, subscriptions and services
    'prime video': 'primevideo.com', 'now tv': 'nowtv.com', 'paramount plus': 'paramountplus.com', crunchyroll: 'crunchyroll.com', duolingo: 'duolingo.com', headspace: 'headspace.com', tinder: 'tinder.com', hinge: 'hinge.co', bumble: 'bumble.com', deezer: 'deezer.com', tidal: 'tidal.com', patreon: 'patreon.com', twitch: 'twitch.tv', steam: 'steampowered.com', steamgames: 'steampowered.com', playstation: 'playstation.com', nintendo: 'nintendo.com', xbox: 'xbox.com', microsoft: 'microsoft.com', google: 'google.com', 'epic games': 'epicgames.com', openai: 'openai.com', chatgpt: 'openai.com', anthropic: 'anthropic.com', 'claude ai': 'claude.ai', aws: 'aws.amazon.com', 'amazon web services': 'aws.amazon.com', github: 'github.com', digitalocean: 'digitalocean.com', cloudflare: 'cloudflare.com', namecheap: 'namecheap.com', godaddy: 'godaddy.com', notion: 'notion.so', canva: 'canva.com', dropbox: 'dropbox.com', adobe: 'adobe.com', ee: 'ee.co.uk', o2: 'o2.co.uk', vodafone: 'vodafone.co.uk', 'three uk': 'three.co.uk', lebara: 'lebara.co.uk', smarty: 'smarty.co.uk', voxi: 'voxi.co.uk', plusnet: 'plus.net', talktalk: 'talktalk.co.uk', hyperoptic: 'hyperoptic.com', 'community fibre': 'communityfibre.co.uk', 'tv licence': 'tvlicensing.co.uk', 'tv licensing': 'tvlicensing.co.uk', 'thames water': 'thameswater.co.uk', 'yorkshire water': 'yorkshirewater.com', 'severn trent': 'stwater.co.uk', 'united utilities': 'unitedutilities.com', 'scottish power': 'scottishpower.co.uk', 'so energy': 'so.energy', 'utility warehouse': 'uw.co.uk', admiral: 'admiral.com', aviva: 'aviva.co.uk', 'direct line': 'directline.com', 'legal & general': 'legalandgeneral.com', vitality: 'vitality.co.uk', bupa: 'bupa.co.uk',
    // more money
    curve: 'curve.com', 'american exp': 'americanexpress.com', amex: 'americanexpress.com', barclaycard: 'barclaycard.co.uk', barclays: 'barclays.co.uk', hsbc: 'hsbc.co.uk', lloyds: 'lloydsbank.com', natwest: 'natwest.com', santander: 'santander.co.uk', halifax: 'halifax.co.uk', nationwide: 'nationwide.co.uk', 'first direct': 'firstdirect.com', moneybox: 'moneyboxapp.com', freetrade: 'freetrade.io', nutmeg: 'nutmeg.com', 'hargreaves lansdown': 'hl.co.uk', 'aj bell': 'ajbell.co.uk', zopa: 'zopa.com', laybuy: 'laybuy.com', zilch: 'zilch.com',
    // money
    klarna: 'klarna.com', clearpay: 'clearpay.co.uk', paypal: 'paypal.com', 'amex payment': 'americanexpress.com', 'american express': 'americanexpress.com', monzo: 'monzo.com', starling: 'starlingbank.com', revolut: 'revolut.com', 'trading 212': 'trading212.com', vanguard: 'vanguardinvestor.co.uk', coinbase: 'coinbase.com', kraken: 'kraken.com',
};
const ALLOWED = new Set(Object.values(DOMAINS));
export const listed = d => ALLOWED.has(String(d || '').toLowerCase());
// The longest listed key that the merchant key starts with ("tesco stores" → tesco.com). Banks also glue names
// together ("amazoncouk", "amznmktplace", "bolteuo", "firstbus"), so the first word is tried without those endings.
const KEYS = Object.keys(DOMAINS).sort((a, b) => b.length - a.length);
const GLUED = new Map(Object.keys(DOMAINS).filter(x => x.replace(/[^a-z0-9]/g, '').length >= 4).map(x => [x.replace(/[^a-z0-9]/g, ''), DOMAINS[x]]));
const ENDINGS = /(couk|com|uk|eu|euo|mktplace|mktp|digital|marketplace)$/;
export function domainFor(key) {
    const k0 = String(key || '').toLowerCase().trim(); if (!k0) return null;
    for (const k of new Set([k0, k0.replace(/['’]/g, '')])) { const hit = KEYS.find(x => k === x || k.startsWith(`${x} `)); if (hit) return DOMAINS[hit]; }
    const first = k0.replace(/['’]/g, '').split(' ')[0].replace(/[^a-z0-9]/g, '');
    return GLUED.get(first) || GLUED.get(first.replace(ENDINGS, '')) || null;
}

// A website someone (or the shop lookup agent) gave for a shop: a bare public host name, or null.
const NOT_SHOP_SITES = /(^|\.)(facebook\.com|instagram\.com|twitter\.com|x\.com|tiktok\.com|linkedin\.com|tripadvisor\.[a-z.]+|yelp\.[a-z.]+|yell\.com|google\.[a-z.]+|goo\.gl|maps\.app\.goo\.gl|linktr\.ee|wikipedia\.org|bit\.ly|tinyurl\.com|t\.co|company-information\.service\.gov\.uk|companieshouse\.gov\.uk)$/;
export function cleanSite(s) {
    let h = String(s || '').trim().toLowerCase(); if (!h) return null;
    h = h.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].replace(/^www\./, '').replace(/\.$/, '');
    if (h.includes('@') || h.includes(':')) return null;
    if (!/^(?=.{4,60}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(h)) return null;
    if (/\.(local|internal|lan|home|corp|localhost|test|example|invalid|onion|arpa|intranet|private)$/.test(h)) return null;
    if (NOT_SHOP_SITES.test(h)) return null;
    return h;
}

const MAX = 256 * 1024;
const TYPES = { png: 'image/png', ico: 'image/x-icon', svg: 'image/svg+xml', jpg: 'image/jpeg', webp: 'image/webp' };
const failed = new Map();   // domain → when it last failed (tried again after a day)
// Only public addresses: a site name someone typed (or an agent found) must never reach the box itself or the
// network it sits in. Checked for the first address and again at every redirect.
export function privateIp(ip) {
    if (net.isIPv4(ip)) { const [a, b] = ip.split('.').map(Number); return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224; }
    const v = ip.toLowerCase(); if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
    return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('64:ff9b') || v.startsWith('2001:db8');
}
async function publicHost(u) {
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) throw new Error('not a plain https address');
    const h = u.hostname.replace(/^\[|\]$/g, ''); if (net.isIP(h)) throw new Error('an address, not a name');
    const addrs = await dns.lookup(h, { all: true }); if (!addrs.length || addrs.some(a => privateIp(a.address))) throw new Error('not a public address');
}
async function get(url) {
    let u = new URL(url), r;
    for (let hop = 0; ; hop++) {
        await publicHost(u);
        r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PlatOpypus)', Accept: 'text/html,image/*;q=0.9,*/*;q=0.5' } });
        if (r.status < 300 || r.status >= 400) break;
        const loc = r.headers.get('location'); if (!loc || hop >= 4) throw new Error('too many redirects'); u = new URL(loc, u);
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const len = Number(r.headers.get('content-length') || 0); if (len > 2 * 1024 * 1024) throw new Error('too large');
    const buf = Buffer.from(await r.arrayBuffer()); return { buf, type: String(r.headers.get('content-type') || '').split(';')[0].trim(), url: u.href };
}
const extOf = (type, buf) => type.includes('png') || buf.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : type.includes('svg') ? 'svg' : type.includes('jpeg') ? 'jpg' : type.includes('webp') ? 'webp' : 'ico';
// The cached logo for a listed domain (or one the person or the lookup agent gave a shop: known = true): { file, type }
// or null. dir: where logos are kept.
export async function logo(domain, dir, known = false) {
    const d = String(domain || '').toLowerCase(); if (!ALLOWED.has(d) && !(known && cleanSite(d) === d)) return null;
    for (const e of Object.keys(TYPES)) { const f = path.join(dir, `${d}.${e}`); if (fs.existsSync(f)) return { file: f, type: TYPES[e] }; }
    if (Date.now() - (failed.get(d) || 0) < 864e5) return null;
    try {
        let icon = null;
        try {   // the site's own touch icon (larger and cleaner than a favicon)
            const page = await get(`https://www.${d.replace(/^www\./, '')}/`).catch(() => get(`https://${d}/`));
            const html = page.buf.subarray(0, 400_000).toString('utf8');
            const m = [...html.matchAll(/<link\b[^>]*>/gi)].map(x => x[0]).find(t => /rel=["'][^"']*apple-touch-icon/i.test(t)) || [...html.matchAll(/<link\b[^>]*>/gi)].map(x => x[0]).find(t => /rel=["'](?:shortcut )?icon["']/i.test(t) && /\.png|\.svg/i.test(t));
            const href = m?.match(/href=["']([^"']+)["']/i)?.[1];
            if (href) { const u = new URL(href.replace(/&amp;/g, '&'), page.url); if (u.protocol === 'https:') icon = await get(u.href).catch(() => null); }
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
