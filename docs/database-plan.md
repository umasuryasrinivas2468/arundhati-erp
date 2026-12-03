# CampusHub AIMS — scalable database plan

**Status: PLAN ONLY. Nothing here has been run. The live Supabase database is untouched** and stays that way
until you say "go". Draft SQL: [proposed-schema.sql](proposed-schema.sql) (never applied).

> **Update (3 Dec):** the real schema is now [web/db/001_schema.sql](../web/db/001_schema.sql) (replaces
> `proposed-schema.sql`). It was rebuilt from the actual backup: the college has 4 programmes (MBBS, BPT, MLT,
> Nursing), so `academic_phases` became `programs` + `batches`. Loader: `web/scripts/migrate-to-tables.mjs`.
> Test project only until the owner approves.

## 1. Today (what exists)

| | |
|---|---|
| Storage | ONE jsonb row `erp_state` (`arundhati-erp:v3`) holding 10 arrays: users, attendance, leaves, announcements, notifications, uploads, feePayments, reviews, documents, regularizations |
| Size now | ~1.1 MB: 995 users, 5,926 attendance rows, 140 notifications |
| Safety net | `erp_state_history` trigger (restore points, 30 days) + local backup in `C:\Users\ganga\arundhati-backups\` |
| Files | Supabase Storage buckets `announcements`, `hr-files` (already fine, keep) |
| Concurrency | optimistic lock on the whole row's `updated_at`; the API merges per-collection diffs |

**Why it won't scale.** Every sign-in and every 30-second poll reads the whole blob; every write rewrites it.
Attendance alone grows ~250k rows/year (835 students × ~25 days × 12). At ~1 row ≈ 150 B that is +40 MB/yr in one
row — slow reads, big diffs, and any two writers contend on one row. No constraints (duplicate roll numbers,
orphan leaves), no indexes, no per-row audit, passwords in plaintext.

## 2. Target (Postgres tables, same Supabase project)

```
ORG            departments · academic_phases · batches · sections
PEOPLE         users (profile) · user_credentials (hash only) · employees_hr (join_date, shift, status, category)
ATTENDANCE     attendance (PK user_id+date; monthly partitions when >5M rows) · attendance_imports (who/when/file)
LEAVE          leave_types · leaves · leave_events (every approve/reject step = 1 row)
COMMS          announcements · announcement_audience · notifications (user_id, read_at)
FEES           fee_structures · fee_payments (numeric money, receipt no. unique)
HR             reviews · hr_documents · regularizations   (file bytes stay in Storage; table keeps path)
TIMETABLE      subjects · rooms · periods · timetable_slots · timetable_overrides · academic_calendar  ← new feature
AUDIT          audit_log (actor, action, table, row, before/after, at)
```

Design rules (kept boring on purpose):
- `text` natural keys where one already exists (`emp_id`, announcement id) so migrated rows keep their identity.
- Every table: `created_at`, `updated_at`; `version int` on rows people edit concurrently (leaves, regularizations).
- Foreign keys + CHECK constraints (status enums, `to >= from`, quota types) replace app-only rules.
- Indexes only for known queries: attendance `(user_id, date)`, notifications `(user_id, at desc)`,
  leaves `(user_id, status)`, timetable `(batch_id, weekday)`, calendar `(date)`.
- **Security stays server-side**: RLS **enabled with no policies** (deny all), only the service-role key in the
  Next.js API touches data — same trust model as today. Per-role RLS is a later option, not a prerequisite.
- Passwords move to `user_credentials.password_hash` (scrypt). Plaintext column is dropped last, after verifying.
- Soft deletes (`deleted_at`) for users/leaves; hard delete only via a reviewed script.

## 3. How we avoid losing anything (migration method)

Strangler pattern — the blob stays the source of truth until each piece is proven.

0. **Prep (no prod writes).** Create a *staging* Supabase project (or branch), restore the backup JSON into it.
   All steps below are rehearsed on staging first.
1. **Add, don't change.** New tables created next to `erp_state`. Existing app keeps running unchanged.
2. **Backfill script** (idempotent, `upsert`, one transaction per collection) reads `erp_state.data` →
   inserts rows. Re-runnable any number of times. It *only reads* the blob.
3. **Verify.** Row counts, per-collection checksums (e.g. sum of attendance P/A per month, count of users per role),
   and spot-check 20 random records, compared against the backup file. Script prints a pass/fail table.
4. **Dual-write, shadow-read.** API writes to both; reads still come from the blob while a comparer logs any
   difference. Run for a few days.
5. **Cut over per collection** behind an env flag (`STORE_ATTENDANCE=pg|blob`). Flip back instantly if something
   looks wrong — the blob is still complete because of dual-write.
6. **Retire** the blob only after a full month cycle (attendance upload → leave → approval) runs clean on Postgres.
   Keep `erp_state` + history for a further 90 days read-only, then archive to a file.

Rollback at any step before 6 = flip the flag; nothing is deleted before 6.

### Order (lowest risk first)
1. **Timetable + academic calendar** — brand-new tables, no old data, zero risk. Unblocks the feature you asked for.
2. **Credentials** (hash passwords, force change on default ones) — biggest security win.
3. **Users / org** (departments, phases, batches, sections).
4. Announcements + notifications.
5. **Attendance** (largest table; gain is biggest here).
6. Leaves (+ `leave_events` history).
7. HR collections, then fees (money: do last, most checking).

## 4. App-side change (small, because the API is already the only DB client)

`web/app/api/[op]/route.js` is the single door to Supabase, and the browser only sees the per-role `view`/`changes`
contract. So:
- Add one `repo/` module per collection with the same two calls the route uses today: `list(role, me)` and
  `apply({put, del})`. Blob and Postgres implementations behind the same interface.
- Keep the browser contract (`GET/PUT /api/db`) as is at first → **no UI changes** during migration.
- Then replace the 30-second whole-state poll with per-collection endpoints + `since` timestamps, so a student's
  page fetches only their own rows. That is where the real scaling comes from.

## 5. Scale expectations

| | Now | 1 yr | 5 yr |
|---|---|---|---|
| Attendance rows | 6k | ~260k | ~1.3M (single indexed table is fine; partition by month past ~5M) |
| Users | 1k | 1k | 1–2k |
| DB size | 1 MB blob | ~60 MB | ~300 MB (Supabase free/pro tiers handle this) |
| Page read | whole 1 MB blob | a few rows | a few rows |

Single Supabase Postgres is plenty; no sharding/caching needed. Add read replicas only if you ever go multi-college
(add an `institution_id` column now — cheap — to make that possible).

## 6. Safeguards, whichever step we are on
- Fresh backup (`erp_state` + history) before **every** prod step; script already used earlier is reusable.
- Every migration is a numbered SQL file, reviewed, run on staging first, applied to prod only on your explicit go.
- `audit_log` from day one so every later change is traceable.
- Backups: enable Supabase daily backups / PITR on the paid tier before cutover (free tier has none).

## 7. Decisions I need from you (before writing final SQL)
1. **Sections:** do students have sections (A/B) or only batch + year? (timetable needs the grouping).
2. **Real academic calendar & holiday list** — the CBME PDF has no holiday dates; the college must supply them.
3. **Multi-college?** If yes, `institution_id` on every table now.
4. **Staging project:** OK to create a second free Supabase project for rehearsal?
5. Do you want per-role Postgres RLS eventually (needed only if the browser will talk to Supabase directly)?

Say **"go stage 1"** and I will (on staging only) create the timetable/calendar tables first. Production is changed
only after you separately say so.
