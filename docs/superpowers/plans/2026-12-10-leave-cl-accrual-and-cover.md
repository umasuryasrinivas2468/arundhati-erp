# Leave: monthly CL and class cover — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CL earned at 2 a month (24 a year, resets 1 Jan, no borrowing ahead), and every leave names a same-department colleague who handles the applicant's classes.

**Architecture:** The CL rule is a pure, dependency-free module (`web/lib/leaveRules.js`) so it can be tested with plain `node`; `lib/erp.js` uses it in `leaves.balance()` and `leaves.apply()`. Cover fields (`substitute`, `coverNote`) ride on the leave object and are stored in the existing `leaves.extra` jsonb column (no DB change). UI changes are in the faculty Apply form/detail modal and the leaders' leave views.

**Tech Stack:** Next.js 15 / React 19 (plain JSX), Node `assert` check scripts in `web/test/*.check.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-10-leave-cl-accrual-and-cover-design.md`

## Global Constraints
- CL per month: `2`; CL per year: `24` (unchanged `LEAVE_TYPES` quota).
- CL counted per calendar year by the leave's `from` year; approved + pending both count.
- A CL leave is checked against the accrual of the month of its **`to`** date.
- Half day = 0.5. No database migration.
- `coverNote` max 200 characters.

## Review Focus
1. CL leave in a **different year** from today (e.g. applying 28 Dec for 2 Jan) — must use next year's accrual (2) and next year's usage only.
2. **Cancelled/rejected** CL must not count against availability.
3. Applicant's department has **no other active colleague** — form must still submit (substitute empty).
4. **Resigned/terminated** colleagues must not appear in the substitute list (faculty only receive `publicUser` fields — status must be included).
5. **Two pending CL leaves** in the same month — the second must see the first as used (pending counts).

---

### Task 1: CL accrual rule (pure module + check)

**Files:**
- Create: `web/lib/leaveRules.js`
- Test: `web/test/leave.check.mjs`

**Interfaces:**
- Produces:
  - `CL_PER_MONTH = 2`
  - `clAccruedBy(isoDate: string) -> number` — `2 × month(isoDate)` (1–12), so max 24.
  - `clTaken(leaves: Leave[], empId: string, year: string) -> number` — sum of `days` of `type==='CL'` leaves for `empId` with `from` starting `year`, status `Approved`, `Pending HOD` or `Pending Principal`. Optional 4th arg `exceptId` to skip one leave.
  - `clAvailable(leaves, empId, isoDate) -> number` — `clAccruedBy(isoDate) − clTaken(leaves, empId, isoDate.slice(0,4))`.

- [ ] **Step 1: Write the failing check** `web/test/leave.check.mjs` (run with `node test/leave.check.mjs`), using `node:assert/strict`:
```js
const L = (id, from, days, status = 'Approved', type = 'CL', empId = 'F1') => ({ id, empId, type, from, to: from, days, status });
assert.equal(clAccruedBy('2026-01-15'), 2);
assert.equal(clAccruedBy('2026-12-01'), 24);
assert.equal(clAvailable([], 'F1', '2026-03-10'), 6);                                        // nothing used: carry forward
const ls = [L('a', '2026-01-05', 1), L('b', '2026-02-03', 2, 'Pending HOD'), L('c', '2026-02-10', 1, 'Rejected'),
  L('d', '2026-02-11', 1, 'Cancelled'), L('e', '2026-02-12', 1, 'Approved', 'AL'), L('f', '2026-02-13', 1, 'Approved', 'CL', 'F2'),
  L('g', '2025-12-20', 3)];
assert.equal(clTaken(ls, 'F1', '2026'), 3);                                                  // a + b only
assert.equal(clAvailable(ls, 'F1', '2026-02-20'), 1);                                        // 4 − 3
assert.equal(clAvailable(ls, 'F1', '2027-01-04'), 2);                                        // new year resets
assert.equal(clAvailable([L('h', '2026-01-02', 0.5)], 'F1', '2026-01-20'), 1.5);             // half day
assert.equal(clTaken(ls, 'F1', '2026', 'b'), 1);                                             // exceptId
console.log('leave rules OK');
```
- [ ] **Step 2:** `cd web && node test/leave.check.mjs` → FAIL (module not found).
- [ ] **Step 3:** Implement `web/lib/leaveRules.js` with the signatures above (ES module, no imports, `.js` extension imports only).
- [ ] **Step 4:** `node test/leave.check.mjs` → prints `leave rules OK`.
- [ ] **Step 5:** Commit `feat(leave): CL accrual rule — 2 a month, resets yearly`.

