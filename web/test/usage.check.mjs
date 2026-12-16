// Active Users report rules (lib/usage.js, lib/usageReport.js). No database.   node test/usage.check.mjs
import assert from 'node:assert/strict';
import { istDay, addDays, windowDays, levelOf, toCsv } from '../lib/usage.js';
import { peopleFrom, usageReport, isTeaching, studentsOf, coordinatorFor } from '../lib/usageReport.js';

// India's day, not the server's: 18:29 UTC is still the 16th, 18:30 UTC is the 17th.
assert.equal(istDay(new Date('2026-12-16T18:29:59Z')), '2026-12-16'); assert.equal(istDay(new Date('2026-12-16T18:30:00Z')), '2026-12-17');
assert.equal(addDays('2026-03-01', -1), '2026-02-28');

const today = '2026-12-17';
assert.deepEqual([windowDays(null, today), windowDays(today, today), windowDays('2026-12-08', today), windowDays('2026-01-01', today)], [1, 1, 10, 30]);
const lv = (active, days, ago = 0) => levelOf({ last: addDays(today, -ago), active }, days, today);
assert.deepEqual([lv(20, 30), lv(19, 30), lv(6, 30), lv(5, 30)], ['daily', 'sometimes', 'sometimes', 'rare']);
assert.deepEqual([lv(66, 100), lv(65, 100), lv(20, 100), lv(19, 100)], ['daily', 'sometimes', 'sometimes', 'rare']);
assert.deepEqual([lv(25, 30, 5), lv(25, 30, 6), levelOf({ last: null, active: 0 }, 30, today)], ['daily', 'inactive', 'inactive']);

assert.equal(toCsv(['a'], [['=1+1'], ['+9'], ['-x'], ['@y'], ['a,"b"'], [-3], [null]]), '\uFEFFa\r\n\'=1+1\r\n\'+9\r\n\'-x\r\n\'@y\r\n"a,""b"""\r\n-3\r\n\r\n');

const staff = (o) => ({ emp_id: 'X', username: 'x', name: 'Someone', role: 'faculty', designation: 'Staff', company: 'AIMS-COLLEGE', status: 'active', days: [], last: null, ...o });
const yes = [{ role: 'hod' }, { role: 'principal' }, { designation: 'Doctor' }, { designation: 'Doctor', status: 'on-leave' }, { leave_category: 'teaching' }];
const no = [{}, { designation: 'Library Assistant' }, { role: 'hod', company: 'AIMS-OTHER STAFF' }, { designation: 'Doctor', status: 'resigned' }, { designation: 'Doctor', status: 'suspended' },
  { designation: 'Doctor', name: 'Demo Doctor' }, { designation: 'Doctor', leave_category: 'nonteaching' }];
yes.forEach((o) => assert.ok(isTeaching(staff(o)), JSON.stringify(o))); no.forEach((o) => assert.ok(!isTeaching(staff(o)), JSON.stringify(o)));

// People, not accounts: same roll number or a listed old login merges; the same name alone does not.
const doc = (emp_id, days, o = {}) => staff({ emp_id, designation: 'Doctor', name: 'Swathi', days, last: days.at(-1) || null, ...o });
const merged = peopleFrom({ people: [doc('A1', ['2026-12-01']), doc('A2', []), doc('OLD9', [])], sections: [] }, 'faculty', undefined, { old9: 'A1' });
assert.deepEqual(merged.map((p) => p.id), ['A1', 'A2']);
const stu = (emp_id, roll_no, days, o = {}) => ({ emp_id, roll_no, username: emp_id, name: `S ${emp_id}`, role: 'student', status: 'active', program_id: 'MBBS', study_year: 1, days, last: days.at(-1) || null, ...o });
const people = peopleFrom({ sections: [], people: [stu('1', '1', ['2026-11-17', '2026-12-16']), stu('1b', '1', ['2026-12-16', '2026-12-17']), stu('2', '2', [], { status: 'suspended' }),
  stu('3', '3', ['2026-12-10'], { program_id: 'NURS', study_year: 2 }), stu('4', '4', [], { status: 'terminated' })] }, 'students', (u) => (u.roll_no === '1' ? 'A' : ''));
assert.deepEqual(people.map((p) => [p.id, p.cls, p.section, p.suspended]), [['1', 'I MBBS', 'A', false], ['2', 'I MBBS', '', true], ['3', 'II Nursing', '', false]]);

const r = usageReport(people, '2026-01-01', today);
assert.deepEqual(r.totals, { roll: 3, today: 1, week: 1, month: 2, inactive: 2, noneThisMonth: 1 });
assert.equal(r.daily.length, 30); assert.deepEqual([r.daily[0], r.daily.at(-1)], [{ day: '2026-11-17', n: 1 }, { day: '2026-12-16', n: 1 }]); // 30 complete days, today left out
assert.deepEqual(r.rows.map((x) => x.id), ['2', '3', '1']); assert.deepEqual([r.rows[2].active, r.rows[2].month], [2, 2]); // 17 Nov is day 31
assert.deepEqual(r.levels, { daily: 0, sometimes: 0, rare: 1, inactive: 2 });
const f = usageReport(people, '2026-01-01', today, { dept: 'MBBS', level: 'inactive', search: 'zzz' });
assert.deepEqual([f.totals.roll, f.count, f.levels.inactive], [2, 0, 1]); // search and level change the rows, not the totals
const many = Array.from({ length: 120 }, (_, i) => ({ id: String(i).padStart(3, '0'), name: 'n', days: [], last: null, dept: 'D', year: null, section: '', cls: '' }));
assert.deepEqual([1, 3, 99].map((page) => usageReport(many, null, today, { page }).rows.length), [50, 20, 20]); assert.equal(usageReport(many, null, today, { all: true }).rows.length, 120);
assert.equal(usageReport(many, null, today).daily.length, 0);

// Class coordinators: a whole class, one section, or nobody's; a student's own section comes before the class.
const kids = [['a', 'B1', 'A'], ['b', 'B1', 'B'], ['c', 'B1', ''], ['d', 'B2', 'A']].map(([id, batch, section]) => ({ id, batch, section }));
const co = [{ batch_id: 'B1', section: '', emp_id: 'C' }, { batch_id: 'B1', section: 'A', emp_id: 'S' }], of = (emp) => studentsOf(kids, co.filter((c) => c.emp_id === emp)).map((k) => k.id);
assert.deepEqual([of('C'), of('S'), of('X')], [['a', 'b', 'c'], ['a'], []]);
assert.deepEqual(kids.map((k) => coordinatorFor(co, k.batch, k.section)?.emp_id), ['S', 'C', 'C', undefined]);
console.log('usage.check: all passed');
