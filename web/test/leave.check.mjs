// node test/leave.check.mjs — the Casual Leave rule: 2 a month, carried forward, reset each year (no database).
import assert from 'node:assert/strict';
import { clAccruedBy, clTaken, clAvailable, clCheckDate } from '../lib/leaveRules.js';

const L = (id, from, days, status = 'Approved', type = 'CL', empId = 'F1') => ({ id, empId, type, from, to: from, days, status });

assert.equal(clAccruedBy('2026-01-15'), 2);
assert.equal(clAccruedBy('2026-12-01'), 24);
assert.equal(clAvailable([], 'F1', '2026-03-10'), 6);                                        // nothing used: carried forward

const ls = [L('a', '2026-01-05', 1), L('b', '2026-02-03', 2, 'Pending HOD'), L('c', '2026-02-10', 1, 'Rejected'),
  L('d', '2026-02-11', 1, 'Cancelled'), L('e', '2026-02-12', 1, 'Approved', 'AL'), L('f', '2026-02-13', 1, 'Approved', 'CL', 'F2'),
  L('g', '2025-12-20', 3)];
assert.equal(clTaken(ls, 'F1', '2026'), 3);                                                  // a + b only
assert.equal(clAvailable(ls, 'F1', '2026-02-20'), 1);                                        // 4 − 3
assert.equal(clAvailable(ls, 'F1', '2027-01-04'), 2);                                        // new year starts again
assert.equal(clAvailable([L('h', '2026-01-02', 0.5)], 'F1', '2026-01-20'), 1.5);             // half day
assert.equal(clTaken(ls, 'F1', '2026', 'b'), 1);                                             // skip one leave
assert.equal(clTaken([L('p', '2026-03-02', 1, 'Pending Principal')], 'F1', '2026'), 1);      // both pending states count

// Booking a later month must not eat this month's CL: 2 CL in November leaves January's 2 free.
assert.equal(clAvailable([L('n', '2026-11-10', 2)], 'F1', '2026-01-21'), 2);
// ...but the year still can't go past 24: 20 CL booked in December leaves only 4 for anything else.
assert.equal(clAvailable([L('x', '2026-12-01', 20)], 'F1', '2026-06-01'), 4);
// A pending leave doesn't count against itself when checked for approvers.
assert.equal(clAvailable([L('j', '2026-06-01', 5, 'Pending HOD')], 'F1', '2026-06-01', 'j'), 12);
// A leave across New Year is checked against December of its start year.
assert.equal(clCheckDate('2026-12-30', '2027-01-02'), '2026-12-31');
assert.equal(clCheckDate('2026-03-02', '2026-04-01'), '2026-04-01');

console.log('leave rules OK');
