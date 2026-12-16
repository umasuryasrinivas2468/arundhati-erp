-- Class coordinators: the admin names one staff member for a whole class, and/or one per section.
-- section = the timetable group's name ('A', 'B' ...), '' = the whole class. One coordinator per class or section;
-- one person may coordinate several. Read by erp_coordinators, written by erp_set_coordinator. Safe to re-run.
create table if not exists class_coordinators (
  batch_id  text not null references batches(id) on delete cascade,
  section   text not null default '',
  emp_id    text not null references users(emp_id) on delete cascade,
  by_emp_id text,
  at        timestamptz not null default now(),
  primary key (batch_id, section)
);
create index if not exists class_coordinators_emp on class_coordinators (emp_id);
alter table class_coordinators enable row level security; -- no policies: server only, like every other table

-- -> { batches (with students), sections, rows: current coordinators (former staff left out) }
create or replace function erp_coordinators(p jsonb) returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'batches', (select coalesce(jsonb_agg(to_jsonb(b) order by b.program_id, b.study_year), '[]') from batches b
                 where exists (select 1 from users u where u.batch_id = b.id and u.role = 'student')),
    'sections', (select coalesce(jsonb_agg(to_jsonb(s) order by s.name), '[]') from sections s),
    'rows', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
      select c.batch_id, c.section, c.emp_id, u.name from class_coordinators c join users u on u.emp_id = c.emp_id
       where u.role in ('faculty', 'hod') and u.status not in ('resigned', 'terminated')) x))
$$;

-- p: { batch, section, emp (null = remove), by } -> { ok }. ok is false when emp is not a current faculty member or HOD.
create or replace function erp_set_coordinator(p jsonb) returns jsonb language plpgsql set search_path = public as $$
begin
  if p->>'emp' is null then
    delete from class_coordinators where batch_id = p->>'batch' and section = p->>'section';
    return '{"ok":true}';
  end if;
  insert into class_coordinators (batch_id, section, emp_id, by_emp_id)
  select p->>'batch', p->>'section', emp_id, p->>'by' from users
   where emp_id = p->>'emp' and role in ('faculty', 'hod') and status not in ('resigned', 'terminated')
  on conflict (batch_id, section) do update set emp_id = excluded.emp_id, by_emp_id = excluded.by_emp_id, at = now();
  return jsonb_build_object('ok', found);
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_coordinators(jsonb)', 'erp_set_coordinator(jsonb)'] loop
    execute format('revoke all on function public.%s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon, authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function public.%s to service_role', f); end if;
  end loop;
end $$;
