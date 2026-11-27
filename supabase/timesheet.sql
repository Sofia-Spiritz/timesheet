-- Freelance Timesheet: tables and security rules (Sofia & Spiritz Supabase project).
-- Safe to re-run. Applied with the Supabase command-line tool:
--   supabase db query --remote -f supabase/timesheet.sql
-- It is kept out of supabase/migrations on purpose: this database's migration history
-- belongs to the pl-planner repo, and this file must not disturb it.
--
-- Security: row level security is on for every table. A row can be read or written only by
-- the signed-in user it belongs to, and only if that user is listed in timesheet_owners.
-- Nobody can add themselves to timesheet_owners from the web page, so an account that
-- someone else creates gets nothing: no rows to read and no right to write any.

create table if not exists public.timesheet_owners (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);

create table if not exists public.timesheet_entries (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  work_date   date not null,
  start_time  text not null check (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time    text not null check (end_time   ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  minutes     integer not null check (minutes > 0),
  project     text not null default 'General',
  description text not null default '',
  gbp_rate    numeric not null default 0 check (gbp_rate >= 0),  -- GBP per hour when the entry was logged
  fx          numeric not null default 0 check (fx >= 0),        -- ZAR per GBP when the entry was logged
  source      text not null default 'manual' check (source in ('clock', 'manual')),
  created_at  timestamptz not null default now(),
  legacy_id   text unique                                         -- id in the old claude.ai artifact, if migrated
);
create index if not exists timesheet_entries_user_date_idx
  on public.timesheet_entries (user_id, work_date desc);

-- One row per user: current rates and invoice details.
create table if not exists public.timesheet_settings (
  user_id            uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  gbp_rate           numeric check (gbp_rate >= 0),
  fx                 numeric check (fx >= 0),
  fx_source          text,
  fx_updated_at      timestamptz,
  inv_number         text not null default '',
  inv_from           text not null default '',
  inv_from_details   text not null default '',
  inv_client         text not null default '',
  inv_client_details text not null default '',
  inv_notes          text not null default '',
  updated_at         timestamptz not null default now()
);

-- The running clock, if any: one row per user while clocked in.
create table if not exists public.timesheet_timer (
  user_id     uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  started_at  timestamptz not null,
  project     text not null default '',
  description text not null default ''
);

alter table public.timesheet_owners   enable row level security;
alter table public.timesheet_entries  enable row level security;
alter table public.timesheet_settings enable row level security;
alter table public.timesheet_timer    enable row level security;

-- Table rights: nothing for visitors who are not signed in.
revoke all on public.timesheet_owners, public.timesheet_entries, public.timesheet_settings, public.timesheet_timer
  from anon, public, authenticated;
grant select on public.timesheet_owners to authenticated;
grant select, insert, update, delete
  on public.timesheet_entries, public.timesheet_settings, public.timesheet_timer to authenticated;

-- A signed-in user can see whether they are on the owner list, and nothing else in it.
drop policy if exists timesheet_owners_self on public.timesheet_owners;
create policy timesheet_owners_self on public.timesheet_owners
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists timesheet_entries_owner on public.timesheet_entries;
create policy timesheet_entries_owner on public.timesheet_entries
  for all to authenticated
  using      (user_id = (select auth.uid()) and exists (select 1 from public.timesheet_owners o where o.user_id = (select auth.uid())))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.timesheet_owners o where o.user_id = (select auth.uid())));

drop policy if exists timesheet_settings_owner on public.timesheet_settings;
create policy timesheet_settings_owner on public.timesheet_settings
  for all to authenticated
  using      (user_id = (select auth.uid()) and exists (select 1 from public.timesheet_owners o where o.user_id = (select auth.uid())))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.timesheet_owners o where o.user_id = (select auth.uid())));

drop policy if exists timesheet_timer_owner on public.timesheet_timer;
create policy timesheet_timer_owner on public.timesheet_timer
  for all to authenticated
  using      (user_id = (select auth.uid()) and exists (select 1 from public.timesheet_owners o where o.user_id = (select auth.uid())))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.timesheet_owners o where o.user_id = (select auth.uid())));

-- Live refresh in the page (still limited by the rules above).
do $$
declare t text;
begin
  foreach t in array array['timesheet_entries', 'timesheet_settings', 'timesheet_timer'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
