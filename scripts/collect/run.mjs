// Collector pipeline. Run: npm run collect
// For each source: read → check → compare with the last good copy → publish or keep last good → report.
// It only ever edits offers.json rows tagged "via": "auto:<source id>"; hand-written content is never touched.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRecord, compareToLastGood, daysBetween, RULES } from './checks.mjs';
import * as zhik from './readers/zhik-graphql.mjs';

export const READERS = { 'zhik-graphql': zhik };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Pure decision step: given what the reader returned (or the error it threw) and the last good copy, decide what to keep.
export function processSource(source, fetched, prev, today, rules = RULES) {
  const lastGood = prev?.items || {};
  const items = { ...lastGood }, report = [];
  if (fetched instanceof Error) {
    return { store: prev ?? { source: source.id, items: {} }, report: { id: source.id, status: 'failed', issues: [`Could not read source: ${fetched.message}. Kept last good data.`], items: [] } };
  }
  for (const t of source.items) {
    const rec = fetched.find((x) => x.p === t.p), old = lastGood[t.p];
    if (!rec || rec.missing) {
      const since = old?.missingSince || today, days = daysBetween(since, today);
      if (old) items[t.p] = { ...old, missingSince: since };
      report.push({ p: t.p, status: 'missing', flag: !old || days >= rules.missingFlagDays, issues: [`Not found in the feed${old ? ` since ${since} (${days} days); kept last good data` : ''}`] });
      continue;
    }
    const r = { ...rec, checked: today };
    const errs = checkRecord(r, t, rules);
    if (errs.length) { report.push({ p: t.p, status: 'rejected', flag: true, issues: [...errs, 'Kept last good data.'] }); continue; }
    const why = compareToLastGood(old, r, rules);
    if (why.length) { report.push({ p: t.p, status: 'held', flag: true, issues: [...why, 'Kept last good data.'] }); continue; }
    items[t.p] = r;
    report.push({ p: t.p, status: 'ok', flag: false, issues: [] });
  }
  const flagged = report.some((x) => x.flag);
  return { store: { source: source.id, items }, report: { id: source.id, status: flagged ? 'problems' : 'ok', issues: [], items: report } };
}

// Copies accepted data into the robot-owned offer rows only.
export function applyOffers(offers, store, source) {
  let changed = false;
  const out = offers.map((o) => {
    const r = store.items[o.p];
    if (o.via !== `auto:${source.id}` || !r || r.missingSince) return o;
    const next = { ...o, price: r.price, regularPrice: r.regularPrice, currency: r.currency, chk: r.checked, link: `Read automatically from the ${source.retailer} data feed on ${r.checked}` };
    if (JSON.stringify(next) !== JSON.stringify(o)) changed = true;
    return next;
  });
  return { offers: out, changed };
}

const readJson = (f, fallback) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : fallback);
// Write to a draft file first, then swap it in, so a crash never leaves a half-written file.
const writeJson = (f, data) => { const tmp = `${f}.draft`; writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`); renameSync(tmp, f); };

// The read date is the local calendar day (the weekly GitHub job sets TZ=America/Los_Angeles).
export const localDate = (d = new Date()) => d.toLocaleDateString('en-CA');

export async function main({ dir = root, today = localDate(), readers = READERS } = {}) {
  const sources = readJson(path.join(dir, 'scripts/collect/sources.json'), []);
  const collected = path.join(dir, 'data/collected');
  mkdirSync(collected, { recursive: true });
  const offersFile = path.join(dir, 'data/offers.json');
  let offers = readJson(offersFile, []), offersChanged = false;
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
    writeJson(file, store);
    const applied = applyOffers(offers, store, source);
    offers = applied.offers; offersChanged ||= applied.changed;
    reports.push(report);
  }
  if (offersChanged) writeJson(offersFile, offers);
  const ok = reports.every((r) => r.status === 'ok');
  const summary = { ranAt: new Date().toISOString(), ok, sources: reports };
  writeJson(path.join(collected, 'report.json'), summary);
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await main();
  for (const src of s.sources) {
    console.log(`${src.id}: ${src.status}`);
    src.issues.forEach((i) => console.log(`  ! ${i}`));
    src.items.forEach((i) => console.log(`  ${i.status.padEnd(8)} ${i.p}${i.issues.length ? ' - ' + i.issues.join('; ') : ''}`));
  }
  console.log(s.ok ? 'OK: all collected data passed the checks' : 'PROBLEMS: some data was held back (see data/collected/report.json)');
}
