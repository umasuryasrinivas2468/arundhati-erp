-- II MBBS 2025 batch timetable + clinical postings from 04.11.2026 (both sheets signed by the HODs and Principal).
-- Idempotent. Needs the batches from the data load (like 003).

-- ===== what II MBBS needs that 003 did not have ==================================================
-- 1. its own bell times (9:15 start, lunch 1:15-2:00): a period may belong to one batch; null = shared
alter table periods add column if not exists batch_id text references batches(id);
alter table periods drop constraint if exists periods_seq_key;
create unique index if not exists periods_seq on periods (coalesce(batch_id, ''), seq);
-- 2. two kinds of student groups: practical batches A/B/C (50 each) and clinical-posting groups A1..D2 (19 each)
alter table sections add column if not exists kind text not null default 'practical' check (kind in ('practical', 'clinical'));
-- 3. the monthly clinical-posting rotation: which department a group is posted to, by date
create table if not exists clinical_postings (
  id         bigserial primary key,
  section_id text not null references sections(id) on delete cascade,
  from_date  date not null,
  to_date    date not null check (to_date >= from_date),
  posting    text not null                       -- 'General Medicine', 'ENT' ...
);
create index if not exists clinical_postings_section on clinical_postings (section_id, from_date);
alter table clinical_postings enable row level security;

-- ===== bell schedule for II MBBS ===============================================================
insert into periods (id, seq, start_t, end_t, is_break, label, batch_id) values
  ('M2P1', 1, '09:15', '10:15', false, null,    'MBBS-2-2025-26'),
  ('M2P2', 2, '10:15', '11:15', false, null,    'MBBS-2-2025-26'),
  ('M2P3', 3, '11:15', '12:15', false, null,    'MBBS-2-2025-26'),
  ('M2P4', 4, '12:15', '13:15', false, null,    'MBBS-2-2025-26'),
  ('M2LU', 5, '13:15', '14:00', true,  'Lunch', 'MBBS-2-2025-26'),
  ('M2P5', 6, '14:00', '15:00', false, null,    'MBBS-2-2025-26'),
  ('M2P6', 7, '15:00', '16:00', false, null,    'MBBS-2-2025-26')
on conflict (id) do update set seq = excluded.seq, start_t = excluded.start_t, end_t = excluded.end_t,
  is_break = excluded.is_break, label = excluded.label, batch_id = excluded.batch_id;

insert into subjects (code, name, dept_id, color) values
  ('PAT', 'Pathology',          'PATH',  'bad'),
  ('PHA', 'Pharmacology',       'PHARM', 'ok'),
  ('MIC', 'Microbiology',       'MICRO', 'info'),
  ('CLI', 'Clinical posting',   null,    'accent'),
  ('OBG', 'Obstetrics & Gynaecology', 'OBG', null),
  ('GSU', 'General Surgery',    'GS',    null),
  ('GME', 'General Medicine',   'GM',    null),
  ('FMT', 'Forensic Medicine',  'FMED',  null)
on conflict (code) do update set name = excluded.name, dept_id = excluded.dept_id, color = excluded.color;

-- ===== groups ==================================================================================
insert into sections (id, batch_id, name, roll_from, roll_to, kind) values
  ('MBBS-2-2025-26-A',  'MBBS-2-2025-26', 'A',    1,  50, 'practical'),
  ('MBBS-2-2025-26-B',  'MBBS-2-2025-26', 'B',   51, 100, 'practical'),
  ('MBBS-2-2025-26-C',  'MBBS-2-2025-26', 'C',  101, 150, 'practical'),
  -- clinical groups: 19 each (D2 17), assumed to run in roll order
  ('MBBS-2-2025-26-A1', 'MBBS-2-2025-26', 'A1',   1,  19, 'clinical'),
  ('MBBS-2-2025-26-A2', 'MBBS-2-2025-26', 'A2',  20,  38, 'clinical'),
  ('MBBS-2-2025-26-B1', 'MBBS-2-2025-26', 'B1',  39,  57, 'clinical'),
  ('MBBS-2-2025-26-B2', 'MBBS-2-2025-26', 'B2',  58,  76, 'clinical'),
  ('MBBS-2-2025-26-C1', 'MBBS-2-2025-26', 'C1',  77,  95, 'clinical'),
  ('MBBS-2-2025-26-C2', 'MBBS-2-2025-26', 'C2',  96, 114, 'clinical'),
  ('MBBS-2-2025-26-D1', 'MBBS-2-2025-26', 'D1', 115, 133, 'clinical'),
  ('MBBS-2-2025-26-D2', 'MBBS-2-2025-26', 'D2', 134, 150, 'clinical')
