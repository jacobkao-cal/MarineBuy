// Marine Buy AI chat: the on-device answer engine (pure functions, no DOM, testable in Node).
// Reads the user's words and their saved sailing profile (onboarding: sailing type, cut, priorities, body measurements),
// keeps a small "sailor profile" across turns, and answers from recorded data only: specs, dated prices and official
// size charts (data/size-charts.json). It never invents specs, prices, sizes or reviews: missing data stays unknown.
// When the local server has a Gemini key, chat.js sends the question to POST /api/research-chat instead.
import { checkedOffer, money, provided, weight } from './research.js';

export const SAILING = {
  Offshore: { label: 'offshore', strong: /\b(offshore|ocean|bluewater|blue water|passages?|crossings?|overnight|night watch|transat|transpac|southern ocean|heavy weather|deliver(y|ies))\b/i },
  Coastal: { label: 'coastal', strong: /\b(coastal|cruis(e|er|ing)|weekend(s|er)?|island hopping|along the coast|channel islands|catalina|family sail(s|ing)?)\b/i },
  Inshore: { label: 'inshore / day', strong: /\b(inshore|day ?sail(ing|s|or)?|daysail|club racing|buoy racing|beer can|wednesday night|regatta|round the cans|dinghy|dinghies|laser|ilca|optimist|420|29er|small boat|lake|harbou?r)\b/i },
};
const WEAK_INSHORE = /\b(bay|afternoon|after work|j\/?\d+|keelboat)\b/i; // a bay alone is not a sailing type ("coastal cruising in the Bay")
const BAY_AREA = /\b(bay area|san francisco|sf bay|the bay|golden gate|sausalito|berkeley|alameda|richmond|oakland|puget sound|chesapeake)\b/i;
const COLORS = ['flame red', 'deep teal', 'anthracite', 'platinum', 'black', 'navy', 'stone', 'red', 'teal', 'grey', 'gray', 'blue', 'white', 'yellow', 'orange', 'green'];
const COLOR_ALIAS = { grey: 'anthracite', gray: 'anthracite', blue: 'navy', orange: 'flame red', yellow: 'flame red', green: 'deep teal', white: 'platinum' };
const TIER_RANK = { Inshore: 1, Coastal: 2, Offshore: 3 };
const ACTIVITY_TIER = { offshore: 'Offshore', coastal: 'Coastal', cruising: 'Coastal', racing: 'Inshore', dinghy: 'Inshore' };

export function newProfile() {
  return { sailing: null, budget: null, noBudget: false, colors: [], cut: null, wants: [], dinghy: false, bayArea: false,
    body: { chestCm: null, waistCm: null, hipsCm: null, heightCm: null, weightKg: null }, bodyAreas: [], unit: 'in', fromProfile: false, turns: 0 };
}
/** Start the chat profile from the saved onboarding answers (Accounts.current().onboarding.data). Nothing is guessed. */
export function profileFromAccount(data) {
  const p = newProfile();
  if (!data || typeof data !== 'object') return p;
  const acts = Array.isArray(data.activities) ? data.activities : [];
  const tiers = acts.map((a) => ACTIVITY_TIER[a]).filter(Boolean);
  if (tiers.length) p.sailing = tiers.sort((a, b) => TIER_RANK[b] - TIER_RANK[a])[0]; // the toughest conditions they sail in
  if (acts.includes('dinghy') && !tiers.some((t) => t !== 'Inshore')) p.dinghy = true;
  if (['mens', 'womens'].includes(data.fit?.category)) p.cut = data.fit.category;
  const wants = { weather: 'weather', breathability: 'breathability', weight: 'weight', layers: 'fit', price: null, movement: null };
  for (const x of data.priorities || []) if (wants[x] && !p.wants.includes(wants[x])) p.wants.push(wants[x]);
  for (const c of data.challenges || []) if (['hips', 'chest', 'shoulders', 'length', 'layers'].includes(c)) p.bodyAreas.push(c);
  const m = data.measurements || {};
  for (const k of Object.keys(p.body)) if (Number.isFinite(m[k])) p.body[k] = m[k];
  p.unit = m.lengthUnit === 'cm' ? 'cm' : 'in';
  p.layers = data.preferredFit === 'layered' || (data.challenges || []).includes('layers');
  p.fromProfile = !!(tiers.length || p.cut || Object.values(p.body).some((v) => v != null));
  return p;
}

