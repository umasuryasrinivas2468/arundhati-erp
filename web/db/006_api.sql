-- The app's database API: lib/store.js calls these functions, either over Supabase REST (POST /rest/v1/rpc/<name>,
-- with the service-role key, the same way the old code reached erp_state) or directly over Postgres (local dev, tests).
-- One call per screen load (fast over REST), and erp_save is one transaction (all of a write or none of it).
-- Every function takes one jsonb argument `p` and returns jsonb. Only the service role (and the owner) may call them.
set check_function_bodies = off; -- the timetable functions may be created before the timetable migrations (tests load only 001)

-- Rows of a few whitelisted tables by key, for writes and single lookups.
create or replace function erp_pk(t text) returns text language sql immutable as $$
  select case t
    when 'users' then 'emp_id' when 'user_credentials' then 'emp_id' when 'attendance_imports' then 'id' when 'announcements' then 'id'
    when 'notifications' then 'id' when 'leaves' then 'id' when 'fee_payments' then 'id' when 'reviews' then 'id'
    when 'hr_documents' then 'id' when 'regularizations' then 'id' end
$$;

-- What one signed-in user may see (the route's view() still makes the final cut).
-- p: { emp, role, dept, roll }
create or replace function erp_view(p jsonb) returns jsonb language plpgsql stable set search_path = public as $$
declare
  emp text := p->>'emp'; role text := p->>'role'; dept text := p->>'dept'; roll text := p->>'roll';
  r jsonb;
begin
  r := jsonb_build_object(
    'settings', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (select key, value from settings where key in ('version', 'institution')) x),
    'announcements', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from announcements x),
    'announcement_audience', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from announcement_audience x),
    'notifications', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from notifications x where x.user_id = emp),
    'batches', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from batches x));
  if role in ('admin', 'principal', 'dean') then
    r := r || jsonb_build_object(
      'users', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from users x),
      'attendance', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from attendance x),
      'attendance_imports', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from attendance_imports x),
      'leaves', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from leaves x),
      'fee_payments', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from fee_payments x),
      'reviews', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from reviews x),
      'hr_documents', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from hr_documents x),
      'regularizations', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from regularizations x));
  elsif role = 'hr' then
    r := r || jsonb_build_object(
      'users', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from users x where x.role not in ('admin', 'student')),
      'attendance', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from attendance x join users u on u.emp_id = x.emp_id where u.role not in ('admin', 'student')),
      'leaves', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from leaves x),
      'reviews', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from reviews x),
      'hr_documents', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from hr_documents x),
      'regularizations', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from regularizations x));
  else
    r := r || jsonb_build_object(
      'users', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from users x where x.role <> 'student' or x.emp_id = emp),
      'regularizations', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from regularizations x where x.emp_id = emp));
    if role = 'hod' and dept is not null then
      r := r || jsonb_build_object(
        'attendance', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from attendance x join users u on u.emp_id = x.emp_id where u.dept_id = dept),
        'leaves', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from leaves x join users u on u.emp_id = x.emp_id where u.dept_id = dept));
    else
      r := r || jsonb_build_object(
        'attendance', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from attendance x where x.emp_id = emp),
        'leaves', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from leaves x where x.emp_id = emp));
    end if;
    if roll is not null then
      r := r || jsonb_build_object('fee_payments', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from fee_payments x where x.roll_no = roll));
    end if;
  end if;
  return r;
end $$;

-- What a write needs: every account (light), plus the rows for exactly the keys being changed.
-- p: { keys: { <table>: [key, ...] }, att_from, att_to }
create or replace function erp_for_write(p jsonb) returns jsonb language plpgsql stable set search_path = public as $$
declare t text; v jsonb; r jsonb;
begin
  r := jsonb_build_object(
    'settings', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (select key, value from settings where key in ('version', 'institution')) x),
    'minimal', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (select emp_id, username, role, dept_id, status from users) x),
    'batches', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from batches x));
  for t in select jsonb_object_keys(coalesce(p->'keys', '{}')) loop
    if erp_pk(t) is null or t = 'user_credentials' then raise exception 'erp_for_write: table % not allowed', t; end if;
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]'') from %I x where %I::text = any($1)', t, erp_pk(t))
      into v using array(select jsonb_array_elements_text(p->'keys'->t));
    r := r || jsonb_build_object(t, v);
  end loop;
  if p ? 'att_from' then
    r := r || jsonb_build_object('attendance', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from attendance x
      where x.date between (p->>'att_from')::date and (p->>'att_to')::date));
  end if;
  if r ? 'announcements' then
    r := r || jsonb_build_object('announcement_audience', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from announcement_audience x
      where x.announcement_id in (select a->>'id' from jsonb_array_elements(r->'announcements') a)));
  end if;
  return r;
