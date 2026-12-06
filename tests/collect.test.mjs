// Offline tests for the product collector: reader, quality checks, "keep last good copy", and site rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, read } from '../scripts/collect/readers/zhik-graphql.mjs';
import { checkRecord, compareToLastGood } from '../scripts/collect/checks.mjs';
import { normalizeSpec } from '../scripts/collect/normalize.mjs';
import { processSource, toSiteRows, mergeRows, tierOf, viewOf, main } from '../scripts/collect/run.mjs';
import { fetchJson } from '../scripts/collect/http.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/zhik-graphql.json', import.meta.url)));
const [source] = JSON.parse(readFileSync(new URL('../scripts/collect/sources.json', import.meta.url)));
const DAY = '2026-12-05';
const all = () => parse(fixture, source);
const ofs600 = () => ({ ...all().find((r) => r.sku === 'JKT-0600-M-FRD'), checked: DAY });
const storeOf = (recs, checked = DAY) => ({ source: 'zhik', items: Object.fromEntries(recs.map((r) => [r.p, { ...r, checked }])) });

test('Zhik reader turns the saved category answer into tidy records', () => {
  const recs = all();
  assert.equal(recs.length, fixture.data.products.total_count);
  assert.equal(new Set(recs.map((r) => r.p)).size, recs.length, 'ids are unique');
  const r = ofs600();
  assert.equal(r.p, 'zhik-jkt-0600-m-frd'); assert.equal(r.currency, 'USD'); assert.equal(r.url, 'https://zhik.com/us/mens-ofs600-offshore-cruising-jacket-flame-red.html');
  assert.ok(r.price > 0 && r.regularPrice >= r.price);
});

test('normalization: standard units and terms, only from what the brand states', () => {
  assert.deepEqual(ofs600().spec, { wp: '15K (unit not stated)', br: '15K (method not stated)', con: '2-layer, lined, sealed seams',
    hood: 'high-visibility', collar: 'fleece-lined, medium height', fit: 'room for layers' });
  // mm only where the brand writes mm; RET and MVTR are kept apart; the feature list is trusted before the text.
  assert.deepEqual(normalizeSpec({ features: ['Extreme Waterproofness 24,000 mm H20', 'Unrivalled Breathability RET <5 m2pa/w', '3-Layer Fabric', 'Fully Seam Sealed', 'eVent® Bi-Component Membrane'], text: 'A 2-layer shell.' }),
    { wp: '24,000 mm', br: 'RET <5', con: '3-layer, fully sealed seams', shell: 'eVent membrane' });
  assert.equal(normalizeSpec({ features: ['Ultimate Breathability 15,000 MVTR'] }).br, 'MVTR 15,000 (unit not stated)');
  assert.equal(normalizeSpec({ text: 'Rated RET 6 and 20,000 g/m2/24h MVTR.' }).br, 'RET 6; MVTR 20,000 g/m²/24h');
  // Attributes are read next to the part they describe, from a fixed list of terms.
  assert.deepEqual(normalizeSpec({ text: 'The high fleece-lined collar, neoprene inner cuffs, and stowable hood with 3-point adjustment. Articulated fit for easy layering.' }),
    { collar: 'fleece-lined, high', cuffs: 'neoprene, inner cuffs', hood: 'stowable, 3-point adjustment', fit: 'articulated, room for layers' });
  assert.deepEqual(normalizeSpec({ text: 'Engineered cuffs and adjustable hem.' }), {}, 'the hem is adjustable, not the cuffs');
  assert.equal(normalizeSpec({ text: 'Built from 2-layer and 3-layer panels.' }).con, undefined, 'conflicting layer counts are left out');
  assert.deepEqual(normalizeSpec({ text: 'Jacket weight: 0.65 kg (size M).' }).weight, { value: 650, unit: 'g', basis: 'brand stated' });
  assert.equal(normalizeSpec({ text: 'Dramatic weight reductions.' }).weight, undefined);
  assert.deepEqual(normalizeSpec({ features: ['Waterproof', 'Breathable', 'Lightweight'] }), {}, 'claims without a figure or category stay "Not provided"');
  assert.ok(all().every((r) => !('weight' in r.spec)), 'Zhik publishes no weights');
});

test('Zhik reader refuses an answer with an unexpected shape', () => {
  assert.throws(() => parse({ data: {} }, source), /unexpected shape/);
  assert.throws(() => parse({ errors: [{ message: 'boom' }] }, source), /boom/);
});

test('Zhik reader follows page numbers until it has every page', async () => {
  const page = (n, items) => ({ data: { products: { total_count: 3, page_info: { current_page: n, total_pages: 2 }, items } } });
  const items = fixture.data.products.items;
  const pages = { 1: page(1, items.slice(0, 2)), 2: page(2, items.slice(2, 3)) };
  const fetchImpl = async (_u, init) => ({ ok: true, status: 200, json: async () => pages[JSON.parse(init.body).variables.page] });
  assert.equal((await read(source, { fetchImpl })).length, 3);
});

