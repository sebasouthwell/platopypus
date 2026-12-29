// Categories, merchant names and the cheap categoriser. Order of precedence for each line:
//   1. the person's rules (and agent rules they accepted)  2. the merchant table (learned: "this merchant is X")
//   3. built-in keywords  4. nothing → "to check" (an agent or the person decides, and the answer becomes a merchant rule)
export const CATEGORIES = [
    { id: 'groceries', title: 'Groceries', icon: 'package' },
    { id: 'eating-out', title: 'Eating out', icon: 'zap' },
    { id: 'nights-out', title: 'Nights out', icon: 'zap' },
    { id: 'transport', title: 'Transport', icon: 'globe' },
    { id: 'travel', title: 'Travel', icon: 'globe' },
    { id: 'bills', title: 'Bills', icon: 'clock' },
    { id: 'housing', title: 'Rent and housing', icon: 'home' },
    { id: 'subscriptions', title: 'Subscriptions', icon: 'refresh' },
    { id: 'shopping', title: 'Shopping', icon: 'package' },
    { id: 'entertainment', title: 'Entertainment', icon: 'play' },
    { id: 'health', title: 'Health and fitness', icon: 'activity' },
    { id: 'personal', title: 'Personal care', icon: 'user' },
    { id: 'gifts', title: 'Gifts and charity', icon: 'package' },
    { id: 'education', title: 'Education', icon: 'file-text' },
    { id: 'cash', title: 'Cash', icon: 'anchor' },
    { id: 'fees', title: 'Fees and interest', icon: 'info' },
    { id: 'pay-later', title: 'Pay later', icon: 'clock' },
    { id: 'saving', title: 'Saving', icon: 'anchor' },
    { id: 'investing', title: 'Investing', icon: 'activity' },
    { id: 'income', title: 'Income', icon: 'briefcase' },
    { id: 'money-in', title: 'Money in', icon: 'user' },
    { id: 'transfer', title: 'Transfers', icon: 'refresh' },
    { id: 'other', title: 'Other', icon: 'more_h' },
];
export const CAT_IDS = new Set(CATEGORIES.map(c => c.id));
// A person's own categories (2.44.1), kept in Finance's settings and listed after the built-in ones (before the
// money-movement ones: income, transfers, saving…). The same array everywhere, so every list picks them up.
const BUILT = CATEGORIES.slice();
export const CUSTOM_ICONS = ['pin', 'package', 'zap', 'globe', 'briefcase', 'user', 'image', 'rocket', 'anchor', 'activity', 'clock', 'home'];
export function setCustom(list = []) {
    const own = (Array.isArray(list) ? list : []).filter(c => /^c-[a-z0-9-]{1,40}$/.test(c?.id || '') && c.title).map(c => ({ id: c.id, title: String(c.title).slice(0, 40), icon: CUSTOM_ICONS.includes(c.icon) ? c.icon : 'pin', custom: true }));
    const cut = BUILT.findIndex(c => ['income', 'money-in', 'transfer', 'saving', 'investing'].includes(c.id));
    const at = cut < 0 ? BUILT.length : cut;
    CATEGORIES.length = 0; CATEGORIES.push(...BUILT.slice(0, at), ...own, ...BUILT.slice(at));
    CAT_IDS.clear(); for (const c of CATEGORIES) CAT_IDS.add(c.id);
}
// Categories that are not spending (they never count towards spent, limits or the forecast).
export const NOT_SPEND = new Set(['income', 'money-in', 'transfer', 'saving', 'investing']);

