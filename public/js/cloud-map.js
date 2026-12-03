// Pure conversions between the browser's profile/Likes shapes and the Supabase table rows.
// Kept free of network code so it can be unit-tested in Node (tests/cloud-map.test.mjs).

export const profileIdFor = userId => `p-${userId}`;
const num = v => (Number.isFinite(v) ? v : null);

/** Onboarding {step, complete, data} -> rows for user_preferences and body_measurements. */
export function toRows(onboarding) {
  const d = onboarding.data, m = d.measurements;
  return {
    preferences: {
      activities: d.activities, activity_other: d.activityOther,
      fit_category: d.fit.category, usual_size: d.fit.usualSize, size_system: d.fit.sizeSystem, reference_model: d.fit.referenceModel,
      challenges: d.challenges, fit_notes: d.fitNotes, priorities: d.priorities.slice(0, 3), preferred_fit: d.preferredFit,
      onboarding_step: onboarding.step, onboarding_complete: onboarding.complete
    },
    measurements: {
      length_unit: m.lengthUnit, weight_unit: m.weightUnit, units_chosen: m.unitsChosen === true,
      height_cm: num(m.heightCm), weight_kg: num(m.weightKg), chest_cm: num(m.chestCm), waist_cm: num(m.waistCm), hips_cm: num(m.hipsCm)
    }
  };
}

/** Rows from Supabase -> onboarding {step, complete, data}, in the exact shape accounts.js stores. */
export function fromRows(prefs = {}, meas = {}) {
  const p = prefs || {}, m = meas || {};
  return {
    step: Number.isInteger(p.onboarding_step) ? p.onboarding_step : 0,
    complete: p.onboarding_complete === true,
    data: {
      activities: p.activities || [], activityOther: p.activity_other || '',
      fit: { category: p.fit_category || '', usualSize: p.usual_size || '', sizeSystem: p.size_system || '', referenceModel: p.reference_model || '' },
      measurements: {
        lengthUnit: m.length_unit === 'cm' ? 'cm' : 'in', weightUnit: m.weight_unit === 'kg' ? 'kg' : 'lb', unitsChosen: m.units_chosen === true,
        heightCm: num(m.height_cm), weightKg: num(m.weight_kg), chestCm: num(m.chest_cm), waistCm: num(m.waist_cm), hipsCm: num(m.hips_cm)
      },
      challenges: p.challenges || [], fitNotes: p.fit_notes || '', priorities: p.priorities || [], preferredFit: p.preferred_fit || ''
    }
  };
}

/** likes + compare_selection rows -> the Likes module's {ids, sel} state. */
export function likesFromRows(likes = [], compare = []) {
  const ids = [...likes].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map(r => r.product_id);
  const sel = [...compare].sort((a, b) => a.position - b.position).map(r => r.product_id).filter(id => ids.includes(id));
  return { v: 1, ids, sel, selectionInitialized: sel.length > 0 };
}

/** What has to change on the server to make it match the browser's Likes state. */
export function likesDiff(server, local) {
  const have = new Set(server.ids), want = new Set(local.ids);
  return {
    addLikes: local.ids.filter(id => !have.has(id)),
    removeLikes: server.ids.filter(id => !want.has(id)),
    compareChanged: server.sel.join() !== local.sel.join(),
    compare: local.sel.map((product_id, position) => ({ product_id, position }))
  };
}
