// Offline tests for the product collector: reader, quality checks, "keep last good copy", and offer updates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from '../scripts/collect/readers/zhik-graphql.mjs';
import { checkRecord, compareToLastGood } from '../scripts/collect/checks.mjs';
import { processSource, applyOffers, main } from '../scripts/collect/run.mjs';
import { fetchJson } from '../scripts/collect/http.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/zhik-graphql.json', import.meta.url)));
const [source] = JSON.parse(readFileSync(new URL('../scripts/collect/sources.json', import.meta.url)));
const target = source.items[0];
const good = () => ({ ...parse(fixture, source)[0], checked: '2026-12-05' });
const DAY = '2026-12-05';

test('Zhik reader turns the saved feed answer into a tidy record', () => {
  const [r] = parse(fixture, source);
  assert.equal(r.p, 'zhik-ofs600'); assert.equal(r.sku, 'JKT-0600-M-FRD'); assert.equal(r.currency, 'USD');
  assert.ok(r.price > 0 && r.regularPrice >= r.price);
  assert.ok(Object.keys(r.sizes).length >= 5); assert.ok(r.images.every((u) => /^https:\/\/zhik\.com\/.+\.jpg$/.test(u)));
});

test('Zhik reader refuses an answer with an unexpected shape and reports missing jackets', () => {
  assert.throws(() => parse({ data: {} }, source), /unexpected shape/);
  assert.throws(() => parse({ errors: [{ message: 'boom' }] }, source), /boom/);
  assert.deepEqual(parse({ data: { products: { items: [] } } }, source), [{ p: 'zhik-ofs600', missing: true }]);
});

test('basic checks pass good data and catch missing, wrong or impossible values', () => {
  assert.deepEqual(checkRecord(good(), target), []);
  assert.match(checkRecord({ ...good(), price: null }, target).join(), /missing price/);
  assert.match(checkRecord({ ...good(), sku: 'JKT-0700-M-BLK' }, target).join(), /wrong jacket/);
  assert.match(checkRecord({ ...good(), currency: 'AUD' }, target).join(), /expected USD/);
  assert.match(checkRecord({ ...good(), price: 5, regularPrice: 5 }, target).join(), /outside/);
  assert.match(checkRecord({ ...good(), price: 400, regularPrice: 339.99 }, target).join(), /above regular price/);
  assert.match(checkRecord({ ...good(), url: 'http://zhik.com/x' }, target).join(), /https/);
});

test('"looks weird" checks hold big jumps but allow a normal sale', () => {
  const prev = { price: 339.99, regularPrice: 339.99 };
  assert.deepEqual(compareToLastGood(prev, { price: 237.99, regularPrice: 339.99 }), [], 'sale: regular price unchanged');
  assert.match(compareToLastGood(prev, { price: 611.98, regularPrice: 611.98 }).join(), /jumped/, '80% jump');
  assert.match(compareToLastGood({ price: 237.99, regularPrice: 339.99 }, { price: 99, regularPrice: 120 }).join(), /regular price jumped/);
  assert.deepEqual(compareToLastGood(null, good()), [], 'first run has nothing to compare with');
});

test('a failed read keeps the last good copy and is flagged', () => {
  const prev = { source: 'zhik', items: { 'zhik-ofs600': good() } };
  const { store, report } = processSource(source, new Error('HTTP 503'), prev, DAY);
  assert.equal(store, prev); assert.equal(report.status, 'failed'); assert.match(report.issues[0], /Kept last good/);
});

test('held or rejected records keep the last good copy; good records replace it', () => {
  const prev = { source: 'zhik', items: { 'zhik-ofs600': { ...good(), checked: '2026-11-28' } } };
  const jumped = processSource(source, [{ ...good(), price: 611.98, regularPrice: 611.98 }], prev, DAY);
  assert.equal(jumped.store.items['zhik-ofs600'].checked, '2026-11-28'); assert.equal(jumped.report.items[0].status, 'held'); assert.equal(jumped.report.status, 'problems');
  const broken = processSource(source, [{ ...good(), price: null }], prev, DAY);
  assert.equal(broken.store.items['zhik-ofs600'].price, 339.99); assert.equal(broken.report.items[0].status, 'rejected');
  const fresh = processSource(source, [good()], prev, DAY);
  assert.equal(fresh.store.items['zhik-ofs600'].checked, DAY); assert.equal(fresh.report.status, 'ok');
});