const colorOf = (p) => COLORS.find((c) => p.name.toLowerCase().includes(c)) || null;
export const cutOf = (p) => (/^womens\b/i.test(p.name) ? 'womens' : /^youth\b/i.test(p.name) ? 'youth' : /^mens\b/i.test(p.name) ? 'mens' : 'unisex');
const wpNumber = (p) => { const m = String(p.spec?.wp || '').match(/(\d[\d,]*)\s*(k|,000|mm)?/i); if (!m) return null; let n = Number(m[1].replace(/,/g, '')); if (/k/i.test(m[2] || '')) n *= 1000; return n >= 1000 ? n : null; };
const price = (p, offers) => checkedOffer(p, offers)?.price ?? null;
const short = (p) => p.name.replace(/^(Mens|Womens|Youth)\s+/i, '');
const cutLabel = (p) => ({ mens: 'Men’s', womens: 'Women’s', youth: 'Youth', unisex: 'Unisex' })[cutOf(p)];
const named = (p, all) => all.some((q) => q.id !== p.id && short(q) === short(p)) ? `${short(p)} (${cutLabel(p)})` : short(p);
const len = (cm, unit) => unit === 'cm' ? `${Math.round(cm)} cm` : `${Math.round(cm / 2.54)} in`;
const ftin = (cm) => { const t = Math.round(cm / 2.54); return `${Math.floor(t / 12)}′${t % 12}″`; };
const list = (a) => a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;

