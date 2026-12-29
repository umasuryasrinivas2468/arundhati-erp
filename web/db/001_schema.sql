-- CampusHub AIMS — relational schema v1 (replaces the single-jsonb-row erp_state).
-- Built from the real data in the 2 Dec 2026 backup (4 programmes, 995 users, 5,926 attendance rows).
--
-- *** TEST PROJECT ONLY. Do not run on the live project until the owner says so. ***
-- Run once in the Supabase SQL editor (idempotent: safe to re-run). Then load data with
--   node scripts/migrate-to-tables.mjs <backup.json>
--
-- Access model: server only (service role). RLS is enabled with no policies, so the browser
-- (anon/authenticated keys) can read nothing directly. Same trust model as today.

-- ===== ORG ====================================================================
create table if not exists departments (
  id         text primary key,                 -- existing codes: ANAT, PHYS, OT ...
  name       text not null,                    -- set to the code at load; rename in admin later
  created_at timestamptz not null default now()
);

create table if not exists programs (          -- MBBS and the allied courses found in the roster
  id    text primary key,                      -- MBBS | BPT | MLT | NURS
  name  text not null,
  years smallint not null
);
insert into programs (id, name, years) values
  ('MBBS','MBBS',4),('BPT','Bachelor of Physiotherapy',4),('MLT','Medical Lab Technology',3),('NURS','Nursing',4)
on conflict (id) do nothing;

create table if not exists batches (           -- one cohort in one study year, e.g. "II MBBS (2025–26)"
  id            text primary key,              -- 'MBBS-2-2025-26'
  program_id    text not null references programs(id),
  study_year    smallint not null check (study_year between 1 and 6),
  academic_year text not null,                 -- '2025-26'
  label         text not null unique,          -- exactly what the app shows today
  phase         text                           -- MBBS CBME phase, derived from study_year; null for others
);
create index if not exists batches_program on batches (program_id, study_year);

create table if not exists sections (          -- not in today's data; ready for timetables when needed
  id        text primary key,
  batch_id  text not null references batches(id),
  name      text not null,
  unique (batch_id, name)
);

