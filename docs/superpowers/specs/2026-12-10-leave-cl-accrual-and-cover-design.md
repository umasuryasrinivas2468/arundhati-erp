# Leave: monthly CL and class cover — design

Approved 2026-12-10.

## Why
College rule: Casual Leave is earned at 2 a month (24 a year), and a faculty member going on leave must hand
their classes to a colleague from the same department. Today CL is one pool of 24 from 1 January, and the
leave form says nothing about who takes the classes.

## Goals
- CL builds up 2 per month; unused CL carries forward to later months of the same year; it resets on 1 January.
- The leave form asks who will handle the applicant's classes, from their own department.
- Approvers and the applicant can see who is covering.

## Non-goals
- Working out which classes a leave affects (timetable slots don't name faculty yet).
- Substitute accepting/declining; changes to the approval route; other leave types' rules; HR yearly reports
  (they already count CL out of 24).

## Approaches considered
1. **Compute CL availability from the leave's month (chosen).** available = 2 × month − CL used/pending that
   year. No stored balances, nothing to migrate, works for past and future months.
2. Store a monthly CL ledger (credit rows each month). More flexible but needs a job to post credits and a
   table; overkill for one rule.
3. Only change the display and keep the yearly check. Doesn't enforce the rule.

## Design
**CL accrual** (`lib/erp.js` `leaves`)
- Accrued by month M of year Y = 2 × M (max 24). Used = approved + pending CL days in year Y.
- A CL application is checked against the accrual of its **last** date's month (builder's call: a leave across
  two months is checked against the later month). No borrowing ahead. Half day = 0.5.
- Leaves in a different year than today count only that year's CL.
- `balance(empId)` adds for CL: `accrued` (as of this month) and `available` = accrued − used − pending.
  The Apply screen card shows "N available · 24 a year"; the type dropdown uses the same number.

**Class cover**
- New fields on a leave: `substitute` (empId) and `coverNote` (optional, ≤200 chars). They live in the
  `leaves.extra` jsonb column, so no database change; the server already keeps them on a new leave.
- Apply form: required "Classes handled by" select listing faculty + HOD of the applicant's department
  (active, not the applicant); optional "Which classes" note. Required for every leave type. If no colleague
  exists, the form says so and allows submitting without one.
- The substitute gets a notification on apply.
- Shown in: the faculty leave detail modal and My Leaves, and the HOD/Principal approval views
  (`components/leaders.jsx`).

## Left to the builder
Exact wording/layout; validation messages.
