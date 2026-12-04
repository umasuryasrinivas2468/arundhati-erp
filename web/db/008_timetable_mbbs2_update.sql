-- II MBBS (2025-26) timetable corrections, from the college (04.12.2026). Idempotent.
--   * 5th Saturday 10:15-1:15 follows the 1st Saturday's syllabus: OBG, General Medicine, Forensic Medicine.
--   * Thursday, Friday and Saturday 2-4 are the subject every week (Microbiology, Pathology, Pharmacology):
--     no per-week FA / SGL / AETCOM split.
delete from timetable_slots
where batch_id = 'MBBS-2-2025-26' and valid_from = date '2026-11-04'
  and ((weekday = 6 and period_id in ('M2P2', 'M2P3', 'M2P4')) or (weekday in (4, 5, 6) and period_id = 'M2P5'));

insert into timetable_slots (batch_id, section_id, weekday, period_id, subject, kind, span, weeks, title, valid_from)
select 'MBBS-2-2025-26', null, s.wd, s.per, s.subj, s.kind, s.span, s.weeks::smallint[], s.title, date '2026-11-04'
from (values
  -- Saturday 10:15-1:15: 1st and 5th OBG / GM / FMT, 2nd family adoption, 3rd and 4th GS / CM / FMT
  (6, 'M2P2', 'OBG', 'L', 1, '{1,5}', null), (6, 'M2P2', 'GSU', 'L', 1, '{3,4}', null),
  (6, 'M2P3', 'GME', 'L', 1, '{1,5}', null), (6, 'M2P3', 'COM', 'L', 1, '{3,4}', null),
  (6, 'M2P4', 'FMT', 'L', 1, '{1,3,4,5}', null),
  (6, 'M2P2', 'COM', 'A', 3, '{2}', 'Family adoption programme'),
  -- 2-4: the same subject every week
  (4, 'M2P5', 'MIC', 'L', 2, null, null),
  (5, 'M2P5', 'PAT', 'L', 2, null, null),
  (6, 'M2P5', 'PHA', 'L', 2, null, null)
) s(wd, per, subj, kind, span, weeks, title);
