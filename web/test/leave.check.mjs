// node test/leave.check.mjs — the Casual Leave rule: at most 2 CL in a calendar month (no database).
import assert from 'node:assert/strict';
import { clInMonth, clMonthLeft } from '../lib/leaveRules.js';

const L = (id, from, days, status = 'Approved', type = 'CL', empId = 'F1') => ({ id, empId, type, from, to: from, days, status });

assert.equal(clMonthLeft([], 'F1', '2026-03-10'), 2);                                        // nothing used this month

const ls = [L('a', '2026-02-05', 1), L('b', '2026-02-03', 0.5, 'Pending HOD'), L('c', '2026-02-10', 1, 'Rejected'),
  L('d', '2026-02-11', 1, 'Cancelled'), L('e', '2026-02-12', 1, 'Approved', 'AL'), L('f', '2026-02-13', 1, 'Approved', 'CL', 'F2'),
  L('g', '2026-01-20', 2), L('h', '2026-02-20', 1, 'Pending Principal', 'CL', 'F1')];
assert.equal(clInMonth(ls, 'F1', '2026-02-01'), 2.5);                                         // a + b + h only
assert.equal(clMonthLeft(ls, 'F1', '2026-02-28'), 0);                                         // never negative
assert.equal(clMonthLeft(ls, 'F1', '2026-03-01'), 2);                                         // a new month starts again
assert.equal(clMonthLeft(ls, 'F1', '2026-01-31'), 0);                                         // January's 2 used
assert.equal(clMonthLeft(ls, 'F1', '2026-02-01', 'h'), 0.5);                                  // skip one leave
assert.equal(clMonthLeft([L('x', '2025-02-10', 2)], 'F1', '2026-02-10'), 2);                  // same month, other year

console.log('leave rules OK');
