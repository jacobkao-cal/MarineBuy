// Automatic quality checks shared by every collector source.
// checkRecord: is this one record complete and sensible?  compareToLastGood: does it look weird next to what we had?
// maxDrop: reject the whole run if the feed returns fewer than half the jackets we had (the site probably broke).
// missingDays: a jacket gone from the feed this many days is treated as discontinued and removed.
export const RULES = { minPrice: 30, maxPrice: 2000, maxJump: 0.4, maxDrop: 0.5, missingDays: 14, currency: 'USD' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const num = (x) => typeof x === 'number' && Number.isFinite(x);

// Returns a list of problems (empty list = record passes).
export function checkRecord(r, target, rules = RULES) {
  const errs = [];
  if (!r.name) errs.push('missing name');
  if (!r.sku) errs.push('missing product code');
  if (!num(r.price)) errs.push('missing price');
  if (!num(r.regularPrice)) errs.push('missing regular price');
  if (r.currency !== rules.currency) errs.push(`currency is ${r.currency ?? 'missing'}, expected ${rules.currency}`);
  if (!/^https:\/\//.test(r.url || '')) errs.push('link missing or not https');
  if (!DATE.test(r.checked || '')) errs.push('missing read date');
  if (target?.sku && r.sku !== target.sku) errs.push(`product code is ${r.sku}, expected ${target.sku} (wrong jacket)`);
  for (const [k, v] of [['price', r.price], ['regular price', r.regularPrice]]) {
    if (num(v) && (v < rules.minPrice || v > rules.maxPrice)) errs.push(`${k} $${v} is outside $${rules.minPrice}-$${rules.maxPrice}`);
  }
  if (num(r.price) && num(r.regularPrice) && r.price > r.regularPrice) errs.push(`sale price $${r.price} is above regular price $${r.regularPrice}`);
  return errs;
}

const jump = (a, b) => Math.abs(b - a) / a;

// Compares a passing record with the last good one. Returns a list of reasons to hold it back.
// A normal sale (regular price unchanged, only the current price moves) is allowed.
export function compareToLastGood(prev, r, rules = RULES) {
  if (!prev) return [];
  const why = [];
  if (num(prev.regularPrice) && jump(prev.regularPrice, r.regularPrice) > rules.maxJump) why.push(`regular price jumped from $${prev.regularPrice} to $${r.regularPrice} (more than ${rules.maxJump * 100}%)`);
  const sale = r.regularPrice === prev.regularPrice;
  if (!sale && num(prev.price) && jump(prev.price, r.price) > rules.maxJump) why.push(`price jumped from $${prev.price} to $${r.price} (more than ${rules.maxJump * 100}%)`);
  return why;
}

export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
