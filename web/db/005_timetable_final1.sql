-- Final MBBS Part I (2024-25 batch) timetable + clinical postings, effective 12.10.2026 (both sheets dated 12.11.2026).
-- Idempotent. Needs the batches from the data load (like 003).

-- Batch A is "Roll Nos. 23-04 to 24-17": it starts in the 2023 series, so ranges can hold full roll numbers
-- (the app compares the full roll number when a range is > 999, else the last 3 digits).
alter table sections alter column roll_from type bigint, alter column roll_to type bigint;
-- 'X' = activity (sports)
alter table timetable_slots drop constraint if exists timetable_slots_kind_check;
alter table timetable_slots add constraint timetable_slots_kind_check check (kind in ('L','P','T','C','S','F','A','X'));

insert into periods (id, seq, start_t, end_t, is_break, label, batch_id) values
  ('M3P1', 1, '09:15', '10:15', false, null,    'MBBS-3-2024-25'),
  ('M3P2', 2, '10:15', '11:15', false, null,    'MBBS-3-2024-25'),
  ('M3P3', 3, '11:15', '12:15', false, null,    'MBBS-3-2024-25'),
  ('M3P4', 4, '12:15', '13:15', false, null,    'MBBS-3-2024-25'),
  ('M3LU', 5, '13:15', '14:00', true,  'Lunch', 'MBBS-3-2024-25'),
  ('M3P5', 6, '14:00', '15:00', false, null,    'MBBS-3-2024-25'),
  ('M3P6', 7, '15:00', '16:00', false, null,    'MBBS-3-2024-25')
on conflict (id) do update set seq = excluded.seq, start_t = excluded.start_t, end_t = excluded.end_t,
  is_break = excluded.is_break, label = excluded.label, batch_id = excluded.batch_id;

insert into subjects (code, name, dept_id, color) values
  ('ENT', 'ENT',            'ENT',  'info'),
  ('OPH', 'Ophthalmology',  'OPH',  'ok'),
  ('PAE', 'Paediatrics',    'PAED', 'bad'),
  ('SPO', 'Sports',         null,   null)
on conflict (code) do update set name = excluded.name, dept_id = excluded.dept_id, color = excluded.color;
update subjects set color = 'warn' where code = 'COM' and color is null;