test('basic checks pass good data and catch missing or impossible values', () => {
  assert.deepEqual(checkRecord(ofs600()), []);
  assert.match(checkRecord({ ...ofs600(), price: null }).join(), /missing price/);
  assert.match(checkRecord({ ...ofs600(), sku: '' }).join(), /missing product code/);
  assert.match(checkRecord({ ...ofs600(), currency: 'AUD' }).join(), /expected USD/);
  assert.match(checkRecord({ ...ofs600(), price: 5, regularPrice: 5 }).join(), /outside/);
  assert.match(checkRecord({ ...ofs600(), price: 400, regularPrice: 339.99 }).join(), /above regular price/);
});

test('"looks weird" checks hold big jumps but allow a normal sale', () => {
  const prev = { price: 339.99, regularPrice: 339.99 };
  assert.deepEqual(compareToLastGood(prev, { price: 237.99, regularPrice: 339.99 }), [], 'sale: regular price unchanged');
  assert.match(compareToLastGood(prev, { price: 611.98, regularPrice: 611.98 }).join(), /jumped/);
  assert.deepEqual(compareToLastGood(null, ofs600()), [], 'new jacket has nothing to compare with');
});

test('first run adds every jacket that passes', () => {
  const { store, report } = processSource(source, all(), null, DAY);
  assert.equal(Object.keys(store.items).length, all().length); assert.equal(report.status, 'ok');
  assert.ok(report.items.every((i) => i.status === 'new'));
});

test('a failed read, or a feed that suddenly shrinks, keeps the whole last good list', () => {
  const prev = storeOf(all(), '2026-11-28');
  const down = processSource(source, new Error('HTTP 503'), prev, DAY);
  assert.equal(down.store, prev); assert.equal(down.report.status, 'failed'); assert.match(down.report.issues[0], /Kept last good/);
  const shrunk = processSource(source, all().slice(0, 12), prev, DAY);
  assert.equal(shrunk.store, prev); assert.equal(shrunk.report.status, 'failed'); assert.match(shrunk.report.issues[0], /only 12 jackets/);
  const empty = processSource(source, [], null, DAY);
  assert.equal(empty.report.status, 'failed', 'an empty first answer is never published');
});

test('a held or rejected jacket keeps its last good data; a bad new jacket is not added', () => {
  const prev = storeOf(all(), '2026-11-28');
  const recs = all().map((r) => (r.sku === 'JKT-0600-M-FRD' ? { ...r, price: 611.98, regularPrice: 611.98 } : r));
  const held = processSource(source, recs, prev, DAY);
  assert.equal(held.store.items['zhik-jkt-0600-m-frd'].checked, '2026-11-28'); assert.equal(held.report.status, 'problems');
  const bad = processSource(source, [...all(), { ...ofs600(), p: 'zhik-new', sku: 'NEW', price: null }], prev, DAY);
  assert.equal(bad.store.items['zhik-new'], undefined); assert.equal(bad.report.items.find((i) => i.p === 'zhik-new').status, 'rejected');
});

test('a jacket gone from the feed is kept for 14 days, then removed as discontinued', () => {
  const prev = storeOf(all(), '2026-11-28'), rest = all().filter((r) => r.sku !== 'JKT-0600-M-FRD');
  const soon = processSource(source, rest, prev, DAY);
  assert.equal(soon.store.items['zhik-jkt-0600-m-frd'].missingSince, DAY); assert.equal(soon.report.status, 'ok');
  const later = processSource(source, rest, soon.store, '2026-12-19');
  assert.equal(later.store.items['zhik-jkt-0600-m-frd'], undefined);
  assert.equal(later.report.items.find((i) => i.p === 'zhik-jkt-0600-m-frd').status, 'removed');
});

test('site rows: range names give the intended use; rows are tagged as automatic', () => {
  assert.equal(tierOf('Mens OFS600 Offshore Cruising Jacket - Black'), 'Offshore');
  assert.equal(tierOf('Mens Flame Red CST500 Jacket'), 'Coastal');
  assert.equal(tierOf('Mens Black INS100 Jacket'), 'Inshore');
  assert.equal(tierOf('All Weather Coat'), 'Not stated');
  const { products, offers } = toSiteRows(storeOf([ofs600()]), source);
  assert.deepEqual(products[0], { id: 'zhik-jkt-0600-m-frd', brand: 'Zhik', name: ofs600().name, tier: 'Offshore', use: 'Offshore sailing', specSrc: ofs600().url, spec: ofs600().spec, sku: 'JKT-0600-M-FRD', via: 'auto:zhik' });
  assert.equal(offers[0].price, ofs600().price); assert.equal(offers[0].chk, DAY); assert.equal(offers[0].via, 'auto:zhik');
});