-- ===== PEOPLE =================================================================
create table if not exists users (
  emp_id          text primary key,            -- roll number for students, staff code for staff (unchanged)
  username        text not null,
  name            text not null,
  role            text not null check (role in ('admin','principal','dean','hod','faculty','hr','student')),
  designation     text,
  email           text,
  phone           text,
  dept_id         text references departments(id),
  -- students
  program_id      text references programs(id),
  batch_id        text references batches(id),
  roll_no         text,
  fee_category    text,                        -- A | B | C
  quota           text,                        -- Management | Convener
  -- staff / HR
  company         text,                        -- AIMS-COLLEGE | AIMS-DOCTORS | AIMS-OTHER STAFF
  leave_category  text check (leave_category in ('teaching','nonteaching','doctor')),
  reports_to      text,
  timings         text,                        -- shift, e.g. '9.00Am to 4.00PM'
  join_date       date,
  status          text not null default 'active' check (status in ('active','on-leave','resigned','terminated')),
  extra           jsonb not null default '{}', -- anything not modelled yet (e.g. 'cls')
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists users_username on users (lower(username));
create index if not exists users_role_dept on users (role, dept_id);
create index if not exists users_batch on users (batch_id) where role = 'student';

create table if not exists user_credentials (  -- never returned to the browser; hashed, not plaintext
  emp_id         text primary key references users(emp_id) on delete cascade,
  password_hash  text not null,                -- scrypt$N$r$p$salt$hash
  must_change    boolean not null default false,
  changed_at     timestamptz
);

-- ===== ATTENDANCE =============================================================
create table if not exists attendance_imports (
  id         text primary key,                 -- existing upload ids (UP-...)
  file_name  text,
  from_date  date, to_date date,
  rows       int,
  replaced   int,
  by_emp_id  text,
  at         timestamptz not null default now(),
  extra      jsonb not null default '{}'
);

create table if not exists attendance (
  emp_id     text not null references users(emp_id),
  date       date not null,
  status     text not null check (status in ('P','A','L','HD','OD')),
  in_time    time,
  out_time   time,
  import_id  text references attendance_imports(id) on delete set null,
  extra      jsonb not null default '{}',      -- e.g. { regularized: '<id>' }
  primary key (emp_id, date)
);
create index if not exists attendance_date on attendance (date);
-- past ~5M rows: convert to PARTITION BY RANGE (date), one partition per month.

-- Biometric rows whose code matches no employee (11 codes in the 2 Dec backup). Kept, not dropped:
-- once HR adds the person, move the rows into attendance.
create table if not exists attendance_unmatched (
  emp_code  text not null,
  date      date not null,
  status    text not null,
  in_time   time, out_time time,
  import_id text,
  primary key (emp_code, date)
);

-- ===== LEAVE ==================================================================
create table if not exists leave_types (
  code  text primary key,
  name  text not null,
  quota numeric(5,1)                           -- null = unlimited
);
insert into leave_types values ('CL','Casual Leave',24),('CCL','Compensatory Casual Leave',null),('AL','Annual Leave',8),('OD','On Duty',null),('LOP','Loss of Pay',null)
on conflict (code) do nothing;

create table if not exists leaves (
  id         text primary key,
  emp_id     text not null references users(emp_id),
  type       text not null references leave_types(code),
  from_date  date not null,
  to_date    date not null,
  half_day   boolean not null default false,
  reason     text,
  status     text not null check (status in ('Pending HOD','Pending Principal','Approved','Rejected','Cancelled')),
  version    int  not null default 1,
  extra      jsonb not null default '{}',      -- approval history, applied-at and any other app fields
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (to_date >= from_date)
);
create index if not exists leaves_emp_status on leaves (emp_id, status);

create table if not exists leave_events (      -- one row per workflow step
  id        bigserial primary key,
  leave_id  text not null references leaves(id) on delete cascade,
  actor     text references users(emp_id),
  action    text not null,                     -- applied | hod_approved | principal_approved | rejected | cancelled
  note      text,
  at        timestamptz not null default now()
);

-- ===== COMMUNICATION ==========================================================
create table if not exists announcements (
  id         text primary key,
  title      text not null,
  body       text,
  priority   text,
  by_emp_id  text,
  at         timestamptz not null default now(),
  pdf        jsonb,                            -- { name, size, url }; the file itself is in Storage bucket 'announcements'
  extra      jsonb not null default '{}'
);
create table if not exists announcement_audience (
  announcement_id text not null references announcements(id) on delete cascade,
  audience        text not null,               -- 'all' | a role | a dept code | a batch id
  primary key (announcement_id, audience)
);
create table if not exists notifications (
  id        text primary key,
  user_id   text not null references users(emp_id) on delete cascade,
  text      text not null,
  sub       text,
  link      text,
  priority  text,
  read_at   timestamptz,
  at        timestamptz not null default now(),
  extra     jsonb not null default '{}'
);
create index if not exists notifications_user on notifications (user_id, at desc);

-- ===== FEES ===================================================================
create table if not exists fee_structures (
  id            bigserial primary key,
  program_id    text not null references programs(id),
  category      text not null,
  academic_year text not null,
  annual        numeric(12,2) not null check (annual >= 0),
  unique (program_id, category, academic_year)
);
create table if not exists fee_payments (      -- Fees is "Coming soon" in the app (0 rows), so only the id and student
  id       text primary key,                   -- are typed for now; the rest lives in extra until the fee feature is built.
  roll_no  text,
  extra    jsonb not null default '{}'
);
create index if not exists fee_payments_roll on fee_payments (roll_no);

-- ===== HR =====================================================================
create table if not exists regularizations (
  id text primary key, emp_id text not null references users(emp_id),
  date date, reason text, proof jsonb,         -- proof: { name, size, type, url } (file in Storage 'hr-files')
  status text not null default 'Pending' check (status in ('Pending','Approved','Rejected')),
  acted_by text, acted_at timestamptz, remark text,
  at timestamptz not null default now(),
  extra jsonb not null default '{}'
);
create table if not exists reviews (
  id text primary key, emp_id text not null references users(emp_id),
  period text, rating smallint check (rating between 1 and 5), comments text,
  by_emp_id text, at timestamptz not null default now(),
  extra jsonb not null default '{}'
);
create table if not exists hr_documents (
  id text primary key, emp_id text not null references users(emp_id),
  type text, title text, file jsonb,           -- file: { name, size, type, url }
  by_emp_id text, at timestamptz not null default now(),
  extra jsonb not null default '{}'
);

-- ===== TIMETABLE + ACADEMIC CALENDAR =========================================
create table if not exists subjects (
  code text primary key, name text not null, dept_id text references departments(id), color text
);
create table if not exists rooms (
  code text primary key, name text not null, kind text          -- lecture hall | lab | ward | ground
);
create table if not exists periods (           -- the bell schedule, admin-editable
  id       text primary key,                   -- P1..P6, BR, LU
  seq      smallint not null unique,
  start_t  time not null,
  end_t    time not null check (end_t > start_t),
  is_break boolean not null default false,
  label    text
);
create table if not exists timetable_slots (   -- the weekly pattern; a new term = new rows
  id          bigserial primary key,
  batch_id    text not null references batches(id),
  section_id  text references sections(id),   -- null = whole batch
  weekday     smallint not null check (weekday between 1 and 6),   -- 1 = Monday
  period_id   text not null references periods(id),
  subject     text not null references subjects(code),
  kind        text not null check (kind in ('L','P','T','C','S')), -- lecture/practical/tutorial/clinical/self-study
  room        text references rooms(code),
  faculty_id  text references users(emp_id),
  valid_from  date not null,
  valid_to    date check (valid_to is null or valid_to >= valid_from)
);
create index if not exists timetable_lookup on timetable_slots (batch_id, weekday, valid_from);
create unique index if not exists timetable_no_faculty_clash on timetable_slots (faculty_id, weekday, period_id, valid_from) where faculty_id is not null;
create unique index if not exists timetable_no_room_clash    on timetable_slots (room, weekday, period_id, valid_from)       where room is not null;
create table if not exists timetable_overrides (  -- one-off cancel / replace / extra class
  id         bigserial primary key,
  date       date not null,
  batch_id   text not null references batches(id),
  period_id  text not null references periods(id),
  action     text not null check (action in ('cancel','replace','add')),
  subject    text references subjects(code), room text references rooms(code), faculty_id text references users(emp_id),
  note       text,
  by_emp_id  text references users(emp_id), at timestamptz not null default now()
);
create index if not exists timetable_overrides_day on timetable_overrides (date, batch_id);
create table if not exists academic_calendar ( -- holidays, exams, events; Sundays are implicit in the app
  id         bigserial primary key,
  from_date  date not null,
  to_date    date not null check (to_date >= from_date),
  kind       text not null check (kind in ('holiday','exam','event','vacation')),
  name       text not null,
  program_id text references programs(id),     -- null = whole college
  batch_id   text references batches(id)
);
create index if not exists academic_calendar_range on academic_calendar (from_date, to_date);

-- ===== SETTINGS + AUDIT =======================================================
create table if not exists settings (          -- institution name, and 'version' = { n } (bumped on every write, used for change detection)
  key text primary key, value jsonb not null
);
insert into settings (key, value) values ('version', '{"n":0}') on conflict (key) do nothing;
create table if not exists roster_imports (    -- the app's one-time roster imports already applied
  id text primary key, applied_at timestamptz not null default now()
);
create table if not exists audit_log (
  id      bigserial primary key,
  actor   text, action text not null, tbl text, row_key text,
  before  jsonb, after jsonb,
  at      timestamptz not null default now()
);
create index if not exists audit_log_row on audit_log (tbl, row_key, at desc);

-- ===== RLS: deny-all for anon / authenticated; the service role bypasses it ====
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public'
           and tablename not in ('erp_state','erp_state_history') loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;