-- ===== clinical batches A-F (the sheet's roll ranges) ==========================================
insert into sections (id, batch_id, name, roll_from, roll_to, kind) values
  ('MBBS-3-2024-25-A', 'MBBS-3-2024-25', 'A', 2301052004, 2401052017, 'clinical'),
  ('MBBS-3-2024-25-B', 'MBBS-3-2024-25', 'B', 2401052018, 2401052044, 'clinical'),
  ('MBBS-3-2024-25-C', 'MBBS-3-2024-25', 'C', 2401052045, 2401052071, 'clinical'),
  ('MBBS-3-2024-25-D', 'MBBS-3-2024-25', 'D', 2401052072, 2401052098, 'clinical'),
  ('MBBS-3-2024-25-E', 'MBBS-3-2024-25', 'E', 2401052099, 2401052124, 'clinical'),
  ('MBBS-3-2024-25-F', 'MBBS-3-2024-25', 'F', 2401052125, 2401052150, 'clinical')
on conflict (id) do update set roll_from = excluded.roll_from, roll_to = excluded.roll_to, kind = excluded.kind;

-- ===== clinical postings: 10 four-week blocks. A cell is one posting, two postings = 2 + 2 weeks,
-- "3 week X + 1 week Y" = 3 + 1 weeks. Block 8 dates may change with the KNRUHS summer-vacation circular.
delete from clinical_postings where section_id like 'MBBS-3-2024-25-%';
with blocks (n, f, t) as (values
  (1, date '2026-10-12', date '2026-11-07'), (2, date '2026-11-09', date '2026-12-05'), (3, date '2026-12-07', date '2027-01-02'),
  (4, date '2027-01-04', date '2027-01-30'), (5, date '2027-02-01', date '2027-02-28'), (6, date '2027-03-01', date '2027-03-28'),
  (7, date '2027-03-29', date '2027-04-24'), (8, date '2027-04-26', date '2027-05-22'), (9, date '2027-05-24', date '2027-06-19'),
  (10, date '2027-06-21', date '2027-07-17')),
-- cell: 'X' = 4 weeks of X; 'X/Y' = 2 weeks X then 2 weeks Y; 'X+Y' = 3 weeks X then 1 week Y
cells (g, n, cell) as (values
  ('A',1,'COM'), ('A',2,'OPH'), ('A',3,'ENT'), ('A',4,'GS'), ('A',5,'OBGY+GS'), ('A',6,'GM+CAS'), ('A',7,'PAED/PSY'), ('A',8,'ORTHO'), ('A',9,'DVL/CAS'), ('A',10,'RAD/ANAES'),
  ('B',1,'RAD/ANAES'), ('B',2,'COM'), ('B',3,'OPH'), ('B',4,'ENT'), ('B',5,'GS'), ('B',6,'OBGY+GS'), ('B',7,'GM+CAS'), ('B',8,'PAED'), ('B',9,'PSY/ORTHO'), ('B',10,'DVL/CAS'),
  ('C',1,'GM+CAS'), ('C',2,'RAD/ANAES'), ('C',3,'COM'), ('C',4,'OPH'), ('C',5,'ENT'), ('C',6,'GS'), ('C',7,'OBGY+GS'), ('C',8,'CAS'), ('C',9,'PAED/PSY'), ('C',10,'ORTHO/DVL'),
  ('D',1,'OBGY+GS'), ('D',2,'ORTHO/RAD'), ('D',3,'ANAES/CAS'), ('D',4,'COM'), ('D',5,'OPH'), ('D',6,'ENT'), ('D',7,'GS'), ('D',8,'DVL'), ('D',9,'GM+CAS'), ('D',10,'PAED/PSY'),
  ('E',1,'DVL/CAS'), ('E',2,'OBGY+GS'), ('E',3,'PAED/PSY'), ('E',4,'ORTHO/RAD'), ('E',5,'COM'), ('E',6,'OPH'), ('E',7,'ENT'), ('E',8,'ANAES'), ('E',9,'GS'), ('E',10,'GM+CAS'),
  ('F',1,'ENT'), ('F',2,'CAS/ORTHO'), ('F',3,'OBGY+GS'), ('F',4,'PAED/PSY'), ('F',5,'GM+CAS'), ('F',6,'COM'), ('F',7,'OPH'), ('F',8,'RAD'), ('F',9,'ANAES/DVL'), ('F',10,'GS')),
parts (g, f, t, code) as (
  select g, f, t, cell from cells join blocks using (n) where cell !~ '[/+]'
  union all select g, f, f + 13, split_part(cell, '/', 1) from cells join blocks using (n) where cell like '%/%'
  union all select g, f + 14, t, split_part(cell, '/', 2) from cells join blocks using (n) where cell like '%/%'
  union all select g, f, f + 20, split_part(cell, '+', 1) from cells join blocks using (n) where cell like '%+%'
  union all select g, f + 21, t, split_part(cell, '+', 2) from cells join blocks using (n) where cell like '%+%')
insert into clinical_postings (section_id, from_date, to_date, posting)
select 'MBBS-3-2024-25-' || g, f, t,
       case code when 'COM' then 'Community Medicine' when 'OPH' then 'Ophthalmology' when 'ENT' then 'ENT'
                 when 'GS' then 'General Surgery' when 'GM' then 'General Medicine' when 'OBGY' then 'Obstetrics & Gynaecology'
                 when 'CAS' then 'Casualty' when 'PAED' then 'Paediatrics' when 'PSY' then 'Psychiatry' when 'ORTHO' then 'Orthopaedics'
                 when 'DVL' then 'Dermatology (DVL)' when 'RAD' then 'Radiodiagnosis' when 'ANAES' then 'Anaesthesia' end
from parts;

-- ===== the weekly pattern ======================================================================
-- AETCOM slots: after the 31 AETCOM lectures the department teaches its own subject in that slot (ENT's goes to Community Medicine).
delete from timetable_slots where batch_id = 'MBBS-3-2024-25' and valid_from = date '2026-10-12';
insert into timetable_slots (batch_id, section_id, weekday, period_id, subject, kind, span, weeks, title, valid_from)
select 'MBBS-3-2024-25', null, s.wd, s.per, s.subj, s.kind, s.span, s.weeks::smallint[], s.title, date '2026-10-12'
from (values
  -- Monday-Friday: 9:15 theory, 10:15-1:15 clinical postings, 2-3 and 3-4 theory
  (1, 'M3P1', 'FMT', 'L', 1, null, null), (1, 'M3P2', 'CLI', 'C', 3, null, null), (1, 'M3P5', 'COM', 'L', 1, null, null), (1, 'M3P6', 'GME', 'L', 1, null, null),
  (2, 'M3P1', 'OBG', 'L', 1, null, null), (2, 'M3P2', 'CLI', 'C', 3, null, null), (2, 'M3P5', 'COM', 'L', 1, null, null), (2, 'M3P6', 'GME', 'L', 1, null, 'alternates with General Surgery'),
  (3, 'M3P1', 'ENT', 'L', 1, null, null), (3, 'M3P2', 'CLI', 'C', 3, null, null), (3, 'M3P5', 'FMT', 'L', 1, null, null), (3, 'M3P6', 'COM', 'L', 1, null, null),
  (4, 'M3P1', 'GSU', 'L', 1, null, null), (4, 'M3P2', 'CLI', 'C', 3, null, null), (4, 'M3P5', 'OPH', 'L', 1, null, null), (4, 'M3P6', 'PAE', 'L', 1, null, null),
  (5, 'M3P1', 'OPH', 'L', 1, null, null), (5, 'M3P2', 'CLI', 'C', 3, null, null), (5, 'M3P5', 'FMT', 'L', 1, null, 'AETCOM'), (5, 'M3P6', 'ENT', 'L', 1, null, null),
  -- 1st Saturday
  (6, 'M3P1', 'ENT', 'L', 1, '{1}', null), (6, 'M3P2', 'OPH', 'L', 1, '{1}', null), (6, 'M3P3', 'PAE', 'L', 1, '{1}', null), (6, 'M3P4', 'OBG', 'L', 1, '{1}', null),
  (6, 'M3P5', 'COM', 'L', 1, '{1}', 'AETCOM'), (6, 'M3P6', 'COM', 'L', 1, '{1}', null),
  -- 2nd Saturday
  (6, 'M3P1', 'ENT', 'L', 1, '{2}', null), (6, 'M3P2', 'OPH', 'L', 1, '{2}', null), (6, 'M3P3', 'COM', 'L', 1, '{2}', null), (6, 'M3P4', 'OBG', 'L', 1, '{2}', null),
  (6, 'M3P5', 'ENT', 'L', 1, '{2}', 'AETCOM'), (6, 'M3P6', 'GSU', 'L', 1, '{2}', null),
  -- 3rd Saturday
  (6, 'M3P1', 'ENT', 'F', 1, '{3}', 'Formative assessment'), (6, 'M3P2', 'OPH', 'F', 1, '{3}', 'Formative assessment'), (6, 'M3P3', 'PAE', 'L', 1, '{3}', null), (6, 'M3P4', 'OBG', 'L', 1, '{3}', null),
  (6, 'M3P5', 'OPH', 'L', 1, '{3}', 'AETCOM'), (6, 'M3P6', 'ENT', 'L', 1, '{3}', null),
  -- 4th Saturday: family adoption 9:15-12:15, Community Medicine assessment, sports
  (6, 'M3P1', 'COM', 'A', 3, '{4}', 'Family adoption programme'), (6, 'M3P4', 'COM', 'F', 1, '{4}', 'Formative assessment'),
  (6, 'M3P5', 'SPO', 'X', 2, '{4}', null),
  -- 5th Saturday
  (6, 'M3P1', 'GME', 'L', 1, '{5}', null), (6, 'M3P2', 'GSU', 'L', 1, '{5}', null), (6, 'M3P3', 'PAE', 'L', 1, '{5}', null), (6, 'M3P4', 'OBG', 'L', 1, '{5}', null),
  (6, 'M3P5', 'COM', 'L', 1, '{5}', null), (6, 'M3P6', 'OPH', 'L', 1, '{5}', null)
) s(wd, per, subj, kind, span, weeks, title);
