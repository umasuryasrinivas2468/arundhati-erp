-- Timetable support + the real I MBBS 2026-27 timetable (final timetable dated 03.11.2026, signed by the HODs and Principal).
-- Idempotent. Applied automatically to the local database by scripts/localdb.mjs; run by hand on any other project.

-- ===== what the paper timetable needs that the first draft of the tables did not have ==========
alter table sections        add column if not exists roll_from int, add column if not exists roll_to int;    -- batch A = roll serial 1-50 ...
alter table timetable_slots add column if not exists weeks smallint[];                                      -- which Saturday of the month ({1}, {2,3,4}); null = every week
alter table timetable_slots add column if not exists span  smallint not null default 1 check (span between 1 and 6);  -- periods the slot covers (dissection = 2)
alter table timetable_slots add column if not exists title text;                                            -- label override: 'Dissection', 'Formative assessment'
alter table timetable_slots drop constraint if exists timetable_slots_kind_check;
alter table timetable_slots add constraint timetable_slots_kind_check
  check (kind in ('L','P','T','C','S','F','A'));    -- lecture, practical, tutorial/SGT, clinical, self-study, formative assessment, family adoption
-- clash guards now also distinguish "which Saturday" (2nd-Saturday Physiology and 1st-Saturday family adoption can share a room)
drop index if exists timetable_no_faculty_clash;
drop index if exists timetable_no_room_clash;
create unique index if not exists timetable_no_faculty_clash on timetable_slots (faculty_id, weekday, period_id, valid_from, coalesce(weeks, '{}')) where faculty_id is not null;
create unique index if not exists timetable_no_room_clash    on timetable_slots (room, weekday, period_id, valid_from, coalesce(weeks, '{}'))       where room is not null;

-- ===== bell schedule (as printed: 9-1 classes, lunch 1-2, practicals 2-4) =====================
insert into periods (id, seq, start_t, end_t, is_break, label) values
  ('P1', 1, '09:00', '10:00', false, null),
  ('P2', 2, '10:00', '11:00', false, null),
  ('P3', 3, '11:00', '12:00', false, null),
  ('P4', 4, '12:00', '13:00', false, null),
  ('LU', 5, '13:00', '14:00', true,  'Lunch'),
  ('P5', 6, '14:00', '15:00', false, null),
  ('P6', 7, '15:00', '16:00', false, null)
on conflict (id) do update set seq = excluded.seq, start_t = excluded.start_t, end_t = excluded.end_t, is_break = excluded.is_break, label = excluded.label;

-- What the timetable files (003-008) point at. A database loaded from a backup already has these rows (left as they are);
-- a new, empty one does not, and the inserts below would fail on their foreign keys.
insert into departments (id, name)
select d, d from unnest(array['ANAT','PHYS','BIOC','CMED','PATH','MICRO','PHARM','FMED','GM','GS','OBG','PAED','ORTH','ENT','OPH','DVL','PSY','PULM','RAD','ANAES','DENT','ER']) d
on conflict (id) do nothing;
insert into batches (id, program_id, study_year, academic_year, label, phase) values
  ('MBBS-1-2026-27', 'MBBS', 1, '2026-27', 'I MBBS (2026–27)',   'Phase I'),
  ('MBBS-2-2025-26', 'MBBS', 2, '2025-26', 'II MBBS (2025–26)',  'Phase II'),
  ('MBBS-3-2024-25', 'MBBS', 3, '2024-25', 'III MBBS (2024–25)', 'Phase III Part I'),
  ('MBBS-4-2023-24', 'MBBS', 4, '2023-24', 'IV MBBS (2023–24)',  'Phase III Part II')
on conflict do nothing;

insert into subjects (code, name, dept_id, color) values
  ('ANA', 'Anatomy',               'ANAT', 'info'),
  ('PHY', 'Physiology',            'PHYS', 'ok'),
  ('BIO', 'Biochemistry',          'BIOC', 'accent'),
  ('COM', 'Community Medicine (SPM)', 'CMED', 'warn')
on conflict (code) do update set name = excluded.name, dept_id = excluded.dept_id, color = excluded.color;

-- ===== I MBBS 2026-27: batches A / B / C by roll serial =========================================
insert into sections (id, batch_id, name, roll_from, roll_to) values
  ('MBBS-1-2026-27-A', 'MBBS-1-2026-27', 'A',   1,  50),
  ('MBBS-1-2026-27-B', 'MBBS-1-2026-27', 'B',  51, 100),
  ('MBBS-1-2026-27-C', 'MBBS-1-2026-27', 'C', 101, 150)
on conflict (id) do update set roll_from = excluded.roll_from, roll_to = excluded.roll_to;

