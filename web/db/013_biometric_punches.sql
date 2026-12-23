-- Biometric punches: every punch from the eSSL server, and daily attendance filled from them. Safe to re-run.
-- Written by erp_punches_add (POST /api/punches, called every 5 minutes by web/scripts/essl-sync.mjs),
-- read by erp_punches_list (GET /api/punches; HR and Admin).
--
-- Attendance rules (erp_punch_day):
--   * first punch = in, last punch = out. Present = 4 hours or more between them, else half day. Today stays Present until the day ends.
--   * an approved leave wins: L (OD for On Duty). A half-day leave gives a half day.
--   * no record on Sundays and college holidays (academic_calendar); the punches are still listed.
--   * never touches a day that came from an Excel upload, was regularized, or was entered by hand (only rows with extra.source = 'punch').
--   * staff whose shift crosses midnight are skipped: their punches are listed, their attendance is not filled.
--   * only days from the first sync onwards are filled.
--   * absences are NOT marked until this is run, once the machines have proved reliable:
--       update settings set value = value || '{"absent": true}' where key = 'punch_sync';
--     Even then, only for staff who punched in the last 14 days, on days when somebody punched.
create table if not exists punches (
  emp_code    text not null,                   -- the eSSL employee code, upper case; no foreign key: unknown codes are kept for HR
  punched_at  timestamp not null,              -- the machine's clock (India time)
  device      text not null default '',
  direction   text,
  received_at timestamptz not null default now(),
  primary key (emp_code, punched_at, device)
);
create index if not exists punches_at on punches (punched_at);
create index if not exists punches_device on punches (upper(device), punched_at);
alter table punches enable row level security; -- no policies: server only, like every other table

-- The biometric machines registered in eSSL. Replaced as a whole each time the sync sends its list.
create table if not exists punch_devices (
  serial      text primary key,                -- upper case; punches.device holds the same serial number
  name        text not null default '',
  location    text not null default '',
  last_ping   timestamptz,                     -- last contact with the eSSL server; null = never
  reported_at timestamptz not null default now()
);
alter table punch_devices enable row level security;

-- '8.00PM to 8.00AM' -> true. Unreadable or empty timings -> false.
create or replace function erp_overnight(timings text) returns boolean language sql immutable as $$
  with t as (
    select n, (m[1]::int % 12 + case when lower(m[3]) = 'pm' then 12 else 0 end) * 60 + coalesce(m[2]::int, 0) as at
      from regexp_matches(coalesce(timings, ''), '(\d{1,2})(?:[.:](\d{2}))?\s*(am|pm)', 'gi') with ordinality as x(m, n))
  select coalesce((select b.at <= a.at from t a, t b where a.n = 1 and b.n = 2), false)
$$;

-- Fills one employee's day from their punches. Returns true when the attendance row changed.
create or replace function erp_punch_day(emp text, d date, today date, absent boolean) returns boolean language plpgsql set search_path = public as $$
declare a attendance; l leaves; f timestamp; z timestamp; n int; st text;
begin
  select * into a from attendance where emp_id = emp and date = d;
  if found and (a.extra->>'source' is distinct from 'punch' or a.import_id is not null or a.extra ? 'regularized') then return false; end if;
  if extract(isodow from d) = 7 or exists (select 1 from academic_calendar c where c.kind = 'holiday' and c.program_id is null and c.batch_id is null and d between c.from_date and c.to_date) then return false; end if;
  if not exists (select 1 from users u where u.emp_id = emp and u.role not in ('student', 'admin') and u.status not in ('resigned', 'terminated') and not erp_overnight(u.timings)) then return false; end if;

  select min(punched_at), max(punched_at), count(*) into f, z, n from punches where emp_code = upper(emp) and punched_at >= d and punched_at < d + 1;
  select * into l from leaves x where x.emp_id = emp and x.status = 'Approved' and d between x.from_date and x.to_date order by x.half_day limit 1;
  if l.id is not null and not l.half_day then st := case when l.type = 'OD' then 'OD' else 'L' end;
  elsif n > 0 and l.id is not null then st := 'HD';
  elsif n > 0 then st := case when d >= today or z - f >= interval '4 hours' then 'P' else 'HD' end;
  elsif absent and d < today
    and exists (select 1 from punches where punched_at >= d and punched_at < d + 1)
    and exists (select 1 from punches where emp_code = upper(emp) and punched_at >= d - 14 and punched_at < d) then st := 'A';
  else return false; end if;

  insert into attendance as t (emp_id, date, status, in_time, out_time, extra)
  values (emp, d, st, f::time, case when z - f >= interval '5 minutes' then z::time end, '{"source": "punch"}') -- a double tap is one punch
  on conflict (emp_id, date) do update set status = excluded.status, in_time = excluded.in_time, out_time = excluded.out_time
    where (t.status, t.in_time, t.out_time) is distinct from (excluded.status, excluded.in_time, excluded.out_time);
  return found;
end $$;

-- p: { rows: [{ code, at, device, direction }], devices?: [{ serial, name, location, idleSec }], today? (tests only) }
--   -> { added, changed, unknown: [codes] }
-- An empty rows list is a heartbeat. Sending the same punch twice is harmless. Without devices the known machines stay as they are.
create or replace function erp_punches_add(p jsonb) returns jsonb language plpgsql set search_path = public as $$
declare
  today date := coalesce((p->>'today')::date, (now() at time zone 'Asia/Kolkata')::date);
  cfg jsonb; start date; closed date; absent boolean; added jsonb; changed int := 0; r record;
