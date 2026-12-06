// Collector pipeline. Run: npm run collect
// For each source: list its jackets → check each one → compare with the last good copy → publish or keep last good → report.
// Collected jackets become products and offers tagged "via": "auto:<source id>". Hand-written entries (no "via") are never touched.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRecord, compareToLastGood, daysBetween, RULES } from './checks.mjs';
import * as zhik from './readers/zhik-graphql.mjs';

export const READERS = { 'zhik-graphql': zhik };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Decision step: given what the reader returned (or the error it threw) and the last good copy, decide what to keep.
export function processSource(source, fetched, prev, today, rules = RULES) {
  const lastGood = prev?.items || {}, prevCount = Object.keys(lastGood).length;
  const keepAll = (status, issue) => ({ store: prev ?? { source: source.id, items: {} }, report: { id: source.id, status, issues: [`${issue} Kept last good data.`], items: [] } });
  if (fetched instanceof Error) return keepAll('failed', `Could not read source: ${fetched.message}.`);
  const minCount = Math.max(source.minItems || 1, Math.ceil(prevCount * (1 - rules.maxDrop)));
  if (fetched.length < minCount) return keepAll('failed', `Feed returned only ${fetched.length} jackets (expected at least ${minCount}).`);

  const items = {}, report = [];
  for (const rec of fetched) {
    const old = lastGood[rec.p], r = { ...rec, checked: today };
    const errs = checkRecord(r, rules);
    if (errs.length) {
      if (old) items[rec.p] = old;
      report.push({ p: rec.p, status: 'rejected', flag: true, issues: [...errs, old ? 'Kept last good data.' : 'Not added.'] });
      continue;
    }
    const why = compareToLastGood(old, r, rules);
    if (why.length) { items[rec.p] = old; report.push({ p: rec.p, status: 'held', flag: true, issues: [...why, 'Kept last good data.'] }); continue; }
    items[rec.p] = r;
    report.push({ p: rec.p, status: old ? 'ok' : 'new', flag: false, issues: [] });
  }
  // Jackets that disappeared from the feed: keep for a while (it may be a glitch), then treat as discontinued.
  for (const [p, old] of Object.entries(lastGood)) {
    if (items[p]) continue;
    const since = old.missingSince || today, days = daysBetween(since, today);
    if (days >= rules.missingDays) { report.push({ p, status: 'removed', flag: false, issues: [`Not in the feed since ${since}; treated as discontinued.`] }); continue; }
    items[p] = { ...old, missingSince: since };
    report.push({ p, status: 'missing', flag: false, issues: [`Not in the feed since ${since}; kept for now.`] });
  }
  const flagged = report.some((x) => x.flag);
  return { store: { source: source.id, items }, report: { id: source.id, status: flagged ? 'problems' : 'ok', issues: [], items: report } };
}

// Simple, honest labels from Zhik's own range names (INS = inshore, CST = coastal, OFS = offshore).
export function tierOf(name) {
  if (/\bOFS\d/i.test(name)) return 'Offshore';
  if (/\bCST\d/i.test(name)) return 'Coastal';
  if (/\bINS\d/i.test(name)) return 'Inshore';
  return 'Not stated';
}

// Turns collected records into the site's product and offer rows.
export function toSiteRows(store, source) {
  const recs = Object.values(store.items).sort((a, b) => a.name.localeCompare(b.name));
  const products = recs.map((r) => {
    const tier = tierOf(r.name);
    return { id: r.p, brand: source.brand, name: r.name, tier, use: tier === 'Not stated' ? 'Not provided' : `${tier} sailing (${source.brand}'s range name)`, specSrc: r.url, spec: r.spec || {}, sku: r.sku, via: `auto:${source.id}` };
  });
  const offers = recs.map((r) => ({
    p: r.p, ret: source.retailer, price: r.price, regularPrice: r.regularPrice, currency: r.currency, chk: r.checked, url: r.url,
    link: `Read automatically from the ${source.retailer} data feed on ${r.checked}${r.missingSince ? ` (not listed since ${r.missingSince})` : ''}`, via: `auto:${source.id}`,
  }));
  // Photos are shown from the brand's own servers (not copied). Rights stay "unconfirmed" (demo only) until permission exists.
  const images = recs.flatMap((r) => (r.images || []).map((im, k) => ({
    id: `${r.p}-${k + 1}`, p: r.p, file: im.url, view: viewOf(im.alt, k), alt: im.alt, src: im.url, by: source.brand,
    rights: 'unconfirmed', rightsNote: `Brand photo from the ${source.retailer} public data feed; permission not confirmed. Demo only.`,
    hosting: "Shown from the brand's own servers; not copied.", via: `auto:${source.id}`,
  })));
  return { products, offers, images };
}