### Task 2: Use the rule in balance and apply

**Files:**
- Modify: `web/lib/erp.js` (`leaves.balance` ~line 414, `leaves.apply` ~line 421)
- Modify: `web/app/faculty/page.jsx` (`Apply` balance card + select, ~lines 354–440)
- Modify: `web/components/leaders.jsx` (balance shown at ~231 and ~369)

**Interfaces:**
- Consumes: `clAvailable`, `clAccruedBy`, `clTaken` from `./leaveRules` (Task 1).
- Produces: each `balance()` entry for CL additionally has `accrued: number` (as of today) and `available: number` (= accrued − used − pending, this year). Non-CL entries unchanged.

- [ ] **Step 1:** In `balance(empId)`: for CL add `accrued = clAccruedBy(today())`, `available = clAvailable(db.leaves, empId, today())`.
- [ ] **Step 2:** In `apply(...)`: for `type === 'CL'`, if `days > clAvailable(db.leaves, empId, to)` throw `Error(\`Only ${n} CL available by ${fmt.date(to)} (2 are added each month)\`)`; keep the existing yearly check for other types.
- [ ] **Step 3:** Faculty `Apply`: for CL, `avail(b)` uses `b.available`; card shows `{available}` with `<small> available · 24 a year</small>`; select option reads `Casual Leave (CL) — N available (2 a month)`; "over" message uses the same number. Exhausted badge when `available <= 0`.
- [ ] **Step 4:** Leaders' views (`leaders.jsx` ~231 and ~369): for CL show `${bal.available} available (2/month)` instead of the `remaining → after / quota` text. Pending leaves are already counted in `available`, so no "after" arithmetic for CL.
- [ ] **Step 5:** `npx next build` → `✓ Compiled successfully`; `node test/leave.check.mjs` still OK.
- [ ] **Step 6:** Commit `feat(leave): CL availability builds up 2 a month`.

### Task 3: Class cover on the leave

**Files:**
- Modify: `web/lib/erp.js` (`leaves.apply`; add `users.coverCandidates`)
- Modify: `web/app/api/[op]/route.js` (`publicUser` adds `status`)
- Modify: `web/app/faculty/page.jsx` (Apply form, leave modal, My Leaves search)
- Modify: `web/components/leaders.jsx` (detail modal ~233, card ~371)

**Interfaces:**
- Produces:
  - `users.coverCandidates(empId) -> User[]` — users with same `dept`, role `faculty` or `hod`, not `empId`, status not in `FORMER_STATUSES`, sorted by name.
  - `leaves.apply({ ..., substitute?: string, coverNote?: string })` — leave object gains `substitute` (empId or `''`) and `coverNote` (trimmed, ≤200).

- [ ] **Step 1:** `route.js` `publicUser`: include `status` so faculty can filter former staff.
- [ ] **Step 2:** `erp.js`: add `coverCandidates`; in `apply`, if candidates exist and `substitute` is not one of them throw `Error('Choose who will handle your classes')`; store fields; `notify(substitute, \`${u.name} asked you to handle their classes on ${dates}\`, { sub: coverNote })`.
- [ ] **Step 3:** Faculty Apply form: required select "Classes handled by" (placeholder "Choose a colleague", options `name · designation`), text input "Which classes (optional)" maxLength 200; error field key `substitute` (map `/classes/i` messages to it). With no candidates, show a muted line "No other faculty in your department — you can submit without one." and hide the select. Reset clears both. Add a line to "Good to know": "Choose a colleague from your department to take your classes."
- [ ] **Step 4:** Show cover: faculty modal `<dt>Classes handled by</dt><dd>{name}{coverNote ? ' — ' + note : ''}</dd>` (only when set); leaders' modal and card get a "Classes handled by" line. My Leaves search includes the substitute's name.
- [ ] **Step 5:** `npx next build` → compiles. Manual check in `npm run dev` (local DB via `npm run db` if no live access): apply CL with a colleague → appears in My Leaves modal; HOD sees cover; colleague gets the notification.
- [ ] **Step 6:** Commit `feat(leave): name a same-department colleague to handle classes`.
