// Real accounts through Supabase: email one-time-code sign-in, and sync of the profile and Likes.
// Off unless public/js/config.js has a project URL and anon key; the site then works exactly as before.
//
// How it fits the existing code: a signed-in account becomes a profile in accounts.js whose id is
// "p-<auth user id>" and that is marked cloud:true. The usual localStorage keys act as a cache for that
// profile; this module pulls from Supabase on sign-in and page load, and pushes changes back.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import * as Accounts from './accounts.js';
import * as Likes from './likes.js';
import { profileIdFor, toRows, fromRows, likesFromRows, likesDiff } from './cloud-map.js';

const SDK = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm';
let sb = null, userId = null, applying = false, serverLikes = { ids: [], sel: [] };
let queue = Promise.resolve(), likesTimer = 0, prefsTimer = 0;

const cloudActive = () => { const p = Accounts.current(); return !!(p?.cloud && userId && p.id === profileIdFor(userId)); };
const must = ({ data, error }) => { if (error) throw error; return data; };
// Run server writes one at a time, so a quick like/unlike can never arrive out of order.
const serial = job => (queue = queue.then(job).catch(err => console.warn('[cloud] sync failed:', err?.message || err)));

async function pull() {
  const [profile, prefs, meas, likes, compare] = await Promise.all([
    sb.from('profiles').select('display_name').eq('id', userId).single(),
    sb.from('user_preferences').select('*').eq('user_id', userId).single(),
    sb.from('body_measurements').select('*').eq('user_id', userId).single(),
    sb.from('likes').select('product_id, created_at').eq('user_id', userId),
    sb.from('compare_selection').select('product_id, position').eq('user_id', userId)
  ].map(q => q.then(must)));
  return { displayName: profile.display_name, onboarding: fromRows(prefs, meas), likes: likesFromRows(likes, compare) };
}

// Put the server's copy into the browser without echoing it straight back to the server.
async function adopt(email) {
  const remote = await pull();
  applying = true;
  try {
    Accounts.adoptCloudProfile({ profileId: profileIdFor(userId), email, displayName: remote.displayName, onboarding: remote.onboarding });
    Likes.importState(remote.likes);
    serverLikes = { ids: Likes.list(), sel: Likes.selected() };
    // A brand-new account has no name yet: use the part of the email before the @ until they rename it.
    if (!remote.displayName) pushProfile();
  } finally { applying = false; }
}

function pushLikes() {
  const local = { ids: Likes.list(), sel: Likes.selected() };
  serial(async () => {
    const d = likesDiff(serverLikes, local);
    // Comparison rows reference likes, so clear them before likes are removed and re-add them after likes are added.
    if (d.compareChanged) must(await sb.from('compare_selection').delete().eq('user_id', userId));
    if (d.removeLikes.length) must(await sb.from('likes').delete().eq('user_id', userId).in('product_id', d.removeLikes));
    if (d.addLikes.length) must(await sb.from('likes').insert(d.addLikes.map(product_id => ({ user_id: userId, product_id }))));
    if (d.compareChanged && d.compare.length) must(await sb.from('compare_selection').insert(d.compare.map(r => ({ user_id: userId, ...r }))));
    serverLikes = local;
  });
}

function pushProfile() {
  const p = Accounts.current();
  if (!p) return;
  const rows = toRows(p.onboarding);
  serial(async () => {
    must(await sb.from('profiles').update({ display_name: p.displayName }).eq('id', userId));
    must(await sb.from('user_preferences').update(rows.preferences).eq('user_id', userId));
    must(await sb.from('body_measurements').update(rows.measurements).eq('user_id', userId));
  });
}

const later = (timer, fn) => { clearTimeout(timer); return setTimeout(fn, 500); };

const api = {
  async sendCode(email) {
    must(await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } }));
  },
  async verifyCode(email, token) {
    const { session } = must(await sb.auth.verifyOtp({ email, token, type: 'email' }));
    userId = session.user.id;
    await adopt(session.user.email);
  },
  async signOut() {
    userId = null;
    await sb.auth.signOut();
  },
  async deleteAccount() {
    await queue;
    must(await sb.rpc('delete_my_account'));
    userId = null;
    await sb.auth.signOut({ scope: 'local' });
  }
};

export async function start() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return false;
  let createClient;
  try { ({ createClient } = await import(SDK)); }
  catch { console.warn('[cloud] Could not load the Supabase library; email sign-in is unavailable.'); return false; }
  sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, storageKey: 'marinebuy:auth', detectSessionInUrl: false } });

  Likes.onChange(() => { if (!applying && cloudActive()) likesTimer = later(likesTimer, pushLikes); });
  Accounts.onSaved(() => { if (!applying && cloudActive()) prefsTimer = later(prefsTimer, pushProfile); });

  const { session } = must(await sb.auth.getSession());
  const p = Accounts.current();
  if (session) {
    userId = session.user.id;
    // Refresh from the server when this browser's active profile is this account (picks up changes from other devices).
    if (p?.cloud && p.id === profileIdFor(userId)) await adopt(session.user.email).catch(err => console.warn('[cloud] refresh failed:', err?.message));
  } else if (p?.cloud) {
    // Session expired or was revoked: don't keep showing a cloud profile as signed in.
    Accounts.signOut();
  }
  Accounts.setCloud(api);
  return true;
}
