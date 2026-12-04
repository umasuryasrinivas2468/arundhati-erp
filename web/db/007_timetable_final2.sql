-- Final MBBS Part II (2023-24 batch, "IV MBBS") timetable 2026-27 + clinical postings (sheets signed 18.09.2026).
-- Idempotent. Needs the batches from the data load (like 003).
--
-- The year, as the college runs it (confirmed 04.12.2026):
--   * 01.06-15.08.2026  2-week postings (groups A-E) + "Academic time table" sheet (clinics 9-11, ENT, General Medicine, lunch, General Surgery ...)
--   * 16.08-20.09.2026  no timetable
--   * 21.09.2026-20.04.2027  4-week postings (groups A-G) + "Clinical posting timetable" sheet (postings 9-12, General Medicine,
--                       lunch, General Surgery, OBG, General Medicine SDL ...; some Friday/Saturday periods by week of the month)
-- Two sets of posting groups (a student is in one of each):
--   * 4-week postings A-G: the batch-wise list's roll numbers. The sheet also has an H column (133-150) with F's rotation,
--     but the list puts every student in A-G.
--   * 2-week postings A-E: roll serials 1-30, 31-60, 61-90, 91-120, 121-150.
-- Re-runnable: it replaces this batch's postings and weekly slots.

-- A student can be in more than one clinical group: postings come for all of them (`groups`), each with its group.
-- (`group` is still accepted so the previous app version keeps working until the new one is deployed.)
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
      select section_id, from_date, to_date, posting from clinical_postings
      where section_id = p->>'group' or section_id in (select jsonb_array_elements_text(coalesce(p->'groups', '[]')))) x))
$$;
do $$ begin
  revoke all on function public.erp_tt_rest(jsonb) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.erp_tt_rest(jsonb) from anon, authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.erp_tt_rest(jsonb) to service_role; end if;
end $$;

-- Bell times covering both sheets: 9-11 clinics (9-12 postings = 2 periods), 3-4:30 = 2 periods.
insert into periods (id, seq, start_t, end_t, is_break, label, batch_id) values
  ('M4P1', 1, '09:00', '11:00', false, null,    'MBBS-4-2023-24'),
  ('M4P2', 2, '11:00', '12:00', false, null,    'MBBS-4-2023-24'),
  ('M4P3', 3, '12:00', '13:00', false, null,    'MBBS-4-2023-24'),
  ('M4LU', 4, '13:00', '14:00', true,  'Lunch', 'MBBS-4-2023-24'),
  ('M4P4', 5, '14:00', '15:00', false, null,    'MBBS-4-2023-24'),
  ('M4P5', 6, '15:00', '16:00', false, null,    'MBBS-4-2023-24'),
  ('M4P6', 7, '16:00', '16:30', false, null,    'MBBS-4-2023-24')
on conflict (id) do update set seq = excluded.seq, start_t = excluded.start_t, end_t = excluded.end_t,
  is_break = excluded.is_break, label = excluded.label, batch_id = excluded.batch_id;

insert into subjects (code, name, dept_id, color) values
  ('ORT', 'Orthopaedics',          'ORTH',  'warn'),
  ('DVL', 'Dermatology (DVL)',     'DVL',   null),
  ('PSY', 'Psychiatry',            'PSY',   'accent'),
  ('ANE', 'Anaesthesiology',       'ANAES', 'info'),
  ('RAD', 'Radiodiagnosis',        'RAD',   null),
  ('RES', 'Respiratory Medicine',  'PULM',  'ok')
on conflict (code) do update set name = excluded.name, dept_id = excluded.dept_id, color = excluded.color;

