-- D1. Identity & profile
-- Credentials never live here. Supabase Auth keeps users, sessions and one-time codes (hashed, short-lived,
-- single-use) in its own `auth` schema, which the public API cannot read. Everything below links to a user
-- only through auth.users.id, and every table is protected by row-level security (RLS).

-- Keeps updated_at honest on every UPDATE.
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '' check (char_length(display_name) <= 80),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- Onboarding answers. Allowed values mirror the option lists in public/js/accounts.js.
create table public.user_preferences (
  user_id             uuid primary key references public.profiles (id) on delete cascade,
  activities          text[] not null default '{}'
                      check (activities <@ array['coastal','offshore','cruising','racing','dinghy','other']),
  activity_other      text not null default '' check (char_length(activity_other) <= 160),
  fit_category        text not null default '' check (fit_category in ('', 'mens', 'womens', 'unisex', 'unsure')),
  usual_size          text not null default '' check (char_length(usual_size) <= 40),
  size_system         text not null default '' check (size_system in ('', 'US', 'UK', 'EU', 'other')),
  reference_model     text not null default '' check (char_length(reference_model) <= 100),
  challenges          text[] not null default '{}'
                      check (challenges <@ array['chest','shoulders','hips','length','layers','movement','other','none']),
  fit_notes           text not null default '' check (char_length(fit_notes) <= 500),
  priorities          text[] not null default '{}'
                      check (cardinality(priorities) <= 3
                             and priorities <@ array['price','weight','weather','breathability','layers','movement']),
  preferred_fit       text not null default '' check (preferred_fit in ('', 'close', 'regular', 'relaxed', 'layered')),
  onboarding_step     smallint not null default 0 check (onboarding_step between 0 and 4),
  onboarding_complete boolean not null default false,
  updated_at          timestamptz not null default now()
);

-- Body measurements are the most sensitive answers, so they get their own table (and could get stricter
-- policies, retention or encryption later without touching preferences). Stored in metric; units are display-only.
create table public.body_measurements (
  user_id      uuid primary key references public.profiles (id) on delete cascade,
  length_unit  text not null default 'in' check (length_unit in ('in', 'cm')),
  weight_unit  text not null default 'lb' check (weight_unit in ('lb', 'kg')),
  units_chosen boolean not null default false,
  height_cm    double precision check (height_cm > 0 and height_cm < 1000),
  weight_kg    double precision check (weight_kg > 0 and weight_kg < 1000),
  chest_cm     double precision check (chest_cm  > 0 and chest_cm  < 1000),
  waist_cm     double precision check (waist_cm  > 0 and waist_cm  < 1000),
  hips_cm      double precision check (hips_cm   > 0 and hips_cm   < 1000),
  updated_at   timestamptz not null default now()
);

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger user_preferences_touch before update on public.user_preferences
  for each row execute function public.touch_updated_at();
create trigger body_measurements_touch before update on public.body_measurements
  for each row execute function public.touch_updated_at();

-- When Supabase Auth creates a user (first successful OTP), create their empty app rows.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id);
  insert into public.user_preferences (user_id) values (new.id);
  insert into public.body_measurements (user_id) values (new.id);
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Row-level security: a signed-in user sees and changes only their own rows. Visitors who are not signed in
-- (the `anon` role) have no auth.uid(), so every policy below matches nothing for them.
alter table public.profiles          enable row level security;
alter table public.user_preferences  enable row level security;
alter table public.body_measurements enable row level security;

create policy "own profile: read"   on public.profiles for select to authenticated using ((select auth.uid()) = id);
create policy "own profile: update" on public.profiles for update to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy "own preferences: read"   on public.user_preferences for select to authenticated using ((select auth.uid()) = user_id);
create policy "own preferences: update" on public.user_preferences for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "own measurements: read"   on public.body_measurements for select to authenticated using ((select auth.uid()) = user_id);
create policy "own measurements: update" on public.body_measurements for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Rows are created by the trigger and removed by account deletion, so users get no INSERT/DELETE here.
revoke all on public.profiles, public.user_preferences, public.body_measurements from anon;
grant select, update on public.profiles, public.user_preferences, public.body_measurements to authenticated;

-- Self-serve account deletion. Deleting the auth user cascades to every public table that references it.
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  delete from auth.users where id = auth.uid();
end $$;

revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
