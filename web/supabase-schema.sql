-- CampusHub AIMS — Supabase setup for the Next.js app (web/app/api/[op]/route.js).
-- Run in Supabase → SQL Editor. Safe to re-run.
-- RLS on with NO policies: only the server-side service_role key can read or write.
-- Keep SUPABASE_SERVICE_ROLE_KEY server-only (it is read by the API route, never shipped to browsers).

-- The whole ERP state is stored as one JSON object in a single row.
create table if not exists public.erp_state (
  id          text primary key,
  data        jsonb       not null,
  updated_at  timestamptz not null default now()
);
alter table public.erp_state enable row level security;

-- Restore points. Before each update the OLD state is copied here (at most once per 15 min).
-- Kept: everything from the last 2 days, then one per day up to 30 days (~1 MB each today).
-- List:    select id, state_at, saved_at from erp_state_history order by id desc;
-- Restore: update erp_state set data = (select data from erp_state_history where id = <id>), updated_at = now()
--          where id = 'arundhati-erp:v3';
create table if not exists public.erp_state_history (
  id          bigint generated always as identity primary key,
  state_id    text        not null,
  data        jsonb       not null,
  state_at    timestamptz not null,               -- updated_at of the saved version
  saved_at    timestamptz not null default now()
);
alter table public.erp_state_history enable row level security;
create index if not exists erp_state_history_saved_at on public.erp_state_history (saved_at);

create or replace function public.erp_state_snapshot() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from erp_state_history where state_id = old.id and saved_at > now() - interval '15 minutes') then
    insert into erp_state_history (state_id, data, state_at) values (old.id, old.data, old.updated_at);
    delete from erp_state_history where saved_at < now() - interval '30 days';
    delete from erp_state_history h where saved_at < now() - interval '2 days'
      and exists (select 1 from erp_state_history e where e.state_id = h.state_id
                  and e.saved_at::date = h.saved_at::date and e.saved_at < h.saved_at);
  end if;
  return new;
end $$;
revoke all on function public.erp_state_snapshot() from public, anon, authenticated;

drop trigger if exists erp_state_snapshot on public.erp_state;
create trigger erp_state_snapshot before update on public.erp_state
  for each row execute function public.erp_state_snapshot();

-- First restore point (only if there is none yet).
insert into public.erp_state_history (state_id, data, state_at)
  select id, data, updated_at from public.erp_state
  where not exists (select 1 from public.erp_state_history);

-- One-time cleanup: the per-table copy from 2026-11-25 (staff, students, attendance, …) is not used
-- by the app (everything lives in erp_state) and held a second set of plaintext passwords.
-- Moved to the `archive` schema (not exposed by the API) with the password columns dropped.
-- The old per-role views exposed staff usernames + passwords to the public (anon) API role. Unused: drop.
drop view if exists public.v_faculty, public.v_hods, public.v_deans, public.v_principals;
create schema if not exists archive;
revoke all on schema archive from anon, authenticated;
do $$
declare t text;
begin
  foreach t in array array['leaves', 'staff', 'students', 'attendance', 'uploads', 'announcements', 'notifications', 'departments'] loop
    if to_regclass('public.' || t) is not null and to_regclass('archive.' || t) is null then
      execute format('alter table public.%I set schema archive', t);
    end if;
  end loop;
  alter table if exists archive.staff drop column if exists password;
  alter table if exists archive.students drop column if exists password;
end $$;