-- ===== posting groups ===========================================================================
insert into sections (id, batch_id, name, roll_from, roll_to, kind) values
  ('MBBS-4-2023-24-A',  'MBBS-4-2023-24', 'A',          2301052001, 2301052023, 'clinical'),
  ('MBBS-4-2023-24-B',  'MBBS-4-2023-24', 'B',          2301052024, 2301052048, 'clinical'),
  ('MBBS-4-2023-24-C',  'MBBS-4-2023-24', 'C',          2301052049, 2301052068, 'clinical'),
  ('MBBS-4-2023-24-D',  'MBBS-4-2023-24', 'D',          2301052069, 2301052087, 'clinical'),
  ('MBBS-4-2023-24-E',  'MBBS-4-2023-24', 'E',          2301052088, 2301052108, 'clinical'),
  ('MBBS-4-2023-24-F',  'MBBS-4-2023-24', 'F',          2301052109, 2301052129, 'clinical'),
  ('MBBS-4-2023-24-G',  'MBBS-4-2023-24', 'G',          2301052130, 2301052150, 'clinical'),
  ('MBBS-4-2023-24-SA', 'MBBS-4-2023-24', 'A (2-week)',   1,  30, 'clinical'),
  ('MBBS-4-2023-24-SB', 'MBBS-4-2023-24', 'B (2-week)',  31,  60, 'clinical'),
  ('MBBS-4-2023-24-SC', 'MBBS-4-2023-24', 'C (2-week)',  61,  90, 'clinical'),
  ('MBBS-4-2023-24-SD', 'MBBS-4-2023-24', 'D (2-week)',  91, 120, 'clinical'),
  ('MBBS-4-2023-24-SE', 'MBBS-4-2023-24', 'E (2-week)', 121, 150, 'clinical')
on conflict (id) do update set name = excluded.name, roll_from = excluded.roll_from, roll_to = excluded.roll_to, kind = excluded.kind;

-- ===== postings ==================================================================================
delete from clinical_postings where section_id like 'MBBS-4-2023-24-%';
-- 4-week postings: each group moves one department along the same cycle every month (21st to 20th)
with blocks (n, f, t) as (values
  (1, date '2026-09-21', date '2026-10-20'), (2, date '2026-10-21', date '2026-11-20'), (3, date '2026-11-21', date '2026-12-20'),
  (4, date '2026-12-21', date '2027-01-20'), (5, date '2027-01-21', date '2027-02-20'), (6, date '2027-02-21', date '2027-03-20'),
  (7, date '2027-03-21', date '2027-04-20')),
cells (g, n, code) as (values
  ('A',1,'GM'), ('A',2,'GS'), ('A',3,'OBG'), ('A',4,'ENT'), ('A',5,'OPH'), ('A',6,'ORT'), ('A',7,'PAE'),
  ('B',1,'GS'), ('B',2,'OBG'), ('B',3,'ENT'), ('B',4,'OPH'), ('B',5,'ORT'), ('B',6,'PAE'), ('B',7,'GM'),
  ('C',1,'OBG'), ('C',2,'ENT'), ('C',3,'OPH'), ('C',4,'ORT'), ('C',5,'PAE'), ('C',6,'GM'), ('C',7,'GS'),
  ('D',1,'ENT'), ('D',2,'OPH'), ('D',3,'ORT'), ('D',4,'PAE'), ('D',5,'GM'), ('D',6,'GS'), ('D',7,'OBG'),
  ('E',1,'OPH'), ('E',2,'ORT'), ('E',3,'PAE'), ('E',4,'GM'), ('E',5,'GS'), ('E',6,'OBG'), ('E',7,'ENT'),
  ('F',1,'ORT'), ('F',2,'PAE'), ('F',3,'GM'), ('F',4,'GS'), ('F',5,'OBG'), ('F',6,'ENT'), ('F',7,'OPH'),
  ('G',1,'PAE'), ('G',2,'GM'), ('G',3,'GS'), ('G',4,'OBG'), ('G',5,'ENT'), ('G',6,'OPH'), ('G',7,'ORT')),