test('a jacket missing from the feed keeps its data and is flagged after 14 days', () => {
  const prev = { source: 'zhik', items: { 'zhik-ofs600': { ...good(), checked: '2026-11-01' } } };
  const soon = processSource(source, [{ p: 'zhik-ofs600', missing: true }], prev, DAY);
  assert.equal(soon.report.status, 'ok'); assert.equal(soon.store.items['zhik-ofs600'].missingSince, DAY);
  const later = processSource(source, [{ p: 'zhik-ofs600', missing: true }], soon.store, '2026-12-20');
  assert.equal(later.report.status, 'problems'); assert.equal(later.store.items['zhik-ofs600'].missingSince, DAY);
});

test('offer updates touch only rows the robot owns', () => {
  const offers = [
    { p: 'zhik-ofs600', ret: 'Zhik US', price: null, chk: null, url: target.url, link: 'x', via: 'auto:zhik' },
    { p: 'zhik-ofs600', ret: 'Hand-checked shop', price: 300, chk: '2026-10-15', url: 'https://example.com', link: 'Page loaded' },
    { p: 'gill-os2', ret: 'Gill', price: 395, chk: '2026-10-15', url: 'https://gill.example', link: 'Page loaded' },
  ];
  const { offers: out, changed } = applyOffers(offers, { items: { 'zhik-ofs600': good() } }, source);
  assert.equal(changed, true);
  assert.equal(out[0].price, 339.99); assert.equal(out[0].chk, DAY); assert.equal(out[0].currency, 'USD');
  assert.deepEqual(out.slice(1), offers.slice(1));
  assert.equal(applyOffers(out, { items: { 'zhik-ofs600': good() } }, source).changed, false);
});

test('full run: publishes good data, then keeps it when the source breaks', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'collect-'));
  mkdirSync(path.join(dir, 'scripts/collect'), { recursive: true }); mkdirSync(path.join(dir, 'data'));
  writeFileSync(path.join(dir, 'scripts/collect/sources.json'), JSON.stringify([source]));
  writeFileSync(path.join(dir, 'data/offers.json'), JSON.stringify([{ p: 'zhik-ofs600', ret: 'Zhik US', price: null, chk: null, url: target.url, link: 'x', via: 'auto:zhik' }]));
  const ok = await main({ dir, today: DAY, readers: { 'zhik-graphql': { read: async () => parse(fixture, source) } } });
  assert.equal(ok.ok, true);
  const offers1 = readFileSync(path.join(dir, 'data/offers.json'), 'utf8');
  assert.equal(JSON.parse(offers1)[0].price, 339.99);
  const bad = await main({ dir, today: '2026-12-12', readers: { 'zhik-graphql': { read: async () => { throw new Error('site down'); } } } });
  assert.equal(bad.ok, false); assert.match(bad.sources[0].issues[0], /site down/);
  assert.equal(readFileSync(path.join(dir, 'data/offers.json'), 'utf8'), offers1, 'offers unchanged after a failed run');
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'data/collected/zhik.json'), 'utf8')).items['zhik-ofs600'].checked, DAY);
});

test('web requests retry server errors but not permanent errors', async () => {
  let calls = 0;
  const flaky = async () => (++calls < 3 ? { ok: false, status: 503 } : { ok: true, status: 200, json: async () => ({ fine: true }) });
  assert.deepEqual(await fetchJson('https://x.test/', {}, { fetchImpl: flaky, pauseMs: 1 }), { fine: true }); assert.equal(calls, 3);
  calls = 0;
  const gone = async () => { calls++; return { ok: false, status: 404 }; };
  await assert.rejects(fetchJson('https://x.test/', {}, { fetchImpl: gone, pauseMs: 1 }), /404/); assert.equal(calls, 1);
});
