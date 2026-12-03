-- CampusHub AIMS — PROPOSED schema (DRAFT). NOT APPLIED to any database.
-- Run order: staging first. Never run on production without an explicit go from the owner.
-- Existing erp_state / erp_state_history are NOT touched by this file.
-- Convention: server-only access (service role). RLS on, no policies = browser cannot read directly.

begin;

-- ===== 1. ORG ================================================================
create table departments (
  id          text primary key,                 -- e.g. 'ANAT', matches users.dept today
  name        text not null,
  created_at  timestamptz not null default now()
);

create table academic_phases (                  -- CBME phases
  id    smallint primary key,                   -- 1,2,3,4
  name  text not null                           -- 'Phase I', 'Phase II', 'Phase III Part I', 'Phase III Part II'
);
insert into academic_phases values (1,'Phase I'),(2,'Phase II'),(3,'Phase III Part I'),(4,'Phase III Part II');

create table batches (                          -- an admission cohort
  id          text primary key,                 -- e.g. '2026'
  label       text not null,
  phase_id    smallint references academic_phases(id),   -- current phase (moves up each year)
  start_date  date
);

create table sections (
  id        text primary key,
  batch_id  text not null references batches(id),
  name      text not null,                      -- 'A'
  unique (batch_id, name)
);

-- ===== 2. PEOPLE ==============================================================
create table users (
  emp_id       text primary key,                -- existing key (roll no. for students)
  name         text not null,
  role         text not null check (role in ('admin','principal','dean','hod','faculty','hr','student')),
  designation  text,
  dept_id      text references departments(id),
  batch_id     text references batches(id),     -- students
  section_id   text references sections(id),
  status       text not null default 'active' check (status in ('active','on-leave','resigned','terminated')),
  join_date    date,
  timings      text,                            -- shift, e.g. '9.00AM to 4.00PM'
  category     text,                            -- AIMS-COLLEGE / DOCTORS / HOSPITAL / OTHER STAFF
  emp_type     text,
  extra        jsonb not null default '{}',     -- anything not yet modelled (safe landing zone for migration)
  deleted_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index users_role_dept on users (role, dept_id);
create index users_batch     on users (batch_id, section_id) where role = 'student';

create table user_credentials (                 -- split out so it can be locked down / hashed
  emp_id         text primary key references users(emp_id) on delete cascade,
  password_hash  text not null,                 -- scrypt: 'scrypt$N$r$p$salt$hash'
  must_change    boolean not null default false,
  changed_at     timestamptz
);

-- ===== 3. ATTENDANCE ==========================================================
create table attendance (
  emp_id    text not null references users(emp_id),
  date      date not null,
  status    text not null check (status in ('P','A','L','HD','OD')),
  in_time   time,
  out_time  time,
  import_id bigint,
  primary key (emp_id, date)
);
create index attendance_date on attendance (date);
-- when > ~5M rows: convert to PARTITION BY RANGE (date), one partition per month.

create table attendance_imports (
  id          bigserial primary key,
  file_name   text, month text, rows int,
  by_emp_id   text references users(emp_id),
  at          timestamptz not null default now()
);

-- ===== 4. LEAVE ===============================================================
create table leave_types (
  code   text primary key,                      -- CL, AL, OD, LOP
  name   text not null,
  quota  numeric(5,1)                           -- null = unlimited
);
insert into leave_types values ('CL','Casual Leave',24),('AL','Annual Leave',8),('OD','On Duty',null),('LOP','Loss of Pay',null);

create table leaves (
  id         text primary key,
  emp_id     text not null references users(emp_id),
  type       text not null references leave_types(code),
  from_date  date not null,
  to_date    date not null check (to_date >= from_date),
  half_day   boolean not null default false,
  reason     text,
  status     text not null check (status in ('Pending HOD','Pending Principal','Approved','Rejected','Cancelled')),
  version    int  not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index leaves_emp_status on leaves (emp_id, status);

create table leave_events (                     -- one row per workflow step: who/what/when/comment
  id        bigserial primary key,
  leave_id  text not null references leaves(id) on delete cascade,
  actor     text references users(emp_id),
  action    text not null,                      -- applied | hod_approved | principal_approved | rejected | cancelled
  note      text,
  at        timestamptz not null default now()
);

-- ===== 5. COMMS ===============================================================
create table announcements (
  id         text primary key,
  title      text not null, body text,
  priority   text,
  by_emp_id  text references users(emp_id),
  at         timestamptz not null default now(),
  pdf_path   text                               -- Storage: announcements/<id>.pdf
);
create table announcement_audience (
  announcement_id text references announcements(id) on delete cascade,
  audience        text not null,                -- 'all' | role | dept | batch
  primary key (announcement_id, audience)
);
create table notifications (
  id        text primary key,
  user_id   text not null references users(emp_id) on delete cascade,
  text      text not null, sub text, link text, priority text,
  read_at   timestamptz,
  at        timestamptz not null default now()
);
create index notifications_user on notifications (user_id, at desc);

-- ===== 6. FEES ================================================================
create table fee_structures (
  id            bigserial primary key,
  batch_id      text references batches(id),
  category      text not null,
  academic_year text not null,
  annual        numeric(12,2) not null check (annual >= 0),
  unique (batch_id, category, academic_year)
);
create table fee_payments (
  id          text primary key,
  emp_id      text not null references users(emp_id),
  amount      numeric(12,2) not null check (amount > 0),
  mode        text, receipt_no text unique,
  paid_on     date not null,
  recorded_by text references users(emp_id),
  created_at  timestamptz not null default now()
);

-- ===== 7. HR ==================================================================
create table regularizations (
  id text primary key, emp_id text not null references users(emp_id),
  date date not null, reason text, proof_path text,
  status text not null default 'Pending', decided_by text references users(emp_id), decided_at timestamptz,
  created_at timestamptz not null default now()
);
create table reviews (
  id text primary key, emp_id text not null references users(emp_id),
  period text, rating numeric(3,1), notes text, by_emp_id text references users(emp_id),
  created_at timestamptz not null default now()
);
create table hr_documents (
  id text primary key, emp_id text not null references users(emp_id),
  title text, kind text, file_path text, size int, created_at timestamptz not null default now()
);

-- ===== 8. TIMETABLE + ACADEMIC CALENDAR (new feature — stage 1) =================
create table subjects (
  code text primary key, name text not null, dept_id text references departments(id),
  color text                                    -- UI tag token
);
create table rooms (
  code text primary key, name text not null, kind text    -- lecture hall | lab | ward | ground
);
create table periods (                          -- the bell schedule; editable by admin
  id        text primary key,                   -- 'P1'..'P6','BR','LU'
  seq       smallint not null unique,
  start_t   time not null, end_t time not null check (end_t > start_t),
  is_break  boolean not null default false, label text
);

create table timetable_slots (                  -- the weekly pattern
  id          bigserial primary key,
  batch_id    text not null references batches(id),
  section_id  text references sections(id),     -- null = whole batch
  weekday     smallint not null check (weekday between 1 and 6),   -- 1 = Mon
  period_id   text not null references periods(id),
  subject     text not null references subjects(code),
  kind        text not null check (kind in ('L','P','T','C','S')), -- lecture/practical/tutorial/clinical/self
  room        text references rooms(code),
  faculty_id  text references users(emp_id),
  valid_from  date not null,                    -- versioning: a new term = new rows, old ones keep valid_to
  valid_to    date,
  check (valid_to is null or valid_to >= valid_from)
);
create index timetable_lookup on timetable_slots (batch_id, weekday, valid_from);
-- prevent a faculty member or room being double-booked in the same period/term:
create unique index timetable_no_faculty_clash on timetable_slots (faculty_id, weekday, period_id, valid_from) where faculty_id is not null;
create unique index timetable_no_room_clash    on timetable_slots (room, weekday, period_id, valid_from)       where room is not null;

create table timetable_overrides (              -- one-off changes: swap, cancel, extra class
  id          bigserial primary key,
  date        date not null,
  batch_id    text not null references batches(id),
  section_id  text references sections(id),
  period_id   text not null references periods(id),
  action      text not null check (action in ('cancel','replace','add')),
  subject     text references subjects(code), room text references rooms(code), faculty_id text references users(emp_id),
  note        text,
  by_emp_id   text references users(emp_id), at timestamptz not null default now()
);
create index timetable_overrides_day on timetable_overrides (date, batch_id);

create table academic_calendar (                -- holidays, exams, events; Sundays are implicit in the app
  id        bigserial primary key,
  from_date date not null,
  to_date   date not null check (to_date >= from_date),
  kind      text not null check (kind in ('holiday','exam','event','vacation')),
  name      text not null,
  phase_id  smallint references academic_phases(id),   -- null = whole college
  batch_id  text references batches(id)
);
create index academic_calendar_range on academic_calendar (from_date, to_date);

-- ===== 9. AUDIT ===============================================================
create table audit_log (
  id        bigserial primary key,
  actor     text, action text not null, tbl text, row_key text,
  before    jsonb, after jsonb,
  at        timestamptz not null default now()
);
create index audit_log_tbl on audit_log (tbl, row_key, at desc);

-- ===== RLS: deny-all for anon/authenticated; service role bypasses ============
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname='public'
           and tablename not in ('erp_state','erp_state_history') loop
    execute format('alter table public.%I enable row level security', t);
  end loop; end $$;

rollback;  -- DRAFT: remains "rollback" so an accidental run changes nothing. Change to "commit" only when approved.