end $$;

-- Accounts (light) + applied roster imports + the version: the once-per-boot roster check and the 30 s change poll.
create or replace function erp_lite(p jsonb) returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'settings', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (select key, value from settings where key in ('version', 'institution')) x),
    'minimal', case when (p->>'users')::boolean then (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (select emp_id, username, role, dept_id, status from users) x) end,
    'roster', case when (p->>'users')::boolean then (select coalesce(jsonb_agg(x.id), '[]') from roster_imports x) end)
$$;

-- One row by key: { row, batch (users), audience (announcements) }. p: { t, id }
create or replace function erp_get(p jsonb) returns jsonb language plpgsql stable set search_path = public as $$
declare t text := p->>'t'; v jsonb;
begin
  if erp_pk(t) is null then raise exception 'erp_get: table % not allowed', t; end if;
  execute format('select to_jsonb(x) from %I x where %I = $1', t, erp_pk(t)) into v using p->>'id';
  return jsonb_build_object('row', v,
    'batch', case when t = 'users' then (select to_jsonb(b) from batches b where b.id = v->>'batch_id') end,
    'audience', case when t = 'announcements' then (select coalesce(jsonb_agg(a.audience), '[]') from announcement_audience a where a.announcement_id = p->>'id') end);
end $$;

-- Sign-in candidates: username, id or email equal to q (case-insensitive), with their password hash. p: { q }
create or replace function erp_login(p jsonb) returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
    select u.emp_id, u.status, c.password_hash from users u join user_credentials c on c.emp_id = u.emp_id
    where lower(u.username) = p->>'q' or lower(u.emp_id) = p->>'q' or lower(u.email) = p->>'q' limit 5) x
$$;

-- Timetable, in two steps (the app picks the student's practical batch / clinical group in between).
-- p: { emp }  ->  { user, batch, sections, periods, subjects }
create or replace function erp_tt_base(p jsonb) returns jsonb language plpgsql stable set search_path = public as $$
declare u jsonb;
begin
  select to_jsonb(x) into u from (select emp_id, role, program_id, batch_id, roll_no from users where emp_id = p->>'emp') x;
  if u->>'batch_id' is null then return jsonb_build_object('user', u); end if;
  return jsonb_build_object('user', u,
    'batch', (select to_jsonb(x) from (select id, label, phase, program_id, study_year, academic_year from batches where id = u->>'batch_id') x),
    'sections', (select coalesce(jsonb_agg(to_jsonb(x) order by x.name), '[]') from (select id, name, kind, roll_from, roll_to from sections where batch_id = u->>'batch_id') x),
    'periods', (select coalesce(jsonb_agg(to_jsonb(x) order by x.seq), '[]') from (select id, seq, start_t, end_t, is_break, label, batch_id from periods where batch_id is null or batch_id = u->>'batch_id') x),
    'subjects', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (select code, name, color from subjects) x));
end $$;
-- p: { batch, program, sections: [ids], group }  ->  { slots, calendar, overrides, postings }
create or replace function erp_tt_rest(p jsonb) returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'slots', (select coalesce(jsonb_agg(to_jsonb(x) - 'id' order by x.valid_from, x.id), '[]') from (
      select s.id, s.weekday, s.period_id, s.subject, s.kind, s.span, s.weeks, s.title, s.room, s.valid_from, s.valid_to, f.name as faculty
      from timetable_slots s left join users f on f.emp_id = s.faculty_id
      where s.batch_id = p->>'batch' and (s.section_id is null or s.section_id in (select jsonb_array_elements_text(p->'sections')))
        and (s.valid_to is null or s.valid_to >= current_date - 7)) x),
    'calendar', (select coalesce(jsonb_agg(to_jsonb(x) order by x.from_date), '[]') from (
      select from_date, to_date, kind, name from academic_calendar
      where (batch_id is null or batch_id = p->>'batch') and (program_id is null or program_id = p->>'program')
        and to_date >= current_date - 62 and from_date <= current_date + 400) x),
    'overrides', (select coalesce(jsonb_agg(to_jsonb(x) order by x.date), '[]') from (
      select date, period_id, action, subject, room, note from timetable_overrides where batch_id = p->>'batch' and date >= current_date - 7) x),
    'postings', (select coalesce(jsonb_agg(to_jsonb(x) order by x.from_date), '[]') from (
      select from_date, to_date, posting from clinical_postings where section_id = p->>'group') x))