test('merging replaces only this source\'s rows; hand-written rows are untouched', () => {
  const hand = { id: 'gill-os2', brand: 'Gill' }, oldAuto = { id: 'zhik-old', via: 'auto:zhik' }, other = { id: 'x', via: 'auto:other' };
  assert.deepEqual(mergeRows([hand, oldAuto, other], [{ id: 'zhik-new', via: 'auto:zhik' }], source), [hand, other, { id: 'zhik-new', via: 'auto:zhik' }]);
});

test('full run: publishes the range, then keeps it when the source breaks', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'collect-'));
  mkdirSync(path.join(dir, 'scripts/collect'), { recursive: true }); mkdirSync(path.join(dir, 'data'));
  writeFileSync(path.join(dir, 'scripts/collect/sources.json'), JSON.stringify([source]));
  const hand = { id: 'hand-1', brand: 'Gill', name: 'Hand added' };
  writeFileSync(path.join(dir, 'data/products.json'), JSON.stringify([hand]));
  const ok = await main({ dir, today: DAY, readers: { 'zhik-graphql': { read: async () => all() } } });
  assert.equal(ok.ok, true);
  const products1 = readFileSync(path.join(dir, 'data/products.json'), 'utf8'), offers1 = readFileSync(path.join(dir, 'data/offers.json'), 'utf8');
  assert.equal(JSON.parse(products1).length, all().length + 1); assert.deepEqual(JSON.parse(products1)[0], hand);
  assert.equal(JSON.parse(offers1).length, all().length);
  assert.ok(JSON.parse(readFileSync(path.join(dir, 'data/images.json'), 'utf8')).length >= all().length, 'photos written too');
  const bad = await main({ dir, today: '2026-12-12', readers: { 'zhik-graphql': { read: async () => { throw new Error('site down'); } } } });
  assert.equal(bad.ok, false); assert.match(bad.sources[0].issues[0], /site down/);
  assert.equal(readFileSync(path.join(dir, 'data/products.json'), 'utf8'), products1, 'products unchanged after a failed run');
  assert.equal(readFileSync(path.join(dir, 'data/offers.json'), 'utf8'), offers1, 'offers unchanged after a failed run');
});

test('web requests retry server errors but not permanent errors', async () => {
  let calls = 0;
  const flaky = async () => (++calls < 3 ? { ok: false, status: 503 } : { ok: true, status: 200, json: async () => ({ fine: true }) });
  assert.deepEqual(await fetchJson('https://x.test/', {}, { fetchImpl: flaky, pauseMs: 1 }), { fine: true }); assert.equal(calls, 3);
  calls = 0;
  const gone = async () => { calls++; return { ok: false, status: 404 }; };
  await assert.rejects(fetchJson('https://x.test/', {}, { fetchImpl: gone, pauseMs: 1 }), /404/); assert.equal(calls, 1);
});

test('photos: brand order, switched-off photos skipped, at most 6, alt text from the brand', () => {
  const raw = structuredClone(fixture), it = raw.data.products.items[0];
  it.media_gallery = [
    { url: 'https://zhik.com/b.jpg?x=1', label: 'Rear view', position: 2, disabled: false },
    { url: 'https://zhik.com/a.jpg', label: 'Front view', position: 1, disabled: false },
    { url: 'https://zhik.com/off.jpg', label: 'Hidden', position: 0, disabled: true },
    { url: 'http://zhik.com/insecure.jpg', label: 'Not https', position: 3, disabled: false },
    ...Array.from({ length: 8 }, (_, k) => ({ url: `https://zhik.com/${k}.jpg`, label: '', position: 10 + k, disabled: false })),
  ];
  const imgs = parse(raw, source)[0].images;
  assert.equal(imgs.length, 6); assert.deepEqual(imgs.slice(0, 2), [{ url: 'https://zhik.com/a.jpg', alt: 'Front view' }, { url: 'https://zhik.com/b.jpg', alt: 'Rear view' }]);
  assert.equal(imgs[2].alt, it.name, 'missing description falls back to the jacket name');
});

test('photo rows are links to the brand site, rights unconfirmed, with a sensible view', () => {
  assert.equal(viewOf('Rear view of jacket'), 'back'); assert.equal(viewOf('Side view'), 'side');
  assert.equal(viewOf('Close-up of zip'), 'detail'); assert.equal(viewOf('Anything', 0), 'front'); assert.equal(viewOf('Anything', 3), 'detail');
  const { images } = toSiteRows(storeOf([ofs600()]), source);
  assert.ok(images.length >= 1 && images.length <= 6);
  assert.ok(images.every((i) => i.p === 'zhik-jkt-0600-m-frd' && /^https:\/\//.test(i.file) && i.rights === 'unconfirmed' && i.via === 'auto:zhik' && i.alt));
  assert.equal(images[0].view, 'front'); assert.equal(new Set(images.map((i) => i.id)).size, images.length);
});