-- ===== the weekly pattern ======================================================================
-- weekday 1 = Monday ... 6 = Saturday.  kind: L theory, P practical, T SGT/IT/tutorial, F formative assessment, A family adoption
delete from timetable_slots where batch_id = 'MBBS-1-2026-27' and valid_from = date '2026-11-03';

insert into timetable_slots (batch_id, section_id, weekday, period_id, subject, kind, span, weeks, title, valid_from) values
  -- Monday
  ('MBBS-1-2026-27', null, 1, 'P1', 'ANA', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 1, 'P2', 'PHY', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 1, 'P3', 'ANA', 'P', 2, null, 'Dissection', '2026-11-03'),
  ('MBBS-1-2026-27', 'MBBS-1-2026-27-A', 1, 'P5', 'ANA', 'P', 2, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', 'MBBS-1-2026-27-B', 1, 'P5', 'PHY', 'P', 2, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', 'MBBS-1-2026-27-C', 1, 'P5', 'BIO', 'P', 2, null, null, '2026-11-03'),
  -- Tuesday
  ('MBBS-1-2026-27', null, 2, 'P1', 'PHY', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 2, 'P2', 'ANA', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 2, 'P3', 'ANA', 'P', 2, null, 'Dissection', '2026-11-03'),
  ('MBBS-1-2026-27', 'MBBS-1-2026-27-B', 2, 'P5', 'ANA', 'P', 2, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', 'MBBS-1-2026-27-C', 2, 'P5', 'PHY', 'P', 2, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', 'MBBS-1-2026-27-A', 2, 'P5', 'BIO', 'P', 2, null, null, '2026-11-03'),
  -- Wednesday
  ('MBBS-1-2026-27', null, 3, 'P1', 'ANA', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 3, 'P2', 'BIO', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 3, 'P3', 'ANA', 'P', 2, null, 'Dissection', '2026-11-03'),
  ('MBBS-1-2026-27', 'MBBS-1-2026-27-C', 3, 'P5', 'ANA', 'P', 2, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', 'MBBS-1-2026-27-A', 3, 'P5', 'PHY', 'P', 2, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', 'MBBS-1-2026-27-B', 3, 'P5', 'BIO', 'P', 2, null, null, '2026-11-03'),
  -- Thursday (2-3 Physiology for everyone, 3-4 Anatomy SGT/IT/tutorial)
  ('MBBS-1-2026-27', null, 4, 'P1', 'ANA', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 4, 'P2', 'BIO', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 4, 'P3', 'ANA', 'P', 2, null, 'Dissection', '2026-11-03'),
  ('MBBS-1-2026-27', null, 4, 'P5', 'PHY', 'P', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 4, 'P6', 'ANA', 'T', 1, null, 'SGT / IT / Tutorial', '2026-11-03'),
  -- Friday (2-3 Physiology, 3-4 Physiology SGT/IT/tutorial)
  ('MBBS-1-2026-27', null, 5, 'P1', 'PHY', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 5, 'P2', 'COM', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 5, 'P3', 'BIO', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 5, 'P4', 'ANA', 'L', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 5, 'P5', 'PHY', 'P', 1, null, null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 5, 'P6', 'PHY', 'T', 1, null, 'SGT / IT / Tutorial', '2026-11-03'),
  -- Saturday: formative assessment (1st Sat Anatomy, 2nd Physiology, 3rd Biochemistry, 4th SPM)
  ('MBBS-1-2026-27', null, 6, 'P1', 'ANA', 'F', 1, '{1}', 'Formative assessment', '2026-11-03'),
  ('MBBS-1-2026-27', null, 6, 'P1', 'PHY', 'F', 1, '{2}', 'Formative assessment', '2026-11-03'),
  ('MBBS-1-2026-27', null, 6, 'P1', 'BIO', 'F', 1, '{3}', 'Formative assessment', '2026-11-03'),
  ('MBBS-1-2026-27', null, 6, 'P1', 'COM', 'F', 1, '{4}', 'Formative assessment', '2026-11-03'),
  -- 1st Saturday: family adoption 10am-1pm; other Saturdays: Physiology, Biochemistry, Anatomy theory
  ('MBBS-1-2026-27', null, 6, 'P2', 'COM', 'A', 3, '{1}', 'Family adoption programme', '2026-11-03'),
  ('MBBS-1-2026-27', null, 6, 'P2', 'PHY', 'L', 1, '{2,3,4}', null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 6, 'P3', 'BIO', 'L', 1, '{2,3,4}', null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 6, 'P4', 'ANA', 'L', 1, '{2,3,4}', null, '2026-11-03'),
  ('MBBS-1-2026-27', null, 6, 'P5', 'BIO', 'T', 1, null, 'SGT / Tutorials', '2026-11-03'),
  ('MBBS-1-2026-27', null, 6, 'P6', 'PHY', 'P', 1, null, null, '2026-11-03');