$$;

-- Every write, in ONE transaction. p: { ver (null = no version bump), ops: [...] } -> { ver } or { ver: null } when someone else wrote first.
--   { op: 'del', t, v: [keys] }                     delete by the table's key (announcement_audience by announcement_id)
--   { op: 'del_att', v: ['emp|date', ...] }          attendance (+ attendance_unmatched) by employee and date
--   { op: 'up', t, c: 'col,col', rows: [...], ignore } insert, or update on conflict (ignore: leave existing rows alone)
create or replace function erp_save(p jsonb) returns jsonb language plpgsql set search_path = public as $$
declare o jsonb; t text; cols text; sets text; n int := (p->>'ver')::int;
begin
  if n is not null then
    update settings set value = jsonb_build_object('n', n + 1) where key = 'version' and (value->>'n')::int = n;
    if not found then return jsonb_build_object('ver', null); end if;
  end if;
  for o in select * from jsonb_array_elements(p->'ops') loop
    t := o->>'t';
    if o->>'op' = 'del_att' then
      delete from attendance where (emp_id, date::text) in (select split_part(k, '|', 1), split_part(k, '|', 2) from jsonb_array_elements_text(o->'v') k);
      delete from attendance_unmatched where (emp_code, date::text) in (select split_part(k, '|', 1), split_part(k, '|', 2) from jsonb_array_elements_text(o->'v') k);
    elsif o->>'op' = 'del' and t = 'announcement_audience' then
      delete from announcement_audience where announcement_id in (select jsonb_array_elements_text(o->'v'));
    elsif o->>'op' = 'del' and erp_pk(t) is not null then
      execute format('delete from %I where %I::text = any($1)', t, erp_pk(t)) using array(select jsonb_array_elements_text(o->'v'));
    elsif o->>'op' = 'up' and (erp_pk(t) is not null or t in ('departments', 'batches', 'attendance', 'attendance_unmatched', 'announcement_audience', 'settings', 'roster_imports')) then
      if jsonb_array_length(o->'rows') = 0 then continue; end if;
      select string_agg(format('%I', k), ', ') into cols from jsonb_object_keys(o->'rows'->0) k;
      select string_agg(format('%I = excluded.%I', k, k), ', ') into sets from jsonb_object_keys(o->'rows'->0) k where k <> all(string_to_array(o->>'c', ','));
      execute format('insert into %I (%s) select %s from jsonb_populate_recordset(null::%I, $1) on conflict (%s) %s',
        t, cols, cols, t, (select string_agg(format('%I', k), ', ') from unnest(string_to_array(o->>'c', ',')) k),
        case when (o->>'ignore')::boolean or sets is null then 'do nothing' else 'do update set ' || sets end) using o->'rows';
    else
      raise exception 'erp_save: bad op %', o;
    end if;
  end loop;
  return jsonb_build_object('ver', coalesce(n + 1, 0));
end $$;

-- Only the server (service role) may call these; never the public anon / authenticated keys.
do $$ declare f text; begin
  foreach f in array array['erp_pk(text)', 'erp_view(jsonb)', 'erp_for_write(jsonb)', 'erp_lite(jsonb)', 'erp_get(jsonb)', 'erp_login(jsonb)', 'erp_tt_base(jsonb)', 'erp_tt_rest(jsonb)', 'erp_save(jsonb)'] loop
    execute format('revoke all on function public.%s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon, authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function public.%s to service_role', f); end if;
  end loop;
end $$;