-- 2-week postings, June-August 2026 (the sheet's "Jun 15 - Jul 01" etc.: each block ends the day before the next starts)
blocks2 (n, f, t) as (values
  (1, date '2026-06-01', date '2026-06-14'), (2, date '2026-06-15', date '2026-06-30'), (3, date '2026-07-01', date '2026-07-14'),
  (4, date '2026-07-15', date '2026-07-31'), (5, date '2026-08-01', date '2026-08-15')),
cells2 (g, n, code) as (values
  ('SA',1,'DVL'), ('SA',2,'PSY'), ('SA',3,'ANAES'), ('SA',4,'CAS'), ('SA',5,'ANAES'),
  ('SB',1,'ANAES'), ('SB',2,'CAS'), ('SB',3,'CAS'), ('SB',4,'DVL'), ('SB',5,'PSY'),
  ('SC',1,'CAS'), ('SC',2,'DVL'), ('SC',3,'ANAES'), ('SC',4,'PSY'), ('SC',5,'DVL'),
  ('SD',1,'DVL'), ('SD',2,'ANAES'), ('SD',3,'PSY'), ('SD',4,'DVL'), ('SD',5,'ANAES'),
  ('SE',1,'ANAES'), ('SE',2,'PSY'), ('SE',3,'DVL'), ('SE',4,'ANAES'), ('SE',5,'CAS')),
parts (g, f, t, code) as (
  select g, f, t, code from cells join blocks using (n)
  union all select g, f, t, code from cells2 join blocks2 using (n))
insert into clinical_postings (section_id, from_date, to_date, posting)
select 'MBBS-4-2023-24-' || g, f, t,
       case code when 'GM' then 'General Medicine' when 'GS' then 'General Surgery' when 'OBG' then 'Obstetrics & Gynaecology'
                 when 'ENT' then 'ENT' when 'OPH' then 'Ophthalmology' when 'ORT' then 'Orthopaedics' when 'PAE' then 'Paediatrics'
                 when 'DVL' then 'Dermatology (DVL)' when 'PSY' then 'Psychiatry' when 'ANAES' then 'Anaesthesia' when 'CAS' then 'Casualty' end
from parts;

-- ===== weekly pattern 1: academic time table, with the 2-week postings, 01.06.2026 - 15.08.2026 ===
-- Titles keep the sheet's teaching modes (L lecture, SGL/SGD small group, SDL self-directed, FA formative assessment).
-- A cell with two subjects ("ENT ... / DVL ...") alternates between them; the sheet does not say which week.
delete from timetable_slots where batch_id = 'MBBS-4-2023-24';
insert into timetable_slots (batch_id, section_id, weekday, period_id, subject, kind, span, weeks, title, valid_from, valid_to)
select 'MBBS-4-2023-24', null, s.wd, s.per, s.subj, s.kind, s.span, null, s.title, date '2026-06-01', date '2026-08-15'
from (values
  (1, 'M4P1', 'CLI', 'C', 1, null), (1, 'M4P2', 'ENT', 'L', 1, 'L + SDL · alternates with DVL (SGL + SDL)'), (1, 'M4P3', 'GME', 'L', 1, 'L + SDL'),
  (1, 'M4P4', 'GSU', 'T', 1, 'SGL'), (1, 'M4P5', 'GSU', 'F', 2, 'FA / SGD & SDL, AETCOM SDL'),
  (2, 'M4P1', 'CLI', 'C', 1, null), (2, 'M4P2', 'GME', 'L', 1, null), (2, 'M4P3', 'PAE', 'L', 1, 'alternates with DVL (L)'),
  (2, 'M4P4', 'GME', 'F', 3, 'FA / L / SGD / SDL'),
  (3, 'M4P1', 'CLI', 'C', 1, null), (3, 'M4P2', 'OPH', 'L', 1, 'L + SDL'), (3, 'M4P3', 'OBG', 'T', 1, 'SGL'),
  (3, 'M4P4', 'OBG', 'F', 3, 'FA / SGD & SDL / AETCOM'),
  (4, 'M4P1', 'CLI', 'C', 1, null), (4, 'M4P2', 'OBG', 'L', 1, 'L + SDL'), (4, 'M4P3', 'ORT', 'L', 1, 'L + SGL + SDL'),
  (4, 'M4P4', 'OPH', 'F', 3, 'FA / L + SGD + SDL'),
  (5, 'M4P1', 'CLI', 'C', 1, null), (5, 'M4P2', 'PAE', 'T', 1, 'SGL + SDL'), (5, 'M4P3', 'ANE', 'L', 1, 'L + SGL · alternates with Radiodiagnosis (L + SGL + SDL)'),
  (5, 'M4P4', 'ENT', 'F', 1, 'FA / SGL'), (5, 'M4P5', 'PSY', 'L', 2, 'L + SGL + SDL'),
  (6, 'M4P1', 'CLI', 'C', 1, null), (6, 'M4P2', 'RES', 'L', 1, 'L + SGL'), (6, 'M4P3', 'GSU', 'L', 1, 'L + SDL'),
  (6, 'M4P4', 'ANE', 'L', 3, 'L + SGD + SDL')
) s(wd, per, subj, kind, span, title);

-- ===== weekly pattern 2: clinical posting timetable, with the 4-week postings, 21.09.2026 - 20.04.2027 ===
-- Postings 9-12, lectures 12-1, 2-3, 3-4, SDL 4-4:30. Some Friday / Saturday periods depend on the week of the month.
insert into timetable_slots (batch_id, section_id, weekday, period_id, subject, kind, span, weeks, title, valid_from, valid_to)
select 'MBBS-4-2023-24', null, s.wd, s.per, s.subj, s.kind, s.span, s.weeks::smallint[], null, date '2026-09-21', date '2027-04-20'
from (values
  (1, 'M4P1', 'CLI', 'C', 2, null), (1, 'M4P3', 'GME', 'L', 1, null), (1, 'M4P4', 'GSU', 'L', 1, null), (1, 'M4P5', 'OBG', 'L', 1, null), (1, 'M4P6', 'GME', 'S', 1, null),
  (2, 'M4P1', 'CLI', 'C', 2, null), (2, 'M4P3', 'GSU', 'L', 1, null), (2, 'M4P4', 'GME', 'L', 1, null), (2, 'M4P5', 'PAE', 'L', 1, null), (2, 'M4P6', 'GSU', 'S', 1, null),
  (3, 'M4P1', 'CLI', 'C', 2, null), (3, 'M4P3', 'GME', 'L', 1, null), (3, 'M4P4', 'ORT', 'L', 1, null), (3, 'M4P5', 'GSU', 'L', 1, null), (3, 'M4P6', 'OBG', 'S', 1, null),
  (4, 'M4P1', 'CLI', 'C', 2, null), (4, 'M4P3', 'PAE', 'L', 1, null), (4, 'M4P4', 'OBG', 'L', 1, null), (4, 'M4P5', 'GME', 'L', 1, null), (4, 'M4P6', 'GME', 'S', 1, null),
  (5, 'M4P1', 'CLI', 'C', 2, null), (5, 'M4P3', 'ENT', 'L', 1, '{1,3,5}'), (5, 'M4P3', 'OPH', 'L', 1, '{2,4}'), (5, 'M4P4', 'OBG', 'L', 1, null),
  (5, 'M4P5', 'GSU', 'L', 1, '{1,2,3}'), (5, 'M4P5', 'GME', 'L', 1, '{4,5}'), (5, 'M4P6', 'ORT', 'S', 1, null),
  (6, 'M4P1', 'CLI', 'C', 2, null), (6, 'M4P3', 'DVL', 'L', 1, '{1,3}'), (6, 'M4P3', 'PSY', 'L', 1, '{2,4}'), (6, 'M4P3', 'GME', 'L', 1, '{5}'),
  (6, 'M4P4', 'ENT', 'L', 1, '{1}'), (6, 'M4P4', 'OPH', 'L', 1, '{2}'), (6, 'M4P4', 'ANE', 'L', 1, '{3,4}'), (6, 'M4P4', 'GSU', 'L', 1, '{5}'),
  (6, 'M4P5', 'OBG', 'L', 1, '{1,3,5}'), (6, 'M4P5', 'RAD', 'L', 1, '{2,4}'), (6, 'M4P6', 'OBG', 'S', 1, null)
) s(wd, per, subj, kind, span, weeks);
