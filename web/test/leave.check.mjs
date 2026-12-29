// node test/leave.check.mjs — the Casual Leave rule: doctors 2 CL a month, other staff 1 (no database).
import assert from 'node:assert/strict';
import { clInMonth, clMonthLeft, clPerMonth, clPerYear, isEmergency } from '../lib/leaveRules.js';

const F1 = { empId: 'F1', company: 'AIMS-DOCTORS' };

const L = (id, from, days, status = 'Approved', type = 'CL', empId = 'F1') => ({ id, empId, type, from, to: from, days, status });

const JAN = new Date(2026, 0, 15);
assert.equal(clMonthLeft([], F1, '2026-01-10', null, JAN), 2);                             // nothing used this month

const ls = [L('a', '2026-02-05', 1), L('b', '2026-02-03', 0.5, 'Pending HOD'), L('c', '2026-02-10', 1, 'Rejected'),
  L('d', '2026-02-11', 1, 'Cancelled'), L('e', '2026-02-12', 1, 'Approved', 'AL'), L('f', '2026-02-13', 1, 'Approved', 'CL', 'F2'),
  L('g', '2026-01-20', 2), L('h', '2026-02-20', 1, 'Pending Principal', 'CL', 'F1')];
assert.equal(clInMonth(ls, 'F1', '2026-02-01'), 2.5);                                         // a + b + h only
assert.equal(clMonthLeft(ls, F1, '2026-02-28'), 0);                                         // never negative
assert.equal(clMonthLeft(ls, F1, '2026-03-01'), 2);                                         // a new month starts again
assert.equal(clMonthLeft(ls, F1, '2026-01-31'), 0);                                         // January's 2 used
assert.equal(clMonthLeft(ls, F1, '2026-02-01', 'h'), 0.5);                                  // skip one leave
assert.equal(clMonthLeft([L('x', '2025-02-10', 2)], F1, '2026-02-10', null, JAN), 2);                  // same month, other year

const staff = { empId: 'F1', company: 'AIMS-OTHER STAFF', designation: 'Attender' };
assert.deepEqual([clPerMonth(F1), clPerYear(F1), clPerMonth(staff), clPerYear(staff)], [2, 24, 1, 12]);
assert.equal(clMonthLeft([L('y', '2026-02-10', 1)], staff, '2026-02-12'), 0);                  // other staff: 1 a month
assert.equal(clPerMonth({ company: 'AIMS-COLLEGE', designation: 'Asst. Prof.' }), 2);
assert.equal(clPerMonth({ company: 'DOCTORS-2' }), 2);
assert.equal(clPerMonth({ company: 'AIMS-COLLEGE', designation: 'Staff Nurse' }), 1);

// Doctors: unused CL from earlier months of the year carries over, up to 5 in one month.
const MAR = new Date(2026, 2, 15);
assert.equal(clMonthLeft([], F1, '2026-02-10', null, MAR), 4);                                // January unused
assert.equal(clMonthLeft([], F1, '2026-03-10', null, MAR), 5);                                // 2 + 4, capped at 5
assert.equal(clMonthLeft([L('m', '2026-01-05', 2), L('n', '2026-02-05', 1)], F1, '2026-03-10', null, MAR), 3);
assert.equal(clMonthLeft([L('o', '2026-03-02', 4)], F1, '2026-03-10', null, MAR), 1);          // used this month
assert.equal(clMonthLeft([], F1, '2026-06-10', null, JAN), 2);                                // months not reached yet carry nothing
assert.equal(clMonthLeft([], F1, '2027-03-10', null, MAR), 2);                                // nor does next year
assert.equal(clMonthLeft([], { ...F1, joinDate: '2026-03-01' }, '2026-03-10', null, MAR), 2);   // nothing before joining
assert.equal(clMonthLeft([], staff, '2026-03-10', null, MAR), 1);                             // other staff: no carry

console.log('leave rules OK');

// Emergency leave: applied on or after the first leave day.
assert.equal(isEmergency({ from: '2026-03-10', appliedAt: '2026-03-10T12:00:00' }), true);
assert.equal(isEmergency({ from: '2026-03-10', appliedAt: '2026-03-12T12:00:00' }), true);
assert.equal(isEmergency({ from: '2026-03-10', appliedAt: '2026-03-09T12:00:00' }), false);
console.log('emergency rule OK');