// Card-network noise in front of or behind the merchant name.
const PREFIX = /^(crv\*|curve\*|sq \*|sq\*|sumup \*|sumup\*|zettle_\*|ztl\*|iz \*|izettle\*|paypal \*|pp\*|sp \*|tst\* |gpay \*|apple pay |card payment to |card purchase |pos |visa |contactless |cnp |debit card |purchase |direct debit payment to |direct debit payment |bill payment via faster payment to |bill payment via faster payment |bill payment via |third party payment made to |third party payment made |third party payment to |third party payment |bank giro credit ref |bank giro credit |standing order via faster payment to |faster payments receipt |credit from |transfer to |transfer from |payment to |bill payment to |direct debit to |dd |so |standing order to |faster payment to |fps |to |from )+/i;
// Bank-statement version of the merchant key (2): UK banks' fixed phrases ("DIRECT DEBIT PAYMENT TO …", "THIRD PARTY
// PAYMENT MADE TO …") are stripped so lines group by who was paid; an incoming faster payment is keyed by its sender.
export const MERCHANT_KEY_VERSION = 2;
export function merchantKey(raw) {
    let s = String(raw || '').toLowerCase().trim();
    const fromWho = s.match(/^faster payments? receipt\b.*?\bfrom\s+(.+)$/); if (fromWho) s = fromWho[1];
    s = s.replace(PREFIX, '');
    s = s.replace(/^ref[ .:]\S*\s+/, '').split(',')[0];   // a leading reference; the amount and rate after a comma
    s = s.replace(/\b(on|at)\s+\d{1,2}[ /-]\w{3,9}([ /-]\d{2,4})?\b.*$/, '')     // "on 12 Jan" and the rest
        .replace(/\b\d{2}[/.-]\d{2}([/.-]\d{2,4})?\b.*$/, '')                     // trailing dates
        .replace(/\b(gb|gbr|uk|london|manchester|leeds|sheffield|birmingham|glasgow|edinburgh|bristol|liverpool)\b.*$/, '')
        .replace(/\*[\w-]+/g, '').replace(/[#]\s?\d+/g, '').replace(/\b(ref|reference)\b.*$/, '')
        .replace(/\d{3,}/g, ' ').replace(/[^a-z&' ]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s.split(' ').slice(0, 4).join(' ') || String(raw || '').toLowerCase().slice(0, 30).trim();
}
// The readable name (the key itself is unchanged): banks repeat names ("corner cafe corner cafe"), leave the
// "on" of "ON 23 DEC", add the card reader ("sumup", "zettle", "sq") or glue a web address ("wwwexampleco").
export function merchantName(key) {
    let k = String(key || '').trim().replace(/\s(com|co uk|net|org)$/, '');
    for (let i = 0; i < 2; i++) k = k.replace(/\s(on|sumup|zettle|izettle|sq|square|nayax)$/, '');
    if (/^www[a-z]{4,}/.test(k)) k = k.slice(3).replace(/^([a-z]{4,}?)(couk|com|co)(?=\s|$)/, '$1');
    const w = k.split(' '); if (w.length >= 2 && w.length % 2 === 0 && w.slice(0, w.length / 2).join(' ') === w.slice(w.length / 2).join(' ')) k = w.slice(0, w.length / 2).join(' ');
    return (k || String(key || '')).replace(/\b\w/g, c => c.toUpperCase());
}
// Curve and similar: the real card is underneath.
export const viaWrapper = raw => /^(crv\*|curve\*)/i.test(String(raw || '').trim());

const KW = [
    // Paying off a credit card from another account moves money between their own accounts: not spending (the card's
    // own lines are the spending).
    ['transfer', /^myself\b|\b(amex payment|american express payment|barclaycard payment|capital one payment|mbna payment|vanquis payment|aqua card payment|credit card payment|card repayment|payment received|payment thank you|thank you for your payment|directdebit payment - thank you)\b/],
    ['groceries', /\b(tesco|sainsbury'?s?|asda|aldi|lidl|morrisons|waitrose|co-?op|coop|iceland|m&s food|marks ?& ?spencer food|ocado|farmfoods|spar|londis|budgens|nisa|heron foods|costcutter|one stop|premier stores|whole foods|grocer|supermarket|food ?store)\b/],
    ['nights-out', /\b(bar|pub|inn|tavern|arms|brewdog|wetherspoon|spoons|nightclub|club|cocktail|brewery|taproom|tap room|lounge|wine bar)\b/],
    ['eating-out', /\b(restaurant|caf[eé]|caff[eè]?|caffe nero|coffee|pastelaria|padaria|tasca|taberna|trattoria|osteria|pizzeria|boulangerie|brasserie|patisserie|konditorei|cervecer[ií]a|costa|starbucks|pret|greggs|mcdonald|kfc|nando|burger|pizza|domino|papa john|subway|leon|wagamama|itsu|deliveroo|just eat|uber ?eats|five guys|chipotle|bakery|kitchen|grill|diner|noodle|sushi|kebab|chippy|fish & chips|tortilla|wasabi|pasty|bistro|eatery|takeaway)\b/],
    ['transport', /\b(tfl|transport for london|trainline|national rail|lner|avanti|northern rail|crosscountry|gwr|southern rail|thameslink|uber(?! ?eats)|bolt|freenow|addison lee|taxi|cab|stagecoach|first bus|arriva|national express|megabus|shell|bp|esso|texaco|petrol|fuel|parking|ringgo|paybyphone|ncp|dvla|toll|metro|tram)\b/],
    ['travel', /\b(ryanair|easyjet|jet2|british airways|wizz|tui|airbnb|booking\.?com|expedia|hotels?\.?com|premier inn|travelodge|hilton|marriott|hostel|airport|eurostar|hotel)\b/],
    ['housing', /\b(rent|letting|lettings|landlord|estate agent|mortgage|openrent|property)\b/],
    ['bills', /\b(council tax|council|water|thames water|severn trent|yorkshire water|united utilities|octopus|british gas|edf|e\.?on|ovo|scottish power|so energy|bulb|energy|electric|gas|virgin media|bt group|\bbt\b|sky digital|sky uk|plusnet|talktalk|hyperoptic|community fibre|ee limited|\bee\b|vodafone|o2|three|giffgaff|tesco mobile|lebara|tv licen[cs]e|insurance|aviva|admiral|direct line)\b/],
    ['subscriptions', /\b(netflix|spotify|disney|apple\.com\/bill|itunes|amazon prime|prime video|youtube|google (storage|one|play)|icloud|now tv|dazn|audible|patreon|chatgpt|openai|anthropic|claude\.ai|github|microsoft 365|adobe|notion|dropbox|duolingo|xbox game pass|playstation plus)\b/],
    ['shopping', /\b(amazon|amzn|ebay|argos|asos|boohoo|zara|h&m|primark|next retail|john lewis|currys|ikea|b&q|wilko|the range|tk ?maxx|sports direct|jd sports|uniqlo|etsy|shein|temu|vinted|apple store|game retail|waterstones|whsmith|boots(?! pharm))\b/],
    ['entertainment', /\b(cinema|odeon|cineworld|vue|everyman|steam|playstation|nintendo|xbox|ticketmaster|eventbrite|see tickets|dice\.fm|skiddle|bowling|hollywood bowl|tenpin|escape room|theatre|museum|gallery|concert|festival|golf)\b/],
    ['health', /\b(gym|puregym|the gym group|david lloyd|nuffield|pharmacy|chemist|boots pharm|superdrug pharm|dentist|optician|specsavers|nhs|physio|vitamin|holland & barrett)\b/],
    ['personal', /\b(barber|hairdresser|salon|beauty|nails|spa)\b/],
    ['gifts', /\b(charity|donation|justgiving|gofundme|moonpig|funky pigeon|card factory|interflora|oxfam|red cross)\b/],
    ['education', /\b(university|college|school|course|udemy|coursera|tuition|student loan)\b/],
    ['cash', /\b(atm|cash withdrawal|cashpoint|link atm|cash machine)\b/],
    ['fees', /\b(interest charge|fee|overdraft|late payment|charge for|non-sterling|foreign transaction|annual fee)\b/],
    ['pay-later', /\b(klarna|clearpay|laybuy|paypal pay in|pay in 3|zilch|afterpay)\b/],
    ['saving', /\b(plum|moneybox|chip\b|savings?|isa transfer|round ?up|vault|pot\b|space\b)\b/],
    ['investing', /\b(trading ?212|vanguard|hargreaves|aj bell|freetrade|nutmeg|wealthify|interactive investor|coinbase|kraken|binance|crypto)\b/],
];
// Built-in guess from the description (and, for a few, the time of day). Returns { category, confidence } or null.
export function builtIn(raw, { time = null, amount = 0 } = {}) {
    const s = String(raw || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    for (const [cat, re] of KW) if (re.test(s)) {
        // A pub or bar before 17:00 is more likely lunch.
        if (cat === 'nights-out' && time && Number(time.slice(0, 2)) < 17 && Number(time.slice(0, 2)) >= 6) return { category: 'eating-out', confidence: 0.6 };
        if (cat === 'transport' && amount > 0) continue;
        return { category: cat, confidence: cat === 'saving' ? 0.6 : 0.75 };
    }
    return null;
}
// A person's or agent's rule: { match (text, or /regex/), field: 'raw'|'merchant', category, tags[], kind }.
export function ruleMatches(rule, t) {
    const hay = String(rule.field === 'merchant' ? t.merchant || '' : t.raw || '').toLowerCase();
    const m = String(rule.match || '');
    if (m.length > 2 && m.startsWith('/') && m.lastIndexOf('/') > 0) { try { return new RegExp(m.slice(1, m.lastIndexOf('/')), m.slice(m.lastIndexOf('/') + 1).replace(/[^imu]/g, '') || 'i').test(hay); } catch { return false; } }
    return hay.includes(m.toLowerCase());
}
// The whole decision for one line. rules sorted by priority (highest first); merchants: Map key → { category, tags }.
export function classify(t, rules, merchants) {
    for (const r of rules) if (ruleMatches(r, t)) return { category: r.category || null, tags: r.tags || [], kind: r.kind || null, by: r.origin === 'agent' ? 'agent-rule' : 'rule', confidence: 1 };
    const m = merchants.get(t.merchant);
    if (m?.category) return { category: m.category, tags: m.tags || [], kind: null, by: 'merchant', confidence: 0.95 };
    const b = builtIn(t.raw, t);
    if (b) return { ...b, tags: [], kind: null, by: 'built-in' };
    return { category: null, tags: [], kind: null, by: null, confidence: 0 };
}
