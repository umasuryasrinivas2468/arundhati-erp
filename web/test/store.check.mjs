// Offline check of the table mapping (no database needed):
//   node test/store.check.mjs <backup.json>
// backup -> rows (what the migration writes) -> legacy object (what the app reads). It must equal the original,
// apart from the intended differences: passwords are gone, duplicate users collapsed, unknown-employee
// attendance is parked in attendance_unmatched, announcements get an explicit audience.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { COLLS, rowsFor, dbFromTables, hashPassword, verifyPassword, fixTime } from '../lib/store.js';

const src = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))[0].data;
const seen = new Set(); src.users = src.users.filter((u) => !seen.has(u.empId) && seen.add(u.empId));
const known = new Set(src.users.map((u) => u.empId));
const T = { departments: [], batches: [] };
const TABLE = { users: 'users', uploads: 'attendance_imports', attendance: 'attendance', announcements: 'announcements', notifications: 'notifications', leaves: 'leaves', feePayments: 'fee_payments', reviews: 'reviews', documents: 'hr_documents', regularizations: 'regularizations' };
for (const c of COLLS) {
  const r = rowsFor(c, src[c] || [], known);
  T[TABLE[c]] = r.rows;
  if (c === 'users') T.batches = [...r.side.batches.values()];
  if (c === 'announcements') T.announcement_audience = r.audience;
  if (c === 'attendance') T.unmatched = r.unmatched;
}
T.settings = [{ key: 'institution', value: src.institution }];
T.roster_imports = (src.rosterImports || []).map((id) => ({ id }));
// what Postgres hands back for typed columns: times as HH:MM:SS, timestamps with +00:00
const pg = (rs) => JSON.parse(JSON.stringify(rs)).map((r) => ({ ...r, ...(r.in_time ? { in_time: r.in_time + ':00' } : {}), ...(r.out_time ? { out_time: r.out_time + ':00' } : {}) }));
for (const k of Object.keys(T)) if (Array.isArray(T[k])) T[k] = pg(T[k]);
const back = dbFromTables(T);

const strip = (u) => { const { password, ...x } = u; if (x.status === 'active') delete x.status; return x; };
const norm = (o) => JSON.parse(JSON.stringify(o, (k, v) => (v === null ? undefined : v)));
const sortBy = (a, f) => [...a].sort((x, y) => (f(x) < f(y) ? -1 : 1));

assert.deepEqual(sortBy(back.users.map(norm), (u) => u.empId), sortBy(src.users.map(strip).map(norm), (u) => u.empId), 'users differ');
const att = src.attendance.filter((r) => known.has(r.empId)).map((r) => ({ ...r, inTime: fixTime(r.inTime) ?? '', outTime: fixTime(r.outTime) ?? '' }));
assert.deepEqual(sortBy(back.attendance.map(norm), (r) => r.empId + r.date), sortBy(att.map(norm), (r) => r.empId + r.date), 'attendance differs');
assert.equal(T.unmatched.length, src.attendance.length - att.length);
for (const c of ['uploads', 'notifications', 'leaves']) assert.deepEqual(sortBy(back[c].map(norm), (x) => x.id), sortBy((src[c] || []).map(norm), (x) => x.id), `${c} differ`);
assert.deepEqual(back.announcements.map(norm), src.announcements.map((a) => norm({ ...a, audience: a.audience?.length ? a.audience : ['all'] })), 'announcements differ');
assert.equal(back.institution, src.institution);
assert.deepEqual(back.rosterImports, src.rosterImports);

// a leave with history + half day, a regularization with a proof, and a user with an unknown field survive a round trip
const extra = {
  leaves: [{ id: 'L1', empId: 'C037', type: 'CL', from: '2026-12-01', to: '2026-12-02', halfDay: true, reason: 'x', status: 'Pending HOD', history: [{ by: 'C037', at: 'now' }], appliedAt: 'z' }],
  regularizations: [{ id: 'R1', empId: 'C037', date: '2026-12-01', reason: 'r', proof: { name: 'a.pdf', url: '/api/file?kind=reg&id=R1' }, status: 'Pending', at: '2026-12-01T00:00:00.000Z' }],
};
for (const [c, items] of Object.entries(extra)) {
  const r = rowsFor(c, items, known);
  const t = { [TABLE[c]]: pg(r.rows) };
  assert.deepEqual(norm(dbFromTables(t)[c]), norm(items), `${c} round trip`);
}
const pw = hashPassword('s3cret'); assert.ok(verifyPassword('s3cret', pw) && !verifyPassword('nope', pw)); assert.ok(!pw.includes('s3cret'));
console.log('store mapping OK:', back.users.length, 'users,', back.attendance.length, 'attendance,', T.unmatched.length, 'unmatched');
