-- Timetable in ONE round trip (was three: erp_get for the session user, erp_tt_base, erp_tt_rest).
-- Returns every section's slots and postings for the student's batch, each with its section_id; the app
-- picks the student's practical batch / clinical group(s) from them, exactly as before.
-- p: { emp }  ->  { me: erp_get(users), base: erp_tt_base, rest?: { slots, calendar, overrides, postings } }
set check_function_bodies = off;
create or replace function erp_timetable(p jsonb) returns jsonb language plpgsql stable set search_path = public as $$
declare
  me jsonb := erp_get(jsonb_build_object('t', 'users', 'id', p->>'emp'));
  b  jsonb := erp_tt_base(p);
  bid text := b->'user'->>'batch_id';
  r  jsonb;
begin
  if bid is null then return jsonb_build_object('me', me, 'base', b); end if;
  r := erp_tt_rest(jsonb_build_object('batch', bid, 'program', b->'user'->>'program_id', 'sections', '[]'::jsonb));
  return jsonb_build_object('me', me, 'base', b, 'rest', jsonb_build_object(
    'calendar', r->'calendar', 'overrides', r->'overrides',
    'slots', (select coalesce(jsonb_agg(to_jsonb(x) - 'id' order by x.valid_from, x.id), '[]') from (
      select s.id, s.section_id, s.weekday, s.period_id, s.subject, s.kind, s.span, s.weeks, s.title, s.room, s.valid_from, s.valid_to, f.name as faculty
      from timetable_slots s left join users f on f.emp_id = s.faculty_id
      where s.batch_id = bid and (s.valid_to is null or s.valid_to >= current_date - 7)) x),
    'postings', (select coalesce(jsonb_agg(to_jsonb(x) order by x.from_date), '[]') from (
      select c.section_id, c.from_date, c.to_date, c.posting from clinical_postings c
      join sections s on s.id = c.section_id where s.batch_id = bid) x)));
end $$;
do $$ begin
  revoke all on function public.erp_timetable(jsonb) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.erp_timetable(jsonb) from anon, authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.erp_timetable(jsonb) to service_role; end if;
end $$;