on conflict (id) do update set roll_from = excluded.roll_from, roll_to = excluded.roll_to, kind = excluded.kind;

-- ===== clinical postings: each month has two rows on the sheet = 1st-15th and 16th-end ===========
delete from clinical_postings where section_id like 'MBBS-2-2025-26-%';
insert into clinical_postings (section_id, from_date, to_date, posting)
select 'MBBS-2-2025-26-' || g.name, p.f::date, p.t::date,
       case g.code when 'GM' then 'General Medicine' when 'SURG' then 'General Surgery' when 'OBGY' then 'Obstetrics & Gynaecology'
                   when 'PEADS' then 'Paediatrics' when 'OPH' then 'Ophthalmology' when 'CM' then 'Community Medicine' else g.code end
from (values
  --  from         to            A1      A2      B1      B2      C1      C2      D1      D2
  ('2026-11-04', '2026-11-15', array['GM',   'GM',   'ENT',  'PEADS','SURG', 'SURG', 'CM',   'OPH']),
  ('2026-11-16', '2026-11-30', array['GM',   'GM',   'ENT',  'PEADS','SURG', 'SURG', 'CM',   'OPH']),
  ('2026-12-01', '2026-12-15', array['GM',   'GM',   'PEADS','ENT',  'SURG', 'SURG', 'OPH',  'CM']),
  ('2026-12-16', '2026-12-31', array['GM',   'GM',   'PEADS','ENT',  'OBGY', 'OBGY', 'OPH',  'CM']),
  ('2027-01-01', '2027-01-15', array['CM',   'PEADS','SURG', 'SURG', 'OBGY', 'OBGY', 'ENT',  'PEADS']),
  ('2027-01-16', '2027-01-31', array['CM',   'PEADS','SURG', 'SURG', 'OBGY', 'OBGY', 'ENT',  'PEADS']),
  ('2027-02-01', '2027-02-15', array['OPH',  'CM',   'SURG', 'SURG', 'GM',   'GM',   'PEADS','ENT']),
  ('2027-02-16', '2027-02-28', array['OPH',  'CM',   'OBGY', 'OBGY', 'GM',   'GM',   'PEADS','ENT']),
  ('2027-03-01', '2027-03-15', array['ENT',  'OPH',  'OBGY', 'OBGY', 'GM',   'GM',   'SURG', 'SURG']),
  ('2027-03-16', '2027-03-31', array['ENT',  'OPH',  'OBGY', 'OBGY', 'GM',   'GM',   'SURG', 'SURG']),
  ('2027-04-01', '2027-04-15', array['PEADS','ENT',  'GM',   'GM',   'CM',   'OPH',  'SURG', 'SURG']),
  ('2027-04-16', '2027-04-30', array['PEADS','ENT',  'GM',   'GM',   'CM',   'OPH',  'OBGY', 'OBGY']),
  -- (no May on the sheet)
  ('2027-06-01', '2027-06-15', array['SURG', 'SURG', 'GM',   'GM',   'OPH',  'CM',   'OBGY', 'OBGY']),
  ('2027-06-16', '2027-06-30', array['SURG', 'SURG', 'GM',   'GM',   'OPH',  'CM',   'OBGY', 'OBGY']),
  ('2027-07-01', '2027-07-15', array['SURG', 'SURG', 'CM',   'OPH',  'ENT',  'PEADS','GM',   'GM']),
  ('2027-07-16', '2027-07-31', array['OBGY', 'OBGY', 'CM',   'OPH',  'ENT',  'PEADS','GM',   'GM']),
  ('2027-08-01', '2027-08-15', array['OBGY', 'OBGY', 'OPH',  'CM',   'PEADS','ENT',  'GM',   'GM']),
  ('2027-08-16', '2027-08-31', array['OBGY', 'OBGY', 'OPH',  'CM',   'PEADS','ENT',  'GM',   'GM'])
) p(f, t, d)
cross join lateral unnest(array['A1','A2','B1','B2','C1','C2','D1','D2'], p.d) g(name, code);

-- ===== the weekly pattern ======================================================================
delete from timetable_slots where batch_id = 'MBBS-2-2025-26' and valid_from = date '2026-11-04';
insert into timetable_slots (batch_id, section_id, weekday, period_id, subject, kind, span, weeks, title, valid_from)
select 'MBBS-2-2025-26', case when s.sec is null then null else 'MBBS-2-2025-26-' || s.sec end,
       s.wd, s.per, s.subj, s.kind, s.span, s.weeks::smallint[], s.title, date '2026-11-04'
