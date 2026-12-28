-- Learning resources: a teacher (role faculty) uploads notes, lectures, syllabus or references for one class;
-- that class's students read them. Files are in the private 'learning-resources' Storage bucket. Safe to re-run.
create table if not exists learning_resources (
  id          text primary key,
  title       text not null,
  category    text not null check (category in ('Notes','Lectures','Syllabus','Reference')),
  subject     text not null references subjects(code),
  batch_id    text not null references batches(id) on delete cascade,
  unit        text,
  description text,
  link        text,
  file        jsonb,                          -- { name, size, type }
  by_emp_id   text not null references users(emp_id) on delete cascade,
  at          timestamptz not null default now()
);
create index if not exists learning_resources_batch on learning_resources (batch_id, at desc);
create index if not exists learning_resources_by on learning_resources (by_emp_id, at desc);
alter table learning_resources enable row level security; -- no policies: server only, like every other table

-- p: { emp, id? } -> { items, batches, subjects }. A student gets their class's items, a teacher their own uploads
-- (plus the choices for the upload form). With id: only that item, so it doubles as the file's access check.
create or replace function erp_resources(p jsonb) returns jsonb language sql stable set search_path = public as $$
  with me as (select emp_id, role, dept_id, batch_id from users where emp_id = p->>'emp')
  select jsonb_build_object(
    'items', (select coalesce(jsonb_agg(to_jsonb(x) order by x.at desc), '[]') from (
      select r.id, r.title, r.category, r.subject, s.name as subject_name, r.batch_id, b.label as class,
             r.unit, r.description, r.link, r.file, r.at, u.name as faculty
        from learning_resources r
        join me on (me.role = 'student' and r.batch_id = me.batch_id) or (me.role = 'faculty' and r.by_emp_id = me.emp_id)
        join subjects s on s.code = r.subject
        join batches b on b.id = r.batch_id
        join users u on u.emp_id = r.by_emp_id
       where p->>'id' is null or r.id = p->>'id') x),
    'batches', (select coalesce(jsonb_agg(to_jsonb(x) order by x.label), '[]') from (
      select b.id, b.label from batches b, me
       where me.role = 'faculty' and exists (select 1 from users u where u.batch_id = b.id and u.role = 'student')) x),
    'subjects', (select coalesce(jsonb_agg(jsonb_build_object('code', s.code, 'name', s.name)
      order by (s.dept_id = me.dept_id) desc nulls last, s.name), '[]') from subjects s, me where me.role = 'faculty'))
$$;

-- p: the new row -> { ok }. ok is false when the uploader is not a faculty member or the class or subject is unknown.
create or replace function erp_resource_add(p jsonb) returns jsonb language plpgsql set search_path = public as $$
begin
  insert into learning_resources (id, title, category, subject, batch_id, unit, description, link, file, by_emp_id)
  select p->>'id', p->>'title', p->>'category', s.code, b.id, p->>'unit', p->>'description', p->>'link',
         nullif(p->'file', 'null'::jsonb), u.emp_id
    from users u, subjects s, batches b
   where u.emp_id = p->>'emp' and u.role = 'faculty' and s.code = p->>'subject' and b.id = p->>'batch';
  return jsonb_build_object('ok', found);
end $$;

-- p: { id, emp } -> { ok }. Only the teacher who uploaded it can delete it.
create or replace function erp_resource_delete(p jsonb) returns jsonb language plpgsql set search_path = public as $$
begin
  delete from learning_resources where id = p->>'id' and by_emp_id = p->>'emp';
  return jsonb_build_object('ok', found);
end $$;

do $$ declare f text; begin
  foreach f in array array['erp_resources(jsonb)', 'erp_resource_add(jsonb)', 'erp_resource_delete(jsonb)'] loop
    execute format('revoke all on function public.%s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on function public.%s from anon, authenticated', f); end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function public.%s to service_role', f); end if;
  end loop;
end $$;
