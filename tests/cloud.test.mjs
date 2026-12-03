import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRows, fromRows, likesFromRows, likesDiff, profileIdFor } from '../public/js/cloud-map.js';

class MemoryStorage {
  #values = new Map();
  getItem(key) { return this.#values.get(key) ?? null; }
  setItem(key, value) { this.#values.set(key, String(value)); }
  removeItem(key) { this.#values.delete(key); }
}
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: new MemoryStorage() });
const Accounts = await import('../public/js/accounts.js');
const Likes = await import('../public/js/likes.js');

const onboarding = {
  step: 4, complete: true,
  data: {
    activities: ['coastal', 'racing'], activityOther: '',
    fit: { category: 'mens', usualSize: 'L', sizeSystem: 'US', referenceModel: 'Gill OS2' },
    measurements: { lengthUnit: 'cm', weightUnit: 'kg', unitsChosen: true, heightCm: 180.3, weightKg: 78, chestCm: null, waistCm: null, hipsCm: 101 },
    challenges: ['shoulders'], fitNotes: 'Long arms', priorities: ['price', 'weather'], preferredFit: 'layered'
  }
};

test('profile answers survive a round trip through the database rows', () => {
  const rows = toRows(onboarding);
  assert.equal(rows.preferences.fit_category, 'mens');
  assert.equal(rows.measurements.height_cm, 180.3);
  assert.equal(rows.measurements.chest_cm, null);
  assert.deepEqual(fromRows(rows.preferences, rows.measurements), onboarding);
});

test('empty server rows become a fresh onboarding', () => {
  const o = fromRows(null, null);
  assert.equal(o.step, 0); assert.equal(o.complete, false);
  assert.equal(o.data.measurements.lengthUnit, 'in');
  assert.deepEqual(o.data.priorities, []);
});

test('likes rows keep like order and comparison position', () => {
  const s = likesFromRows(
    [{ product_id: 'b', created_at: '2026-02-01' }, { product_id: 'a', created_at: '2026-01-01' }],
    [{ product_id: 'b', position: 1 }, { product_id: 'a', position: 0 }]);
  assert.deepEqual(s, { v: 1, ids: ['a', 'b'], sel: ['a', 'b'], selectionInitialized: true });
});

test('likesDiff sends only what changed', () => {
  const d = likesDiff({ ids: ['a', 'b'], sel: ['a'] }, { ids: ['b', 'c'], sel: ['b', 'c'] });
  assert.deepEqual(d.addLikes, ['c']);
  assert.deepEqual(d.removeLikes, ['a']);
  assert.equal(d.compareChanged, true);
  assert.deepEqual(d.compare, [{ product_id: 'b', position: 0 }, { product_id: 'c', position: 1 }]);
  assert.equal(likesDiff({ ids: ['a'], sel: ['a'] }, { ids: ['a'], sel: ['a'] }).compareChanged, false);
});

test('an email account becomes a cloud profile, hidden from the device picker, and sign-out ends it', async () => {
  const valid = () => true;
  Accounts.configure({ onScopeChange(id) { Likes.useScope(id); Likes.load(valid); } });
  let signedOut = 0, saves = 0;
  Accounts.setCloud({ signOut: async () => { signedOut++; } });
  Accounts.onSaved(() => saves++);
  Accounts.create('Device Dana');
  Accounts.signOut();

  const uid = '33333333-3333-4333-8333-333333333333';
  const p = Accounts.adoptCloudProfile({ profileId: profileIdFor(uid), email: 'sam@example.test', displayName: '', onboarding });
  assert.equal(p.id, `p-${uid}`);
  assert.equal(p.displayName, 'sam', 'falls back to the email name');
  assert.equal(Accounts.current().cloud, true);
  assert.equal(Accounts.current().onboarding.data.fit.referenceModel, 'Gill OS2');
  assert.ok(saves > 0);
  assert.deepEqual(Accounts.list().map(x => x.displayName), ['Device Dana']);

  // The cached profile survives a reload of the accounts module.
  const fresh = await import(`../public/js/accounts.js?reload=${Date.now()}`);
  assert.equal(fresh.current().email, 'sam@example.test');

  Accounts.signOut();
  assert.equal(signedOut, 1);
  assert.equal(Accounts.current(), null);
});
