-- D2. Engagement: what each user likes, compares, writes and owns.
-- Product ids are the catalog ids from data/products.json (e.g. "gill-os2"). They become foreign keys to a
-- products table in Phase 3 (D3), when the catalog moves into the database.

create domain public.product_id as text check (value ~ '^[a-z0-9][a-z0-9-]{0,79}$');

-- Likes: at most 200 per user (same cap as public/js/likes.js).
create table public.likes (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  product_id public.product_id not null,
  created_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

create or replace function public.enforce_like_limit()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (select count(*) from public.likes where user_id = new.user_id) >= 200 then
    raise exception 'like limit reached (200)' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger likes_limit before insert on public.likes
  for each row execute function public.enforce_like_limit();

-- Comparison picks: up to 4, and only jackets the user has liked. The 4-slot cap is structural:
-- position must be 0-3 and unique per user. Unliking a jacket removes it from the comparison (cascade).
create table public.compare_selection (
  user_id    uuid not null,
  product_id public.product_id not null,
  position   smallint not null check (position between 0 and 3),
  primary key (user_id, product_id),
  unique (user_id, position),
  foreign key (user_id, product_id) references public.likes (user_id, product_id) on delete cascade
);

-- Private research notes per jacket (same 2000-character cap as the workspace).
create table public.product_notes (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  product_id public.product_id not null,
  body       text not null check (char_length(body) <= 2000),
  updated_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

-- Comparison workspace settings (public/js/workspace-state.js).
create table public.workspace_settings (
  user_id      uuid primary key references public.profiles (id) on delete cascade,
  priorities   text[] not null default '{}',
  fit_focus    text[] not null default '{}',
  rows         text[] not null default '{}',
  differences  boolean not null default false,
  tab          text not null default 'overview' check (tab in ('overview', 'research', 'videos', 'notes')),
  options_open boolean not null default true,
  updated_at   timestamptz not null default now()
);

-- My gear: jackets the user says they own (public/js/gear.js). Personal records, never reviews or evidence.
create table public.gear_items (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  product_id public.product_id,
  brand      text not null check (char_length(brand) between 1 and 60),
  model      text not null check (char_length(model) between 1 and 120),
  size       text not null default '' check (char_length(size) <= 30),
  purchased  text check (purchased ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  retailer   text not null default '' check (char_length(retailer) <= 80),
  fit        text not null default '' check (fit in ('', 'tight', 'comfortable', 'loose', 'unsure')),
  fit_areas  text not null default '' check (char_length(fit_areas) <= 500),
  notes      text not null default '' check (char_length(notes) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index gear_items_user on public.gear_items (user_id);

-- Outbound retailer clicks. An append-only log: a click is never treated as a purchase.
create table public.retailer_clicks (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  product_id public.product_id not null,
  retailer   text not null check (char_length(retailer) <= 80),
  clicked_at timestamptz not null default now()
);
create index retailer_clicks_user on public.retailer_clicks (user_id, clicked_at desc);

create trigger product_notes_touch before update on public.product_notes
  for each row execute function public.touch_updated_at();
create trigger workspace_settings_touch before update on public.workspace_settings
  for each row execute function public.touch_updated_at();
create trigger gear_items_touch before update on public.gear_items
  for each row execute function public.touch_updated_at();

-- New users also get an empty workspace row.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id) values (new.id);
  insert into public.user_preferences (user_id) values (new.id);
  insert into public.body_measurements (user_id) values (new.id);
  insert into public.workspace_settings (user_id) values (new.id);
  return new;
end $$;

-- Row-level security: own rows only.
alter table public.likes              enable row level security;
alter table public.compare_selection  enable row level security;
alter table public.product_notes      enable row level security;
alter table public.workspace_settings enable row level security;
alter table public.gear_items         enable row level security;
alter table public.retailer_clicks    enable row level security;

create policy "own likes"   on public.likes             for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own compare" on public.compare_selection for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own notes"   on public.product_notes     for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own gear"    on public.gear_items        for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "own workspace: read"   on public.workspace_settings for select to authenticated using ((select auth.uid()) = user_id);
create policy "own workspace: update" on public.workspace_settings for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create policy "own clicks: read"   on public.retailer_clicks for select to authenticated using ((select auth.uid()) = user_id);
create policy "own clicks: insert" on public.retailer_clicks for insert to authenticated with check ((select auth.uid()) = user_id);

revoke all on public.likes, public.compare_selection, public.product_notes, public.workspace_settings,
  public.gear_items, public.retailer_clicks from anon;
grant select, insert, update, delete on public.likes, public.compare_selection, public.product_notes, public.gear_items to authenticated;
grant select, update on public.workspace_settings to authenticated;
grant select, insert on public.retailer_clicks to authenticated;