from (values
  -- 9:15-10:15 theory
  (1, 'M2P1', 'MIC', 'L', 1, null, null, null), (2, 'M2P1', 'PAT', 'L', 1, null, null, null), (3, 'M2P1', 'PHA', 'L', 1, null, null, null),
  (4, 'M2P1', 'PAT', 'L', 1, null, null, null), (5, 'M2P1', 'PHA', 'L', 1, null, null, null), (6, 'M2P1', 'MIC', 'L', 1, null, null, null),
  -- 10:15-1:15 clinical postings Mon-Fri (department comes from clinical_postings)
  (1, 'M2P2', 'CLI', 'C', 3, null, null, null), (2, 'M2P2', 'CLI', 'C', 3, null, null, null), (3, 'M2P2', 'CLI', 'C', 3, null, null, null),
  (4, 'M2P2', 'CLI', 'C', 3, null, null, null), (5, 'M2P2', 'CLI', 'C', 3, null, null, null),
  -- 2-4 practicals by batch: Mon A-PH B-PA C-MI, Tue B-PH C-PA A-MI, Wed C-PH A-PA B-MI
  (1, 'M2P5', 'PHA', 'P', 2, null, null, 'A'), (1, 'M2P5', 'PAT', 'P', 2, null, null, 'B'), (1, 'M2P5', 'MIC', 'P', 2, null, null, 'C'),
  (2, 'M2P5', 'PHA', 'P', 2, null, null, 'B'), (2, 'M2P5', 'PAT', 'P', 2, null, null, 'C'), (2, 'M2P5', 'MIC', 'P', 2, null, null, 'A'),
  (3, 'M2P5', 'PHA', 'P', 2, null, null, 'C'), (3, 'M2P5', 'PAT', 'P', 2, null, null, 'A'), (3, 'M2P5', 'MIC', 'P', 2, null, null, 'B'),
  -- Thu 2-4 Microbiology, Fri 2-4 Pathology: 1st FA, 2nd SGL/T (IT in alternate months), 3rd AETCOM, other weeks SGL/T
  (4, 'M2P5', 'MIC', 'F', 2, '{1}',   'Formative assessment', null),
  (4, 'M2P5', 'MIC', 'T', 2, '{2}',   'SGL / Tutorial (internal assessment in alternate months)', null),
  (4, 'M2P5', 'MIC', 'T', 2, '{3}',   'AETCOM', null),
  (4, 'M2P5', 'MIC', 'T', 2, '{4,5}', 'SGL / Tutorial', null),
  (5, 'M2P5', 'PAT', 'F', 2, '{1}',   'Formative assessment', null),
  (5, 'M2P5', 'PAT', 'T', 2, '{2}',   'SGL / Tutorial (internal assessment in alternate months)', null),
  (5, 'M2P5', 'PAT', 'T', 2, '{3}',   'AETCOM', null),
  (5, 'M2P5', 'PAT', 'T', 2, '{4,5}', 'SGL / Tutorial', null),
  -- Saturday 10:15-1:15: 1st OBG / GM / FMT, 2nd family adoption, 3rd & 4th GS / CM / FMT
  (6, 'M2P2', 'OBG', 'L', 1, '{1}',   null, null), (6, 'M2P2', 'GSU', 'L', 1, '{3,4}', null, null),
  (6, 'M2P3', 'GME', 'L', 1, '{1}',   null, null), (6, 'M2P3', 'COM', 'L', 1, '{3,4}', null, null),
  (6, 'M2P4', 'FMT', 'L', 1, '{1,3,4}', null, null),
  (6, 'M2P2', 'COM', 'A', 3, '{2}',   'Family adoption programme', null),
  -- Saturday 2-4 Pharmacology: 1st FA, 3rd AETCOM, 4th SGL/T (IT in alternate months), other weeks SGL/T
  (6, 'M2P5', 'PHA', 'F', 2, '{1}',   'Formative assessment', null),
  (6, 'M2P5', 'PHA', 'T', 2, '{2,5}', 'SGL / Tutorial', null),
  (6, 'M2P5', 'PHA', 'T', 2, '{3}',   'AETCOM', null),
  (6, 'M2P5', 'PHA', 'T', 2, '{4}',   'SGL / Tutorial (internal assessment in alternate months)', null)
) s(wd, per, subj, kind, span, weeks, title, sec);
