// Runs the Supabase migrations against a real Postgres (PGlite, in-process WASM) with a minimal stand-in
// for Supabase's `auth` schema and roles, then checks constraints and row-level security.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../supabase/migrations/', import.meta.url);
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
let db;

// Stand-in for what Supabase provides: anon/authenticated roles, auth.users and auth.uid() from the JWT.
const SUPABASE_STUB = `
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
`;

async function as(user, sql, params) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${user || ''}', false); set role ${user ? 'authenticated' : 'anon'};`);
  try { return await db.query(sql, params); } finally { await db.exec('reset role;'); }
}
const rejects = (p, re) => assert.rejects(p, re);

before(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'));
  await db.query('insert into auth.users (id, email) values ($1, $2), ($3, $4)', [A, 'a@example.test', B, 'b@example.test']);
});

test('signing up creates empty profile, preferences, measurements and workspace rows', async () => {
  for (const t of ['profiles', 'user_preferences', 'body_measurements', 'workspace_settings']) {
    const col = t === 'profiles' ? 'id' : 'user_id';
    const { rows } = await db.query(`select count(*)::int n from public.${t} where ${col} in ($1, $2)`, [A, B]);
    assert.equal(rows[0].n, 2, t);
  }
});

test('a user reads and edits only their own profile', async () => {
  await as(A, `update public.profiles set display_name = 'Ana'`);
  await as(B, `update public.profiles set display_name = 'Ben'`);
  const { rows } = await as(A, 'select id, display_name from public.profiles');
  assert.deepEqual(rows, [{ id: A, display_name: 'Ana' }]);
  await as(A, `update public.profiles set display_name = 'hacked' where id = $1`, [B]);
  const ben = await db.query('select display_name from public.profiles where id = $1', [B]);
  assert.equal(ben.rows[0].display_name, 'Ben');
});

test("user A cannot see or write user B's likes", async () => {
  await as(B, `insert into public.likes (user_id, product_id) values ($1, 'gill-os2')`, [B]);
  assert.equal((await as(A, 'select * from public.likes')).rows.length, 0);
  await rejects(as(A, `insert into public.likes (user_id, product_id) values ($1, 'zhik-x')`, [B]), /row-level security/);
  await as(A, 'delete from public.likes');
  assert.equal((await db.query('select count(*)::int n from public.likes where user_id = $1', [B])).rows[0].n, 1);
});

test('visitors who are not signed in see nothing', async () => {
  await rejects(as(null, 'select * from public.likes'), /permission denied/);
  await rejects(as(null, 'select * from public.body_measurements'), /permission denied/);
});

test('comparison holds at most 4 liked jackets', async () => {
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5'];
  for (const p of ids) await as(A, 'insert into public.likes (user_id, product_id) values ($1, $2)', [A, p]);
  for (let i = 0; i < 4; i++) await as(A, 'insert into public.compare_selection (user_id, product_id, position) values ($1, $2, $3)', [A, ids[i], i]);
  await rejects(as(A, 'insert into public.compare_selection (user_id, product_id, position) values ($1, $2, 4)', [A, 'p5']), /check/);
  await rejects(as(A, 'insert into public.compare_selection (user_id, product_id, position) values ($1, $2, 0)', [A, 'p5']), /unique|duplicate/);
  // Only liked jackets can be compared, and unliking removes the pick.
  await as(A, 'delete from public.compare_selection where position = 3');
  await rejects(as(A, 'insert into public.compare_selection (user_id, product_id, position) values ($1, $2, 3)', [A, 'not-liked']), /foreign key/);
  await as(A, 'insert into public.compare_selection (user_id, product_id, position) values ($1, $2, 3)', [A, 'p4']);
  await as(A, `delete from public.likes where product_id = 'p1'`);
  assert.equal((await as(A, 'select count(*)::int n from public.compare_selection')).rows[0].n, 3);
});

test('constraints mirror the front-end limits', async () => {
  await rejects(as(A, `update public.user_preferences set priorities = '{price,weight,weather,layers}'`), /check/);
  await rejects(as(A, `update public.user_preferences set activities = '{skydiving}'`), /check/);
  await rejects(as(A, `insert into public.product_notes (user_id, product_id, body) values ($1, 'p2', repeat('x', 2001))`, [A]), /check/);
  await rejects(as(A, `insert into public.likes (user_id, product_id) values ($1, 'Bad Id!')`, [A]), /check/);
  await as(A, `update public.user_preferences set priorities = '{price,weight,weather}', onboarding_step = 4`);
  await as(A, 'update public.body_measurements set height_cm = 180.3, length_unit = $1', ['cm']);
});

test('likes are capped at 200 per user', async () => {
  const { rows } = await as(A, 'select count(*)::int n from public.likes');
  for (let i = rows[0].n; i < 200; i++) await as(A, 'insert into public.likes (user_id, product_id) values ($1, $2)', [A, `cap-${i}`]);
  await rejects(as(A, `insert into public.likes (user_id, product_id) values ($1, 'one-too-many')`, [A]), /like limit/);
});

test('retailer clicks are append-only', async () => {
  await as(A, `insert into public.retailer_clicks (user_id, product_id, retailer) values ($1, 'p2', 'West Marine')`, [A]);
  await rejects(as(A, 'delete from public.retailer_clicks'), /permission denied/);
});

test('deleting my account removes all my rows and leaves others alone', async () => {
  await as(A, 'select public.delete_my_account()');
  for (const t of ['likes', 'compare_selection', 'product_notes', 'retailer_clicks', 'user_preferences', 'body_measurements']) {
    const { rows } = await db.query(`select count(*)::int n from public.${t} where user_id = $1`, [A]);
    assert.equal(rows[0].n, 0, t);
  }
  assert.equal((await db.query('select count(*)::int n from auth.users')).rows[0].n, 1);
  await rejects(as(null, 'select public.delete_my_account()'), /permission denied/);
});