// Photo angle from the brand's own description; the first photo is the brand's main (front) photo.
export function viewOf(alt = '', k = 0) {
  if (/\b(back|rear)\b/i.test(alt)) return 'back';
  if (/\bside\b/i.test(alt)) return 'side';
  if (/\b(close-up|closeup|detail|inner|interior|inside|lining)\b/i.test(alt)) return 'detail';
  if (/\bfront\b/i.test(alt) || k === 0) return 'front';
  return 'detail';
}

// Replaces this source's rows and leaves every other row exactly as it was.
export const mergeRows = (rows, mine, source) => [...rows.filter((x) => x.via !== `auto:${source.id}`), ...mine];

const readJson = (f, fallback) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : fallback);
// Write to a draft file first, then swap it in, so a crash never leaves a half-written file.
const writeJson = (f, data) => { const tmp = `${f}.draft`; writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`); renameSync(tmp, f); };

// The read date is the local calendar day (the weekly GitHub job sets TZ=America/Los_Angeles).
export const localDate = (d = new Date()) => d.toLocaleDateString('en-CA');

export async function main({ dir = root, today = localDate(), readers = READERS } = {}) {
  const sources = readJson(path.join(dir, 'scripts/collect/sources.json'), []);
  const collected = path.join(dir, 'data/collected');
  mkdirSync(collected, { recursive: true });
  const pFile = path.join(dir, 'data/products.json'), oFile = path.join(dir, 'data/offers.json'), iFile = path.join(dir, 'data/images.json');
  let products = readJson(pFile, []), offers = readJson(oFile, []), images = readJson(iFile, []);
  const reports = [];
  for (const source of sources) {
    const file = path.join(collected, `${source.id}.json`), prev = readJson(file, null);
    let fetched;
    try {
      const reader = readers[source.reader];
      if (!reader) throw new Error(`No reader called "${source.reader}"`);
      fetched = await reader.read(source);
    } catch (e) { fetched = e instanceof Error ? e : new Error(String(e)); }
    const { store, report } = processSource(source, fetched, prev, today);
    reports.push(report);
    if (report.status === 'failed') continue; // nothing changes; the site keeps the last good data
    writeJson(file, store);
    const rows = toSiteRows(store, source);
    products = mergeRows(products, rows.products, source);
    offers = mergeRows(offers, rows.offers, source);
    images = mergeRows(images, rows.images, source);
  }
  writeJson(pFile, products);
  writeJson(oFile, offers);
  writeJson(iFile, images);
  const ok = reports.every((r) => r.status === 'ok');
  const summary = { ranAt: new Date().toISOString(), ok, sources: reports };
  writeJson(path.join(collected, 'report.json'), summary);
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await main();
  for (const src of s.sources) {
    const count = (st) => src.items.filter((i) => i.status === st).length;
    console.log(`${src.id}: ${src.status} (${count('ok')} updated, ${count('new')} new, ${count('held') + count('rejected')} held back, ${count('missing')} missing, ${count('removed')} removed)`);
    src.issues.forEach((i) => console.log(`  ! ${i}`));
    src.items.filter((i) => i.issues.length).forEach((i) => console.log(`  ${i.status.padEnd(8)} ${i.p} - ${i.issues.join('; ')}`));
  }
  console.log(s.ok ? 'OK: all collected data passed the checks' : 'PROBLEMS: some data was held back (see data/collected/report.json)');
}
