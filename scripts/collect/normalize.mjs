// Normalization step shared by every source: turns a brand's own feature labels and product text into the site's
// standard spec values, so jackets can be compared across brands. Only what the brand states is used: a field is
// filled only when a fixed pattern below matches the brand's words; nothing is guessed. Fields left out read "Not provided".
// Order of trust: the brand's feature list first, its product text only when the list says nothing about that field.
const num = (s) => Number(String(s).replace(/,/g, '')).toLocaleString('en-US');
const uniq = (a) => [...new Set(a)];
// Pieces of a sentence, so an attribute is only read next to the part it describes ("fleece-lined collar, stowable hood").
const clauses = (text) => text.split(/[.;:,!?()]|\bwhile\b/i).map((c) => c.trim()).filter(Boolean);
const vocab = (parts, list) => uniq(list.filter(([re]) => parts.some((c) => re.test(c))).map(([, term]) => term));
const firstFound = (features, text, read) => { const f = read(features.join('. ')); return f.length ? f : read(text); };

// Waterproofing: millimetres only when the brand writes mm; a "15K/15K" rating keeps its stated form.
function waterproof(s) {
  const mm = [...s.matchAll(/(\d[\d,]*)\s?mm\b/gi)].map((m) => Number(m[1].replace(/,/g, ''))).filter((v) => v >= 1000);
  if (mm.length) return uniq(mm).map((v) => `${num(v)} mm`);
  const k = s.match(/\b(\d+)K\s*\/\s*\d+K\b/i);
  return k ? [`${k[1]}K (unit not stated)`] : [];
}
// Breathability: RET (lower is more breathable) and MVTR (higher is more breathable) are different tests; kept apart.
function breathability(s) {
  const out = [];
  const ret = s.match(/\bRET\s*(<)?\s*(\d+(?:\.\d+)?)/i);
  if (ret) out.push(`RET ${ret[1] || ''}${ret[2]}`);
  const mvtr = s.match(/(\d[\d,]*)\s*(g\/m²?2?(?:\/24h)?\s*)?MVTR|MVTR\s*(\d[\d,]*)/i);
  if (mvtr) out.push(`MVTR ${num(mvtr[1] || mvtr[3])}${mvtr[2] ? ' g/m²/24h' : ' (unit not stated)'}`);
  const k = !out.length && s.match(/\b\d+K\s*\/\s*(\d+)K\b/i);
  if (k) out.push(`${k[1]}K (method not stated)`);
  return out;
}
const LAYERS = [[/\b2\.5[- ]?(layer|L\b)/i, '2.5-layer'], [/\b(2|two)[- ]?(layer|L\b)/i, '2-layer'], [/\b(3|three)[- ]?(layer|L\b)/i, '3-layer']];
// Taped and sealed seams are one category (taping is how seams are sealed). "Fully" first; only the first match is used.
const SEAMS = [[/fully[- ](seam[- ])?(sealed|taped)/i, 'fully sealed seams'], [/seam[- ](sealed|taped)|(sealed|taped) seams/i, 'sealed seams']];
const MEMBRANE = [[/eVent/, 'eVent membrane'], [/\bTPU\b/, 'TPU membrane'], [/\bPU microporous/i, 'PU microporous membrane'], [/(?<!PU )microporous/i, 'microporous membrane'], [/hydrophilic/i, 'hydrophilic membrane']];
const HOOD = [[/stow|packable/i, 'stowable'], [/high[- ]vis/i, 'high-visibility'], [/visor|peak/i, 'visor or peak'], [/face (shield|mask)/i, 'face shield'], [/gusset/i, 'gusset'],
  [/(single|one|1)[- ]point adjust/i, '1-point adjustment'], [/(three|3)[- ]point adjust/i, '3-point adjustment'], [/(?<!point )adjust/i, 'adjustable']];
const COLLAR = [[/fleece/i, 'fleece-lined'], [/medium[- ]height/i, 'medium height'], [/\bhigh\b(?![- ]vis)/i, 'high']];
const CUFFS = [[/neoprene/i, 'neoprene'], [/latex/i, 'latex'], [/\bPU\b/, 'PU'], [/pre-?formed/i, 'pre-formed'], [/inner|internal/i, 'inner cuffs'],
  [/wrist seal/i, 'wrist seals'], [/adjustable (wrist seals?|cuffs?)/i, 'adjustable']];
const FIT = [[/\bregular\b/i, 'regular'], [/\bsports?\b/i, 'sport'], [/\brelaxed\b/i, 'relaxed'], [/\bgenerous\b/i, 'generous'], [/articulated/i, 'articulated'], [/\blayer/i, 'room for layers']];

// Returns { wp, br, con, shell, hood, collar, cuffs, fit, weight } with only the fields the brand states.
export function normalizeSpec({ features = [], text = '' } = {}) {
  const spec = {}, parts = clauses(text), labels = features.map((f) => f.trim()).filter(Boolean);
  const about = (word) => [...labels.filter((l) => word.test(l)), ...parts.filter((c) => word.test(c))];
  const set = (k, vals, sep = ', ') => { if (vals.length) spec[k] = vals.join(sep); };
  set('wp', firstFound(labels, text, waterproof));
  set('br', firstFound(labels, text, breathability), '; ');
  const layers = firstFound(labels, text, (s) => vocab([s], LAYERS));
  // Two different layer counts stated for one jacket: leave it out rather than pick one.
  const con = [...(layers.length === 1 ? layers : []), ...(labels.some((l) => /with lining/i.test(l)) ? ['lined'] : []), ...firstFound(labels, text, (s) => vocab(clauses(s), SEAMS)).slice(0, 1)];
  set('con', con);
  set('shell', firstFound(labels, text, (s) => vocab(clauses(s), MEMBRANE)));
  set('hood', vocab([...about(/hood/i), ...labels.filter((l) => /visor/i.test(l))], HOOD));
  set('collar', vocab(about(/collar/i), COLLAR));
  set('cuffs', vocab(about(/cuff|wrist seal/i), CUFFS));
  set('fit', vocab(about(/\bfit\b|(?<!laser-)\bcut\b/i), FIT));
  // Weight in grams, only from an explicit "weight ... 650 g" statement.
  const w = [...labels, text].join('. ').match(/\bweigh\w*\b[^.]{0,30}?(\d+(?:\.\d+)?)\s?(kg|g)\b/i);
  if (w) spec.weight = { value: Math.round(Number(w[1]) * (w[2].toLowerCase() === 'kg' ? 1000 : 1)), unit: 'g', basis: 'brand stated' };
  return spec;
}
