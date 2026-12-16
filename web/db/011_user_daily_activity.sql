-- Active Users report: one row per person per day they opened the portal (day = Asia/Kolkata date, sent by the app).
-- Written by erp_seen (lib/store.js markSeen), read by erp_usage (GET /api/active-users). Safe to re-run.
-- No foreign key on user_id on purpose: history stays when an account is deleted, and an insert never fails because of it.
create table if not exists user_daily_activity (
  user_id     text not null,                   -- users.emp_id at the time of the visit
  day         date not null,
  role        text,
  email       text,
  roll_number text,
  first_seen  timestamptz not null default now(),
  primary key (user_id, day)
);
alter table user_daily_activity enable row level security; -- no policies: server only, like every other table

-- p: { emp, day }. Former staff are skipped (their old cookie may still be valid, but the app refuses them).
create or replace function erp_seen(p jsonb) returns jsonb language plpgsql set search_path = public as $$
begin
  insert into user_daily_activity (user_id, day, role, email, roll_number)
  select emp_id, (p->>'day')::date, role, email, roll_no from users
   where emp_id = p->>'emp' and status not in ('resigned', 'terminated')
  on conflict do nothing;
  return '{}';
end $$;

-- Everyone on the student or staff list with the days they visited and the last day seen.
-- p: { who: 'students' | 'faculty', today, from, old: { <old id or email, lower case>: <current emp_id> } }
--   -> { start: first tracked day | null, people: [...], sections: [...] }
-- A visit belongs to: a known old id/email, else the same user id, else the same roll number, else the same
-- email (only when exactly one account has it, so a shared mailbox never marks several people as seen).
create or replace function erp_usage(p jsonb) returns jsonb language sql stable set search_path = public as $$
  with logins as (
    select user_id, lower(email) as email, roll_number, max(day) as last,
           array_agg(day) filter (where day >= (p->>'from')::date) as days
      from user_daily_activity where day <= (p->>'today')::date group by 1, 2, 3
  ), owned as (
    select l.last, l.days, coalesce(
        p->'old'->>lower(l.user_id), p->'old'->>l.email,
        (select u.emp_id from users u where u.emp_id = l.user_id),
        (select min(u.emp_id) from users u where u.roll_no = l.roll_number having count(*) = 1),
        (select min(u.emp_id) from users u where lower(u.email) = l.email and l.email <> '' having count(*) = 1)) as emp_id
      from logins l
  ), visits as (
    select o.emp_id, max(o.last) as last, (select jsonb_agg(distinct d) from owned x, unnest(x.days) d where x.emp_id = o.emp_id) as days
      from owned o where o.emp_id is not null group by o.emp_id
  )
  select jsonb_build_object(
    'start', (select min(day) from user_daily_activity),
    'people', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
      select u.emp_id, u.username, u.name, u.role, u.designation, u.dept_id, u.company, u.leave_category, u.roll_no, u.status,
             u.program_id, u.batch_id, b.study_year, v.last, coalesce(v.days, '[]') as days
        from users u left join batches b on b.id = u.batch_id left join visits v on v.emp_id = u.emp_id
       where u.deleted_at is null
         and case when p->>'who' = 'students' then u.role = 'student' else u.role not in ('student', 'admin', 'hr') end) x),
    'sections', case when p->>'who' = 'students' then (select coalesce(jsonb_agg(to_jsonb(s) order by s.name), '[]') from sections s) else '[]' end)
$$;

do $$ declare f text; begin
  foreach f in array array['erp_seen(jsonb)', 'erp_usage(jsonb)'] loop
    execute format('revoke all on function public.%s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon, authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function public.%s to service_role', f); end if;
  end loop;
end $$;
