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

// The email link returns as  <page>#access_token=...&refresh_token=...  (or  #error=...&error_description=...).
// Grab it before the site's #/ router sees it, and take it out of the address bar and history right away.
// This runs when the module is first evaluated, i.e. before app.js renders anything.
const linkResult = (() => {
  const h = globalThis.location?.hash || '';
  if (!/^#(access_token|error)=|[#&](access_token|error_description)=/.test(h)) return null;
  const q = new URLSearchParams(h.slice(1));
  history.replaceState(null, '', location.pathname + location.search + '#/account');
  return { access_token: q.get('access_token'), refresh_token: q.get('refresh_token'), error: q.get('error_description') || q.get('error') };
})();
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

// Where the email link sends people back: this page without the hash, e.g. http://localhost:3017 or
// https://<user>.github.io/MarineBuy
const returnUrl = () => location.origin + location.pathname.replace(/\/$/, '');

const later = (timer, fn) => { clearTimeout(timer); return setTimeout(fn, 500); };

const api = {
  async sendCode(email) {
    // Supabase's free mailer sends its default emails, which contain a sign-in link rather than a code.
    // The link returns here (#access_token=...) and start() finishes the sign-in. This address must be listed under
    // Authentication -> URL Configuration -> Redirect URLs.
    must(await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: returnUrl() } }));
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
  // Implicit flow: the email link carries the session itself, so it works in any browser or device
  // (unlike PKCE, which only works in the browser that asked for the link). We read it ourselves (linkResult).
  sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, storageKey: 'marinebuy:auth', flowType: 'implicit', detectSessionInUrl: false } });

  Likes.onChange(() => { if (!applying && cloudActive()) likesTimer = later(likesTimer, pushLikes); });
  Accounts.onSaved(() => { if (!applying && cloudActive()) prefsTimer = later(prefsTimer, pushProfile); });

  let session = null, linkError = linkResult?.error || '';
  if (linkResult?.access_token && linkResult.refresh_token) {
    // setSession verifies the token with Supabase before trusting it.
    try { ({ session } = must(await sb.auth.setSession({ access_token: linkResult.access_token, refresh_token: linkResult.refresh_token }))); }
    catch (err) { linkError = err?.message || 'invalid link'; }
  }
  if (!session && !linkError) ({ session } = await sb.auth.getSession().then(must).catch(() => ({ session: null })));
  const p = Accounts.current();
  Accounts.setCloud(api);
  if (session) {
    userId = session.user.id;
    if (p?.cloud && p.id === profileIdFor(userId)) {
      // Refresh from the server (picks up changes made on other devices).
      await adopt(session.user.email).catch(err => console.warn('[cloud] refresh failed:', err?.message));
    } else {
      // Just arrived from the email link (or a session exists without a local profile): sign in to the account.
      try { await adopt(session.user.email); Accounts.finishEmailSignIn(); }
      catch (err) { console.warn('[cloud] sign-in failed:', err?.message); Accounts.emailSignInFailed('Signed in, but we could not load your account. Refresh to try again.'); }
    }
  } else if (linkResult || linkError) {
    console.warn('[cloud] sign-in link failed:', linkError);
    Accounts.emailSignInFailed(`That sign-in link didn't work (${String(linkError).slice(0, 120)}). Links work once and expire; enter your email to get a new one.`);
  } else if (p?.cloud) {
    // Session expired or was revoked: don't keep showing a cloud profile as signed in.
    Accounts.signOut();
  }
  return true;
}