// Body measurements typed in chat: "chest 40", "40 inch chest", "my chest is 102 cm", "5'10", "178 cm tall", "180 lb", "82 kg".
function parseBody(t, profile) {
  const out = {}, num = '(\\d{2,3}(?:\\.\\d)?)', unit = '\\s*(cm|centimet(?:er|re)s?|in|inch(?:es)?|"|″)?';
  for (const area of ['chest', 'waist', 'hips']) {
    const word = area === 'hips' ? 'hips?|seat' : area === 'chest' ? 'chest|bust' : 'waist';
    const m = t.match(new RegExp(`(?:${word})(?: size| measurement)?(?: is| are| of|:)?\\s*(?:about|around)?\\s*${num}${unit}`)) || t.match(new RegExp(`${num}${unit}\\s*(?:${word})`));
    if (m) { const v = Number(m[1]), cm = /cm|cent/.test(m[2] || '') || (!m[2] && v > 60) ? v : v * 2.54; if (cm > 50 && cm < 230) out[`${area}Cm`] = cm; if (/cm|cent/.test(m[2] || '')) profile.unit = 'cm'; }
  }
  const h = t.match(/\b([4-7])\s*(?:'|′|ft|foot|feet)\s*(\d{1,2})?\s*(?:"|″|in(?:ch(?:es)?)?)?/) || null;
  if (h) out.heightCm = (Number(h[1]) * 12 + Number(h[2] || 0)) * 2.54;
  const hc = t.match(/\b(1[4-9]\d|2[0-2]\d)\s*cm\b(?!\s*(?:chest|waist|hips?|bust))/); if (hc && !/chest|waist|hip|bust/.test(t.slice(Math.max(0, hc.index - 12), hc.index))) out.heightCm = Number(hc[1]);
  const w = t.match(/\b(\d{2,3}(?:\.\d)?)\s*(lbs?|pounds?|kgs?|kilos?)\b/);
  if (w) out.weightKg = /kg|kilo/.test(w[2]) ? Number(w[1]) : Number(w[1]) * 0.4536;
  return out;
}

/** Update the sailor profile from one message. Returns { profile, intent } where intent lists what was asked this turn. */
export function understand(message, prev = newProfile()) {
  const t = String(message || '').toLowerCase().replace(/[’‘`]/g, "'");
  const profile = { ...prev, colors: [...prev.colors], wants: [...prev.wants], bodyAreas: [...prev.bodyAreas], body: { ...prev.body }, turns: prev.turns + 1 }, intent = new Set();
  if (/\b(reset|start over|clear chat)\b/.test(t)) return { profile: { ...newProfile(), body: { ...prev.body }, cut: prev.cut, unit: prev.unit, turns: 1 }, intent: new Set(['reset']) };
  // Sailing type: explicit words win; "bay" alone only counts when nothing else is said.
  const hits = Object.entries(SAILING).filter(([, s]) => s.strong.test(t)).map(([k]) => k);
  const dinghyWords = /dinghy|dinghies|laser|ilca|optimist|\b420\b|29er|small boat/.test(t);
  if (dinghyWords) { profile.sailing = 'Inshore'; intent.add('sailing'); }
  else if (hits.length) { profile.sailing = hits.sort((a, b) => TIER_RANK[b] - TIER_RANK[a])[0]; intent.add('sailing'); }
  else if (WEAK_INSHORE.test(t) && !BAY_AREA.test(t)) { profile.sailing = 'Inshore'; intent.add('sailing'); }
  if (dinghyWords) profile.dinghy = true;
  else if (hits.length && !hits.includes('Inshore')) profile.dinghy = false;
  if (BAY_AREA.test(t)) profile.bayArea = true;
  const budget = t.match(/(?:under|below|less than|max(?:imum)?|budget(?: is| of)?|up to|no more than|around|about|spend)\s*(?:of\s*)?\$?\s*(\d{2,4})(?!\s*(?:cm|in|lb|kg|"))/) || t.match(/\$\s*(\d{2,4})/);
  if (/(isn'?t|not) an? (issue|problem|concern)|no budget|any price|money is no/.test(t)) { profile.noBudget = true; profile.budget = null; intent.add('budget'); }
  else if (budget) { profile.noBudget = false; profile.budget = Number(budget[1]) * (/around|about/.test(budget[0]) ? 1.1 : 1); intent.add('budget'); }
  if (/\b(cheap|budget|afford|price|cost|expensive|value|money|deal)/.test(t)) intent.add('price');
  if (/\b(cheapest|cheaper|lowest price|least expensive|most affordable)\b/.test(t)) intent.add('cheapest');
  const colors = COLORS.filter((c) => new RegExp(`\\b${c}\\b`).test(t)).map((c) => COLOR_ALIAS[c] || c);
  if (/\b(bright|visible|visibility|hi-?vis|see me|stand out)\b/.test(t)) colors.push('flame red');
  if (colors.length) { profile.colors = [...new Set(colors.filter((c) => !colors.some((d) => d !== c && d.includes(c))))]; intent.add('color'); }
  else if (/\b(colou?rs?|shade)\b/.test(t)) intent.add('color');
  if (/\b(women'?s?|woman|female|ladies|lady|my wife|girlfriend|for her)\b/.test(t)) profile.cut = 'womens';
  else if (/\b(men'?s?|man|male|my husband|boyfriend|for him)\b/.test(t)) profile.cut = 'mens';
  else if (/\b(youth|kids?|junior|child|son|daughter|teen)\b/.test(t)) profile.cut = 'youth';
  // Body and fit: measurements, body areas, size questions.
  const body = parseBody(t, profile);
  if (Object.keys(body).length) { Object.assign(profile.body, body); intent.add('size'); }
  const areas = { hips: /\b(hips?|hip area|seat|bum|butt|curvy|pear)\b/, chest: /\b(big|broad|wide|large) (chest|bust)|\bchest(y)?\b(?! \d)|\bbust\b(?! \d)/, shoulders: /\b(broad|wide|big) shoulders?|shoulders?\b/, length: /\b(tall|long arms|long torso|short arms|petite|short torso)\b/, belly: /\b(belly|tummy|stomach|gut|heavy ?set|big guy|big build|stocky)\b/ };
  for (const [k, re] of Object.entries(areas)) if (re.test(t)) { intent.add('size'); if (!profile.bodyAreas.includes(k)) profile.bodyAreas.push(k); }
  if (/\b(size|sizing|sizes|fitting|too (small|big|tight|loose)|measure)/.test(t)) intent.add('size');
  if (/\b(layers?|layering|fleece|mid-?layer|over a)\b/.test(t)) { profile.layers = true; if (!profile.wants.includes('fit')) profile.wants.push('fit'); }
  const wants = { weather: /\b(rain|wet|waterproof|spray|storm|protect|dry|cold|wind|chilly|fog)/, breathability: /\b(breath|sweat|hot|warm weather|summer|active|clammy)/, weight: /\b(light ?weight|lighter|light jacket|pack(able)?|weigh)/ };
  for (const [k, re] of Object.entries(wants)) if (re.test(t)) { intent.add(k); if (!profile.wants.includes(k)) profile.wants.push(k); }
  if (profile.bayArea && !profile.wants.includes('weather')) profile.wants.push('weather');
  if (/\b(which|best|recommend|suggest|should i|pick|choose|for me|right one|top|looking for|need|want|buy|shopping)\b/.test(t)) intent.add('recommend');
  if (/\b(compare|difference|vs|versus|between)\b/.test(t)) intent.add('compare');
  if (/^(hi|hello|hey|yo|good (morning|afternoon|evening))\b/.test(t.trim())) intent.add('hello');
  if (/\b(thank|thanks|cheers|great|perfect)\b/.test(t)) intent.add('thanks');
  return { profile, intent };
}

/** Size from an official chart (body chest). Returns { size, chart, reason } or { missing } explaining what is needed. */
export function sizeFor(p, profile, charts = []) {
  const chart = charts.find((c) => c.p === p.id && c.measurementType === 'body');
  if (!chart) return { missing: `No official size chart is recorded for ${short(p)}.` };
  const chest = profile.body.chestCm;
  if (chest == null) return { missing: 'chest', chart };
  const rows = chart.sizes.filter((s) => Number.isFinite(s.chestCm)).sort((a, b) => a.chestCm - b.chestCm);
  let i = rows.findIndex((s) => s.chestCm >= chest - 1.5); // within 1.5 cm counts as that size
  const notes = [];
  if (i === -1) return { size: rows[rows.length - 1].size, chart, reason: `your chest (${len(chest, profile.unit)}) is above the largest size on Zhik’s chart; try it on before buying`, notes };
  const between = rows[i].chestCm - chest > 1.5 && i > 0;
  if (between) notes.push(`you’re between ${rows[i - 1].size} and ${rows[i].size}; ${rows[i].size} leaves room for layers, ${rows[i - 1].size} is a closer fit`);
  if (!between && rows[i].chestCm - chest <= 1.5 && profile.layers && p.tier !== 'Offshore' && rows[i + 1]) notes.push(`for a fleece underneath, ${rows[i + 1].size} is worth trying too`);
  const hips = profile.body.hipsCm, bigHips = profile.bodyAreas.includes('hips') || (hips != null && hips - chest > 8);
  if (bigHips) notes.push(`Zhik’s chart lists chest only, not hips, so try ${rows[i].size}${rows[i + 1] ? ` and ${rows[i + 1].size}` : ''} and check the hem sits easily over your hips`);
  if (profile.bodyAreas.includes('shoulders') && rows[i].shoulderCm) notes.push(`its shoulder width at ${rows[i].size} is listed as ${len(rows[i].shoulderCm, profile.unit)}`);
  if (profile.body.heightCm != null && profile.body.heightCm >= 188) notes.push('at your height, check sleeve and back length');
  return { size: rows[i].size, chart, reason: `Zhik’s ${chart.cut === 'womens' ? 'women’s' : 'men’s/unisex'} chart lists ${rows[i].size} for a ${len(rows[i].chestCm, profile.unit)} chest; yours is ${len(chest, profile.unit)}`, notes };
}

/** Score one jacket against the profile. Higher is a closer match. Reasons quote recorded data only. */
export function match(p, profile, offers) {
  let score = 0; const reasons = [], cautions = [], pr = price(p, offers), c = colorOf(p);
  if (profile.sailing) {
    const gap = TIER_RANK[p.tier] - TIER_RANK[profile.sailing];
    if (gap === 0) { score += 4; reasons.push(`built for ${SAILING[profile.sailing].label} sailing`); }
    else if (gap > 0) { score += 2 - gap * 0.8; reasons.push(`a heavier-duty ${p.tier.toLowerCase()} jacket than ${SAILING[profile.sailing].label} sailing needs`); if (profile.sailing === 'Inshore') cautions.push('may feel warm and bulky for short active sails'); }
    else { score -= 3 * Math.abs(gap); cautions.push(`Zhik rates it for ${p.tier.toLowerCase()} use, lighter duty than ${SAILING[profile.sailing].label} sailing`); }
  }
  if (profile.budget != null) {
    if (pr == null) cautions.push('no checked price yet');
    else if (pr <= profile.budget) { score += 2; reasons.push(`${money(pr)}, within your $${Math.round(profile.budget)} budget`); }
    else { score -= 2.5 + (pr - profile.budget) / 150; cautions.push(`${money(pr)} is over your $${Math.round(profile.budget)} budget`); }
  } else if (pr != null && !profile.noBudget) score += (900 - pr) / 1200; // gentle tie-break towards lower price
  if (profile.colors.length) { if (c && profile.colors.some((x) => c.includes(x) || x.includes(c))) { score += 1.5; reasons.push(`comes in ${c}`); } else score -= 0.5; }
  if (profile.cut) { const k = cutOf(p); if (k === profile.cut) score += 1.5; else if (k === 'unisex' && profile.cut !== 'youth') score += 0.5; else score -= 4; }
  if (profile.wants.includes('weather')) { const n = wpNumber(p); if (n) { score += n / 12000; reasons.push(`${p.spec.wp} waterproof rating (brand figure)`); } if (/3-layer/i.test(p.spec?.con || '')) { score += 0.4; } if (/fully sealed/i.test(p.spec?.con || '')) { score += 0.3; if (!n) reasons.push(p.spec.con); } }
  if (profile.wants.includes('breathability') && provided(p.spec?.br)) { score += 0.7; reasons.push(`breathability listed as ${p.spec.br}`); }
  if (profile.wants.includes('weight')) { const w = weight(p); if (w) reasons.push(`${w.value} ${w.unit} published weight`); if (/2-layer/i.test(p.spec?.con || '') && !/lined/i.test(p.spec?.con || '')) { score += 0.6; reasons.push('unlined 2-layer shell (usually lighter)'); } }
  if ((profile.bodyAreas.length || profile.layers) && provided(p.spec?.fit)) { if (/relaxed|regular|articulated/i.test(p.spec.fit)) score += 0.3; if (/sport|slim/i.test(p.spec.fit) && (profile.bodyAreas.includes('hips') || profile.bodyAreas.includes('belly'))) { score -= 0.6; cautions.push(`a ${p.spec.fit} cut, which runs closer to the body`); } }
  if (profile.dinghy && p.tier !== 'Inshore') cautions.push('dinghy sailors usually prefer a lighter spray top or smock');
  return { p, score, reasons, cautions, price: pr, color: c };
}

/** Build a reply. products = the jackets in play (selected for comparison, else all Likes). catalog = every jacket. */
export function reply(message, prevProfile, { products, catalog = products, offers, sizeCharts = [] }) {
  const { profile, intent } = understand(message, prevProfile);
  const out = (text, chips = [], extra = {}) => ({ text, chips, profile, ...extra });
  const u = profile.unit;
  if (intent.has('reset')) return out('Fresh start. Tell me how and where you sail, your budget and anything about fit, and I’ll go through your jackets.', ['Coastal cruising in the Bay, under $600', 'I race dinghies, budget $300']);
  if (intent.has('hello') && intent.size === 1) return out(`Hi! I can see ${products.length || 'no'} jacket${products.length === 1 ? '' : 's'} on your list. Where and how do you sail? For example: “weekend coastal cruising in the Bay Area, under $600”.`, ['Offshore passages', 'Coastal cruising', 'Day sailing on a lake', 'Dinghy racing']);
  if (intent.has('thanks') && intent.size === 1) return out('You’re welcome. The final call is yours: check the size chart and the retailer page before you buy. Anything else?', ['Which is cheapest?', 'What colours are there?', 'Start over']);

  // Colour questions: list the colourways for the shortlist, including other colourways in the catalog.
  if (intent.has('color') && !profile.colors.length) {
    if (!products.length) return out('Like a few jackets first and I’ll list their colours.', []);
    const rows = products.map((p) => { const model = short(p).split(' ').find((w) => /\d/.test(w)); const ways = [...new Set(catalog.filter((q) => model && q.name.includes(model) && cutOf(q) === cutOf(p)).map(colorOf).filter(Boolean))]; return `${short(p)}: ${ways.length ? list(ways) : 'colour not stated'}`; });
    return out(`Colours recorded for your jackets (other colourways of the same model included):\n• ${rows.join('\n• ')}\nBrighter colours like flame red are easier to spot from the water.`, ['I prefer flame red', 'Black please', 'Which is cheapest?']);
  }

  // Price-only question.
  if (products.length && (intent.has('cheapest') || (intent.has('price') && !profile.noBudget && !intent.has('recommend') && !profile.sailing && profile.budget == null))) {
    const priced = products.map((p) => ({ p, price: price(p, offers), o: checkedOffer(p, offers) })).filter((r) => r.price != null).sort((a, b) => a.price - b.price);
    if (!priced.length) return out('None of your liked jackets has a checked price yet. Use the retailer links to see current prices.', []);
    const lo = priced[0], hi = priced[priced.length - 1];
    return out(`Lowest on your list: ${short(lo.p)} at ${money(lo.price)}.${priced.length > 1 ? ` Highest: ${short(hi.p)} at ${money(hi.price)}, ${money(hi.price - lo.price)} more.` : ''}\nPrices were read from ${lo.o.ret} on ${lo.o.chk}; they’re dated listings, not live prices.${profile.sailing ? '' : ' What sailing will you do? A cheaper jacket only makes sense if it suits your conditions.'}`, profile.sailing ? ['What size should I get?', 'What colours are there?'] : ['Offshore', 'Coastal cruising', 'Day sailing'], { productIds: [lo.p.id] });
  }

  const pool = products.length ? products : [];
  const ranked = pool.map((p) => match(p, profile, offers)).sort((a, b) => b.score - a.score);
  // Pure size / fit question.
  if (intent.has('size') && !intent.has('sailing') && !intent.has('budget') && !intent.has('color') && ranked.length) {
    const lines = [];
    const said = [profile.body.heightCm && `height ${u === 'cm' ? Math.round(profile.body.heightCm) + ' cm' : ftin(profile.body.heightCm)}`, profile.body.weightKg && `weight ${u === 'cm' ? Math.round(profile.body.weightKg) + ' kg' : Math.round(profile.body.weightKg / 0.4536) + ' lb'}`, profile.body.chestCm && `chest ${len(profile.body.chestCm, u)}`, profile.body.waistCm && `waist ${len(profile.body.waistCm, u)}`, profile.body.hipsCm && `hips ${len(profile.body.hipsCm, u)}`].filter(Boolean);
    if (said.length) lines.push(`Using your ${list(said)}${profile.fromProfile ? ' (from your profile)' : ''}:`);
    if (profile.bodyAreas.includes('hips') || profile.bodyAreas.includes('belly')) lines.push('For more room at the hips or middle, look for a regular or articulated cut and an adjustable hem, and avoid “sport” cuts that sit close to the body.');
    if (profile.bodyAreas.includes('shoulders')) lines.push('For broad shoulders, offshore jackets are cut looser for layers (Zhik says so in its FAQ), which also gives the shoulders more room.');
    const extra = profile.lastPick && !pool.some((q) => q.id === profile.lastPick) ? catalog.find((q) => q.id === profile.lastPick) : null;
    const seen = new Set(), rows = [...(extra ? [match(extra, profile, offers)] : []), ...ranked].filter((r) => { const k = `${short(r.p).split(' ').find((w) => /\d/.test(w))}|${cutOf(r.p)}`; if (seen.has(k)) return false; seen.add(k); return true; });
    for (const r of rows.slice(0, 3)) {
      const s = sizeFor(r.p, profile, sizeCharts), cut = provided(r.p.spec?.fit) ? `${r.p.spec.fit} cut` : 'cut not stated';
      lines.push(`• ${r.p === extra ? r.p.name + ' (suggested)' : named(r.p, pool)} (${cut}${cutOf(r.p) === 'unisex' ? ', unisex' : ''}): ${s.size ? `size ${s.size}. ${s.reason}${s.notes.length ? `; ${s.notes.join('; ')}` : ''}.` : s.missing === 'chest' ? 'needs your chest measurement for a size.' : s.missing}`);
    }
    const needChest = profile.body.chestCm == null;
    if (needChest) lines.push(`Zhik sizes jackets by chest, not height or weight. Measure around the fullest part of your chest and tell me (e.g. “my chest is 40 inches”), or add it in My profile.`);
    else lines.push('Sizes come from Zhik’s chest chart (a retailer’s copy), so treat them as a starting point and try it on over the layers you’ll sail in.');
    return out(lines.join('\n'), needChest ? ['My chest is 40 inches', 'My chest is 36 inches', 'I sail offshore'] : ['Which fits my sailing best?', 'What colours are there?'], { productIds: rows.slice(0, 2).map((r) => r.p.id) });
  }

  // Not enough to go on yet: ask the key question.
  if (!profile.sailing && profile.budget == null && !profile.noBudget && !profile.colors.length && !profile.wants.length && !profile.bodyAreas.length) {
    return out('Happy to help you choose. Where and how do you mostly sail? That matters most for a jacket.', ['Coastal cruising in the Bay', 'Offshore passages', 'Day sailing on a lake', 'Dinghy racing']);
  }

  const known = [profile.sailing && (profile.dinghy && profile.sailing === 'Inshore' ? 'dinghy sailing' : `${SAILING[profile.sailing].label} sailing`), profile.bayArea && 'Bay conditions', profile.budget && `a budget of about $${Math.round(profile.budget)}`, profile.colors.length && list(profile.colors), profile.cut && profile.cut !== 'youth' && `${profile.cut === 'womens' ? 'women’s' : 'men’s'} cut`].filter(Boolean);
  const lines = [], ids = [];
  // Best match across the whole catalog (same cut), to suggest when the shortlist has nothing suitable.
  const pick = catalog.filter((q) => !profile.cut || cutOf(q) === profile.cut || (cutOf(q) === 'unisex' && profile.cut !== 'youth')).map((q) => match(q, profile, offers)).sort((a, b) => b.score - a.score)[0];
  const top = ranked[0];
  const topFits = top && top.score >= (pick ? pick.score - 2 : -Infinity) && !(profile.budget != null && top.price > profile.budget) && !(profile.sailing && TIER_RANK[top.p.tier] < TIER_RANK[profile.sailing]);
  if (top && topFits) {
    lines.push(`${known.length ? `For ${list(known)}, the` : 'The'} best match on your list is the ${named(top.p, pool)}${top.price != null ? ` (${money(top.price)})` : ''}.`);
    if (top.reasons.length) lines.push(`Why: ${list(top.reasons.slice(0, 3))}.`);
    if (top.cautions.length) lines.push(`Keep in mind: ${list(top.cautions.slice(0, 2))}.`);
    ids.push(top.p.id);
    const second = ranked[1];
    if (second && second.score > top.score - 2 && second.score > 0) { lines.push(`Also worth a look: ${named(second.p, pool)}${second.price != null ? ` (${money(second.price)})` : ''}${second.reasons.length ? `, ${second.reasons[0]}` : ''}.`); ids.push(second.p.id); }
  } else {
    if (top) lines.push(`${known.length ? `For ${list(known)}, n` : 'N'}othing on your list is a great fit${top.cautions.length ? `: the ${short(top.p)} ${top.cautions[0].startsWith('Zhik') ? 'is ' + top.cautions[0].replace('Zhik rates it for', 'rated for').toLowerCase() : top.cautions[0].replace(/^(\$[\d.,]+) is/, 'is $1,')}` : ''}.`);
    else lines.push(`${known.length ? `For ${list(known)}, ` : ''}here’s where I’d start.`);
    if (pick && !pool.some((q) => q.id === pick.p.id)) {
      lines.push(`From our catalog, try the ${pick.p.name}${pick.price != null ? ` (${money(pick.price)})` : ''}${pick.reasons.length ? `: ${list(pick.reasons.slice(0, 3))}` : ''}. Tap Like on it to compare it with your list.`);
      ids.push(pick.p.id);
    }
  }
  if (profile.colors.length && top && topFits && !(top.color && profile.colors.some((x) => top.color.includes(x)))) {
    const model = short(top.p).split(' ').find((w) => /\d/.test(w)), alt = catalog.find((q) => q.id !== top.p.id && model && q.name.includes(model) && cutOf(q) === cutOf(top.p) && profile.colors.some((x) => (colorOf(q) || '').includes(x)));
    lines.push(alt ? `It also comes in ${colorOf(alt)}: ${alt.name}${price(alt, offers) != null ? `, ${money(price(alt, offers))}` : ''}.` : `It isn’t listed in ${list(profile.colors)} in our catalog.`);
    if (alt) ids.push(alt.id);
  }
  if (profile.bayArea && intent.has('sailing')) lines.push('Bay sailing tip: wind, chop and spray build most afternoons, so sealed seams and a good hood matter more than the lightest shell.');
  if (profile.dinghy && profile.sailing === 'Inshore' && intent.has('sailing')) lines.push('For dinghy racing a light inshore shell is usually enough: you stay mobile and don’t overheat.');
  // Size for the recommended jacket, when we have a chest measurement or the user asked.
  const sizeTarget = catalog.find((q) => q.id === ids[0]);
  if (sizeTarget) {
    const s = sizeFor(sizeTarget, profile, sizeCharts);
    if (s.size) lines.push(`Your size: ${s.size} (${s.reason}${s.notes.length ? `; ${s.notes.join('; ')}` : ''}).`);
    else if (intent.has('size') || profile.bodyAreas.length) lines.push(s.missing === 'chest' ? 'For a size, tell me your chest measurement or add it in My profile: Zhik sizes jackets by chest.' : s.missing);
  }
  let chips;
  if (!profile.sailing) { lines.push('Where and how will you sail most?'); chips = ['Coastal cruising in the Bay', 'Offshore passages', 'Day sailing on a lake', 'Dinghy racing']; }
  else if (profile.budget == null && !profile.noBudget) { lines.push('Do you have a budget in mind?'); chips = ['Under $300', 'Under $600', 'Price isn’t an issue']; }
  else if (profile.body.chestCm == null && sizeTarget && sizeCharts.some((c) => c.p === sizeTarget.id)) { lines.push('Want a size? Tell me your chest measurement.'); chips = ['My chest is 40 inches', 'I have broad shoulders', 'What colours are there?']; }
  else chips = ['What colours are there?', 'Which is cheapest?', 'What size should I get?'];
  profile.lastPick = ids[0] || null;
  return out(lines.join('\n'), chips, { productIds: [...new Set(ids)] });
}
