// On-device AI chat engine (public/js/chat-engine.js). Run: npm run test:chat
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reply, understand, newProfile, profileFromAccount, sizeFor } from '../public/js/chat-engine.js';

// Products and prices are frozen copies of the 2026-12-05 catalog (tests/fixtures/chat-*.json), so the weekly
// collector's new prices or products never break these tests. Size charts are curated, so the live file is used.
const J = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url)));
const products = J('./fixtures/chat-products.json'), offers = J('./fixtures/chat-offers.json'), sizeCharts = J('../data/size-charts.json');
const pick = (...re) => re.map((r) => products.find((p) => r.test(p.name)));
const list = pick(/^Black OFS800/, /^Mens Anthracite CST500/, /^Mens Black INS100/);
const ask = (msg, prof = newProfile(), L = list) => reply(msg, prof, { products: L, catalog: products, offers, sizeCharts });

test('understands real sentences: sailing type, place, budget, cut, body', () => {
  const { profile } = understand('I’m looking for a jacket for coastal cruising in the Bay Area, under $600. Womens.');
  assert.equal(profile.sailing, 'Coastal'); assert.equal(profile.bayArea, true); assert.equal(profile.budget, 600); assert.equal(profile.cut, 'womens');
  assert.equal(understand('ocean passages').profile.sailing, 'Offshore');
  assert.equal(understand('My daughter races Lasers on weekends').profile.sailing, 'Inshore');
  const b = understand('my chest is 40 inches, hips 42, I am 6\'3 and 200 lb').profile.body;
  assert.equal(Math.round(b.chestCm), 102); assert.equal(Math.round(b.hipsCm), 107); assert.equal(Math.round(b.heightCm), 191); assert.equal(Math.round(b.weightKg), 91);
  assert.ok(understand('i have big hip').profile.bodyAreas.includes('hips'));
});

test('recommends from the shortlist, and from the catalog when nothing on the list fits', () => {
  assert.match(ask('I sail offshore, which fits me best?').text, /best match on your list is the Black OFS800/);
  assert.match(ask('Day sailing on a lake, under $300').text, /Black INS100/);
  const r = ask('Coastal cruising in the Bay Area, under $600, womens', newProfile(), pick(/^Black OFS800/, /^Flame Red OFS800/));
  assert.match(r.text, /nothing on your list is a great fit/); assert.match(r.text, /Womens .*CST500/); assert.match(r.text, /Bay sailing tip/);
});

test('sizes come from the recorded Zhik chart, by chest; hips are flagged as not on the chart', () => {
  const ofs = list[0];
  assert.equal(sizeFor(ofs, { ...newProfile(), body: { ...newProfile().body, chestCm: 102 } }, sizeCharts).size, 'M');
  assert.equal(sizeFor(ofs, newProfile(), sizeCharts).missing, 'chest');
  const r = ask('my chest is 36 inches and I have big hips');
  assert.match(r.text, /size XS/); assert.match(r.text, /chest only, not hips/);
  assert.match(ask('what size should I get?').text, /sizes jackets by chest/);
});

test('the saved onboarding profile seeds the chat', () => {
  const p = profileFromAccount({ activities: ['offshore'], fit: { category: 'mens' }, measurements: { lengthUnit: 'in', chestCm: 107 }, priorities: ['weather'] });
  assert.equal(p.sailing, 'Offshore'); assert.equal(p.cut, 'mens'); assert.equal(p.body.chestCm, 107);
  const r = ask('Which one fits me best?', p);
  assert.match(r.text, /Black OFS800/); assert.match(r.text, /Your size: L/);
});

test('never invents: prices are dated, missing charts said plainly, empty list handled', () => {
  const p = ask('which is cheapest?'); assert.match(p.text, /\$194\.99/); assert.match(p.text, /not live prices/);
  const youth = pick(/^Youth INS300 .* - Black/)[0];
  assert.match(sizeFor(youth, { ...newProfile(), body: { ...newProfile().body, chestCm: 80 } }, sizeCharts).missing, /No official size chart/);
  assert.match(ask('hello').text, /Where and how do you sail/);
  assert.ok(ask('hi there, I sail offshore', newProfile(), []).text.length > 0);
});