begin
  perform 1 from settings where key = 'version' for update; -- the lock erp_save takes first, so the two never deadlock
  select value into cfg from settings where key = 'punch_sync';
  cfg := coalesce(cfg, '{}');
  start := coalesce((cfg->>'start')::date, today); closed := coalesce((cfg->>'closed')::date, today - 1); absent := coalesce((cfg->>'absent')::boolean, false);

  if jsonb_typeof(p->'devices') = 'array' then
    delete from punch_devices d where not exists (select 1 from jsonb_array_elements(p->'devices') x where x->>'serial' = d.serial);
    insert into punch_devices as t (serial, name, location, last_ping)
    select x->>'serial', coalesce(x->>'name', ''), coalesce(x->>'location', ''), now() - make_interval(secs => (x->>'idleSec')::float8)
      from jsonb_array_elements(p->'devices') x
    on conflict (serial) do update set name = excluded.name, location = excluded.location, last_ping = excluded.last_ping, reported_at = now();
    cfg := cfg || jsonb_build_object('devicesAt', now());
  end if;

  with ins as (
    insert into punches (emp_code, punched_at, device, direction)
    select distinct on (1, 2, 3) upper(trim(x->>'code')), (x->>'at')::timestamp, coalesce(x->>'device', ''), nullif(x->>'direction', '')
      from jsonb_array_elements(coalesce(p->'rows', '[]')) x
    on conflict do nothing returning emp_code, punched_at)
  select coalesce(jsonb_agg(jsonb_build_object('code', emp_code, 'day', punched_at::date)), '[]') into added from ins;

  for r in select distinct u.emp_id, (x->>'day')::date as d from jsonb_array_elements(added) x join users u on upper(u.emp_id) = x->>'code'
            where (x->>'day')::date between start and today loop
    if erp_punch_day(r.emp_id, r.d, today, absent) then changed := changed + 1; end if;
  end loop;
  -- Days that ended since the last sync: settle Present / half day, leave and (when switched on) absences.
  for r in select u.emp_id, g::date as d from generate_series(greatest(closed + 1, start, today - 31), today - 1, interval '1 day') g, users u
            where u.role not in ('student', 'admin') loop
    if erp_punch_day(r.emp_id, r.d, today, absent) then changed := changed + 1; end if;
  end loop;

  if changed > 0 then update settings set value = jsonb_build_object('n', (value->>'n')::int + 1) where key = 'version'; end if;
  insert into settings (key, value) values ('punch_sync', cfg || jsonb_build_object('start', start, 'closed', greatest(closed, today - 1), 'at', now()))
    on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('added', jsonb_array_length(added), 'changed', changed,
    'unknown', (select coalesce(jsonb_agg(distinct x->>'code'), '[]') from jsonb_array_elements(added) x where not exists (select 1 from users u where upper(u.emp_id) = x->>'code')));
end $$;

-- p: { from, to, q, unmatched, limit, offset } -> { rows, total, people, unmatched, sync, devices }. Newest first; staff and unknown codes only.
-- devices: every machine, offline ones first. online = it contacted the eSSL server within 10 minutes of the last report.
create or replace function erp_punches_list(p jsonb) returns jsonb language sql stable set search_path = public as $$
  with days as (
    select x.emp_code, x.punched_at, x.device, coalesce(nullif(m.name, ''), x.device) as device_name, x.direction, u.emp_id, u.name, u.dept_id, erp_overnight(u.timings) as night
      from punches x left join users u on upper(u.emp_id) = x.emp_code left join punch_devices m on m.serial = upper(x.device)
     where x.punched_at >= (p->>'from')::date and x.punched_at < (p->>'to')::date + 1 and (u.emp_id is null or u.role not in ('student', 'admin'))
  ), hit as (
    select * from days where (not coalesce((p->>'unmatched')::boolean, false) or emp_id is null)
       and (coalesce(p->>'q', '') = '' or position(lower(p->>'q') in lower(concat_ws(' ', emp_code, name, dept_id, device, device_name))) > 0)
  )
  select jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(to_jsonb(y) order by y.punched_at desc, y.emp_code), '[]') from
      (select * from hit order by punched_at desc, emp_code limit (p->>'limit')::int offset (p->>'offset')::int) y),
    'total', (select count(*) from hit), 'people', (select count(distinct emp_code) from hit),
    'unmatched', (select count(distinct emp_code) from days where emp_id is null),
    'sync', (select value from settings where key = 'punch_sync'),
    'devices', (select coalesce(jsonb_agg(to_jsonb(m) order by m.online, m.name, m.serial), '[]') from
      (select d.serial, coalesce(nullif(d.name, ''), d.serial) as name, d.location, d.last_ping,
              coalesce(d.last_ping >= d.reported_at - interval '10 minutes', false) as online,
              (select count(*) from days where upper(days.device) = d.serial) as punches,
              (select max(x.punched_at) from punches x where upper(x.device) = d.serial) as last_punch
         from punch_devices d) m))
$$;

do $$ declare f text; begin
  foreach f in array array['erp_overnight(text)', 'erp_punch_day(text, date, date, boolean)', 'erp_punches_add(jsonb)', 'erp_punches_list(jsonb)'] loop
    execute format('revoke all on function public.%s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon, authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function public.%s to service_role', f); end if;
  end loop;
end $$;
