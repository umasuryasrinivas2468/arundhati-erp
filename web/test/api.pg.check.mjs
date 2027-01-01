// Full API check (every role, every write rule) against a real throwaway Postgres with the schema and db/006_api.sql.
//   npm run build && node test/api.pg.check.mjs
// Differences from the old check are deliberate behaviour changes: passwords are hashed (checked with verifyPassword),
// nobody (not even admin) receives passwords from /api/db, and the fixture leaves carry the type/dates every real leave has
// (the leaves table requires them; the old blob did not).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { COLLS, rowsFor, hashPassword, verifyPassword, upsert, dbFromTables } from '../lib/store.js';

const PGPORT = Number(process.env.CHECK_PG_PORT || 54339), APP = Number(process.env.CHECK_APP_PORT || 3196);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-apicheck-'));
const URL_ = `postgres://postgres:postgres@localhost:${PGPORT}/postgres`;

const users = [
  { empId: 'ADM001', username: 'admin', password: 'adminpw', role: 'admin', name: 'Admin' },
  { empId: 'P1', username: 'prin', password: 'prinpw', role: 'principal', name: 'Principal' },
  { empId: 'D1', username: 'dean', password: 'deanpw', role: 'dean', name: 'Dean' },
  { empId: 'H1', username: 'hod', password: 'hodpw', role: 'hod', dept: 'PATH', name: 'Hod' },
  { empId: 'F1', username: 'fac', password: 'facpw', role: 'faculty', dept: 'PATH', name: 'Fac', phone: '999', company: 'AIMS-COLLEGE', designation: 'Professor' },
  { empId: 'F2', username: 'fac2', password: 'fac2pw', role: 'faculty', dept: 'ANAT', name: 'Fac2', company: 'AIMS-HOSPITAL' },
  { empId: 'S1', rollNo: 'S1', username: 's1', password: 's1pw', role: 'student', name: 'Stu', year: 1 },
  { empId: 'HR1', username: 'hr', password: 'hrpw', role: 'hr', name: 'HR Office' },
  { empId: '2308364039', rollNo: '2308364039', username: '2308364039@aims.ac.in', password: 'changed', role: 'student', name: 'Revella Angeleena' },
];
const fixture = { users, attendance: [{ empId: 'F1', date: '2026-11-01', status: 'P' }, { empId: 'F2', date: '2026-11-01', status: 'A' }],
  leaves: [{ id: 'L2', empId: 'F2', type: 'CL', from: '2026-12-01', to: '2026-12-01', days: 1, status: 'Pending HOD', history: [] }], announcements: [{ id: 'A1', title: 'hospital only', audience: ['hospital'] },
    { id: 'A3', title: '1st years', audience: ['year:1'] }, { id: 'A4', title: 'pathology', audience: ['dept:PATH'] },
    { id: 'A5', title: 'all staff', audience: ['staff'] }, { id: 'A6', title: 'all students', audience: ['students'] }, { id: 'A7', title: '2nd years', audience: ['year:2'] }],
  notifications: [{ id: 'N1', to: 'F2', text: 'x', read: false }], uploads: [], feePayments: [] };

// ---------- a throwaway Postgres with the schema and the fixture ----------
const server = new EmbeddedPostgres({ databaseDir: path.join(tmp, 'pg'), user: 'postgres', password: 'postgres', port: PGPORT, persistent: false,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: (m) => process.env.DEBUG && console.log('[pg]', String(m).trim()), onError: (e) => process.env.DEBUG && console.error(String(e).trim()) });
await server.initialise(); await server.start();
const c = new pg.Client({ connectionString: URL_ }); await c.connect();
await c.query(fs.readFileSync(new URL('../db/001_schema.sql', import.meta.url), 'utf8'));
await c.query(fs.readFileSync(new URL('../db/006_api.sql', import.meta.url), 'utf8')); // the functions lib/store.js calls
await c.query(fs.readFileSync(new URL('../db/013_biometric_punches.sql', import.meta.url), 'utf8'));
await c.query(fs.readFileSync(new URL('../db/016_rating_out_of_10.sql', import.meta.url), 'utf8'));
{
  const known = new Set(users.map((u) => u.empId)), rows = {};
  const add = (t, r) => (rows[t] = rows[t] || []).push(...r);
  const TABLE = { users: 'users', uploads: 'attendance_imports', attendance: 'attendance', announcements: 'announcements', notifications: 'notifications',
    leaves: 'leaves', feePayments: 'fee_payments', reviews: 'reviews', documents: 'hr_documents', regularizations: 'regularizations' };
  for (const coll of COLLS) {
    const r = rowsFor(coll, fixture[coll] || [], known);
    if (coll === 'users') { add('departments', [...r.side.departments].map((id) => ({ id, name: id }))); add('batches', [...r.side.batches.values()]); }
    add(TABLE[coll], r.rows); if (r.audience.length) add('announcement_audience', r.audience);
  }
  rows.user_credentials = users.map((u) => ({ emp_id: u.empId, password_hash: hashPassword(u.password), must_change: false }));
  for (const [t, k] of [['departments', 'id'], ['batches', 'id'], ['users', 'emp_id'], ['user_credentials', 'emp_id'], ['attendance', 'emp_id,date'],
    ['announcements', 'id'], ['announcement_audience', 'announcement_id,audience'], ['notifications', 'id'], ['leaves', 'id']]) await upsert(c, t, rows[t] || [], k);
}
const TABLES = ['settings', 'batches', 'users', 'attendance', 'attendance_imports', 'leaves', 'announcements', 'announcement_audience', 'notifications',
  'fee_payments', 'reviews', 'hr_documents', 'regularizations', 'roster_imports'];
const state = async () => { const t = {}; for (const x of TABLES) t[x] = (await c.query(`select to_jsonb(r) j from ${x} r`)).rows.map((r) => r.j); return dbFromTables(t); };
const pw = async (empId, p) => verifyPassword(p, (await c.query('select password_hash from user_credentials where emp_id = $1', [empId])).rows[0]?.password_hash);

const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(APP)], {
  env: { ...process.env, DATABASE_URL: URL_, SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', LOCAL_FILES_DIR: path.join(tmp, 'files'), SESSION_SECRET: 'x'.repeat(40), PUNCH_SYNC_KEY: 'k'.repeat(40) }, stdio: 'ignore',
});
const base = `http://127.0.0.1:${APP}/api`;
for (let i = 0; ; i++) { try { await fetch(`${base}/db`); break; } catch { if (i > 60) throw new Error('app did not start'); await new Promise((r) => setTimeout(r, 500)); } }

const call = async (p, { method = 'GET', body, sid } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(sid ? { cookie: `sid=${sid}` } : {}) }, body: body && JSON.stringify(body) });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { j = text; }
  return { status: r.status, j, sid: /sid=([^;]*)/.exec(r.headers.get('set-cookie') || '')?.[1] };
};
const login = async (username, password, next) => (await call('/login', { method: 'POST', body: { username, password, next } })).sid;
const put = (sid, changes, ver) => call('/db', { method: 'PUT', sid, body: { changes, ver } });
const noPw = (db) => db.users.every((u) => !('password' in u));
let S; const find = (coll, id, k = 'id') => S[coll].find((x) => x[k] === id);
const fresh = async () => { S = await state(); };

let step = 'start';
try {
  step = 'signed out';
  let r = await call('/db'); assert.equal(r.status, 401); assert.equal(r.j.db, undefined);
  r = await put(null, { users: { del: ['ADM001'] } }); assert.equal(r.status, 401);
  r = await call('/db', { sid: 'forged.9999999999999.mac' }); assert.equal(r.status, 401);
  assert.equal((await call('/login', { method: 'POST', body: { username: 'fac', password: 'nope' } })).status, 401);

  step = 'roster import';
  await fresh();
  const imported = S.users.length - users.length;
  assert.equal(imported, 234 + 150); assert.deepEqual([...S.rosterImports].sort(), ['hr-office-login-2026-11', 'mbbs-i-2026-27', 'paramedical-ii-iii-2026-11']);
  assert.equal(find('users', 'HR001', 'empId'), undefined);
  assert.ok(await pw('2308364039', 'changed'));
  const para = find('users', '2410767001', 'empId');
  assert.deepEqual([para.role, para.course, para.year, para.username], ['student', 'Nursing', 2, '2410767001@aims.ac.in']); assert.ok(await pw('2410767001', '2410767001'));
  assert.ok(!S.users.some((u) => u.course && u.course !== 'MBBS' && u.year === 1)); // paramedical 1st years get no login
  const mb1 = find('users', '2601052001', 'empId');
  assert.deepEqual([mb1.role, mb1.course || 'MBBS', mb1.year, mb1.category, mb1.batch], ['student', 'MBBS', 1, 'A', 'I MBBS (2026–27)']); assert.ok(await pw('2601052001', '2601052001'));
  
  step = 'default password must be replaced';
  const first = (body) => call('/login', { method: 'POST', body: { username: 'AIMS/MLT/2419', password: 'AIMS/MLT/2419', ...body } });
  r = await first(); assert.deepEqual([r.status, r.j.mustChange, r.sid], [403, true, undefined]);
  for (const next of ['short', 'AIMS/MLT/2419', 'nocapital#123', 'NoNumber#', 'NoSpecial123', '', null, 12]) {
    r = await first({ next }); assert.deepEqual([r.status, r.j.mustChange, r.sid], [400, true, undefined], String(next));
  }
  assert.equal((await first({ password: 'wrong', next: 'GoodPass#1' })).status, 401); assert.ok(await pw('AIMS/MLT/2419', 'AIMS/MLT/2419')); // nothing changed so far
  r = await first({ next: 'GoodPass#1' }); assert.equal(r.status, 200); assert.equal((await call('/db', { sid: r.sid })).status, 200);
  assert.equal((await first()).status, 401); assert.ok(await login('AIMS/MLT/2419', 'GoodPass#1')); // the old one is dead, the new one just signs in
  assert.ok(await login('2307321001@aims.ac.in', '2307321001', 'GoodPass#1'));

  step = 'faculty view';
  const fac = await login('fac', 'facpw'); assert.ok(fac);
  r = await call('/db', { sid: fac }); assert.equal(r.j.me, 'F1'); const fv = r.j.db; const fver = r.j.ver;
  assert.ok(noPw(fv)); assert.ok(!fv.users.some((u) => u.role === 'student'));
  assert.deepEqual(fv.attendance.map((a) => a.empId), ['F1']); assert.equal(fv.leaves.length, 0); assert.equal(fv.notifications.length, 0);
  assert.deepEqual(fv.announcements.map((a) => a.id).sort(), ['A4', 'A5']); assert.equal(fv.users.find((u) => u.empId === 'F2').phone, undefined);
  assert.equal((await call(`/db?since=${encodeURIComponent(fver)}`, { sid: fac })).j.same, true);

  step = 'only the admin username is an admin';
  const other = dbFromTables({ settings: [], users: [{ emp_id: 'C1', username: 'c1', name: 'x', role: 'admin' }, { emp_id: 'ADM001', username: 'admin', name: 'x', role: 'admin' }] }).users;
  assert.deepEqual(other.map((u) => u.role), ['faculty', 'admin']);
  assert.equal(rowsFor('users', [{ empId: 'C1', username: 'c1', name: 'x', role: 'admin' }]).rows[0].role, 'faculty');

  step = 'faculty writes limited';
  await put(fac, {
    users: { put: [{ ...users[4], role: 'admin' }], del: ['ADM001'] }, attendance: { del: ['F2|2026-11-01'] },
    leaves: { put: [{ id: 'L1', empId: 'F1', type: 'CL', from: '2026-12-01', to: '2026-12-01', days: 1, status: 'Pending HOD', substitute: 'H1', coverNote: 'Mon 9-10' + 'x'.repeat(300), history: [] }, { id: 'L3', empId: 'F1', type: 'CL', from: '2026-12-03', to: '2026-12-03', days: 1, status: 'Pending HOD', substitute: 'F2', history: [] }, { id: 'LX', empId: 'F1', type: 'CL', from: '2026-12-01', to: '2026-12-01', days: 1, status: 'Approved' }, { id: 'L2', empId: 'F2', type: 'CL', from: '2026-12-01', to: '2026-12-01', days: 1, status: 'Approved' }] },
    notifications: { put: [{ id: 'N2', to: 'H1', text: 'Fac applied', read: true }, { id: 'N1', to: 'F2', text: 'x', read: true }, { id: 'NA-A1-F1', to: 'F1', text: 'New announcement', read: true }] },
  }, fver);
  await fresh();
  assert.equal(S.users.length, users.length + imported); assert.equal(find('users', 'F1', 'empId').role, 'faculty'); assert.equal(S.attendance.length, 2);
  assert.deepEqual(S.leaves.map((l) => `${l.id}:${l.status}`).sort(), ['L1:Pending HOD', 'L2:Pending HOD']);
  assert.equal(find('leaves', 'L1').substitute, 'H1'); assert.equal(find('leaves', 'L1').coverNote.length, 200); // class cover is kept, note capped
  assert.equal(S.leaves.some((l) => l.id === 'L3'), false); // cover from another department is refused
  assert.equal(find('notifications', 'N2').read, false); assert.equal(find('notifications', 'N1').read, false);
  assert.equal(find('notifications', 'NA-A1-F1').read, true); // your own read mark for a notice is kept
  assert.notEqual((await call(`/db?since=${encodeURIComponent(fver)}`, { sid: fac })).j.same, true);

  step = 'HOD';
  const hod = await login('hod', 'hodpw');
  r = await call('/db', { sid: hod }); assert.deepEqual(r.j.db.leaves.map((l) => l.id), ['L1']); assert.equal(r.j.db.announcements.length, 6);
  await put(hod, { leaves: { put: [{ ...r.j.db.leaves[0], status: 'Pending Principal', history: [{ by: 'H1' }] }, { id: 'L2', empId: 'F2', type: 'CL', from: '2026-12-01', to: '2026-12-01', days: 1, status: 'Rejected' }] } }, r.j.ver);
  await fresh(); assert.equal(find('leaves', 'L1').status, 'Pending Principal'); assert.equal(find('leaves', 'L2').status, 'Pending HOD');

  step = 'CL monthly cap for a doctor with unused months';
  r = await call('/db', { sid: fac });
  const cl = (id, from, days = 1) => ({ id, empId: 'F1', type: 'CL', from, to: from, days, status: 'Pending HOD', substitute: 'H1', history: [] });
  await put(fac, { leaves: { put: [cl('L4', '2026-12-05', 4), cl('L5', '2026-12-08'), cl('L6', '2027-01-04')] } }, r.j.ver);
  await fresh(); // nothing used before December, so up to 5: L1 uses one, L4 the other four, L5 is refused, January starts again
  assert.ok(S.leaves.some((l) => l.id === 'L4')); assert.equal(S.leaves.some((l) => l.id === 'L5'), false); assert.ok(S.leaves.some((l) => l.id === 'L6'));

  step = 'student';
  const stu = await login('s1', 's1pw'); r = await call('/db', { sid: stu });
  assert.ok(noPw(r.j.db)); assert.equal(r.j.db.users.filter((u) => u.role === 'student').length, 1);
  assert.deepEqual(r.j.db.announcements.map((a) => a.id).sort(), ['A3', 'A6']); // no staff notices, no other year's

  step = 'fake notifications are refused';
  await put(stu, { notifications: { put: [{ id: 'X1', to: 'F1', text: 'fake' }, { id: 'X2', to: 'P1', text: 'fake' }, { id: 'X3', to: 'S1', text: 'fake' }] } }, null);
  await put(fac, { notifications: { put: [{ id: 'X4', to: 'S1', text: 'fake' }, { id: 'X5', to: 'H1', text: 'no leave behind it' }] } }, null);
  // cancelling a leave may tell the HOD, the Principal and the cover colleague (here the HOD again), nobody else
  await put(fac, { leaves: { put: [{ id: 'L4', empId: 'F1', status: 'Cancelled', history: [] }] }, notifications: { put: [{ id: 'X6', to: 'H1', text: 'ok' }, { id: 'X7', to: 'H1', text: 'ok' }, { id: 'X8', to: 'H1', text: 'third' }, { id: 'X9', to: 'D1', text: 'not concerned' }] } }, null);
  await fresh(); assert.equal(find('leaves', 'L4').status, 'Cancelled');
  assert.deepEqual(S.notifications.map((n) => n.id).filter((id) => id.startsWith('X')).sort(), ['X6', 'X7']);

  step = 'personal details';
  const mine = { gender: 'Female', dob: '2006-02-28' }, save = (sid, body) => call('/personal', { method: 'POST', sid, body });
  assert.equal((await save(null, mine)).status, 401); assert.equal((await save(fac, mine)).status, 403);
  for (const bad of [{}, { ...mine, gender: 'x' }, { ...mine, dob: '2006-02-30' }, { ...mine, dob: '2025-01-01' }, { ...mine, dob: 5 }]) assert.equal((await save(stu, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await save(stu, { ...mine, role: 'admin', empId: 'F1' })).status, 200);
  await fresh(); assert.equal(find('users', 'S1', 'empId').role, 'student'); assert.equal(find('users', 'S1', 'empId').name, 'Stu'); assert.equal(find('users', 'F1', 'empId').personal, undefined);
  const seen = async (sid) => (await call('/db', { sid })).j.db.users.find((u) => u.empId === 'S1')?.personal?.dob;
  assert.equal(await seen(stu), '2006-02-28');

  step = 'oversized requests and hidden errors';
  assert.equal((await call('/login', { method: 'POST', body: { username: 'x', password: 'y'.repeat(20000) } })).status, 413);
  assert.equal((await put(stu, { junk: 'z'.repeat(26e6) })).status, 413);
  r = await put(stu, { leaves: { put: 5 } }, null); assert.equal(r.status, 500); assert.equal(r.j.error, 'Something went wrong on the server. Please try again.');

  step = 'faculty timetable access'; // db/014 is not loaded here: staff get an empty timetable, not an error
  assert.equal((await call('/teaching')).status, 401); assert.equal((await call('/teaching', { sid: stu })).status, 403);
  r = await call('/teaching', { sid: fac }); assert.deepEqual([r.status, r.j.classes, r.j.batches], [200, [], []]);

  step = 'principal + dean concurrent';
  const pr = await login('prin', 'prinpw'), dn = await login('dean', 'deanpw');
  assert.equal(await seen(pr), undefined); // personal details: the student and the admin only
  const s1 = (await call('/db', { sid: pr })).j.db.users.find((u) => u.empId === 'S1');
  await put(pr, { users: { put: [{ ...s1, phone: '5' }] } }, null); await fresh(); assert.deepEqual([find('users', 'S1', 'empId').phone, find('users', 'S1', 'empId').personal.dob], ['5', '2006-02-28']); // and another edit keeps them
  r = await call('/db', { sid: pr }); assert.ok(noPw(r.j.db)); const stale = r.j.ver;
  const f1 = r.j.db.users.find((u) => u.empId === 'F1');
  assert.equal((await put(pr, { users: { put: [{ ...f1, phone: '111', password: 'hacked' }] } }, stale)).j.behind, false);
  r = await put(dn, { attendance: { put: [{ empId: 'F1', date: '2026-11-02', status: 'P' }] } }, stale);
  assert.equal(r.j.behind, true);
  await fresh(); assert.equal(find('users', 'F1', 'empId').phone, '111'); assert.ok(await pw('F1', 'facpw')); assert.ok(!(await pw('F1', 'hacked')));
  assert.equal(S.attendance.length, 3);

  step = 'admin';
  const adm = await login('admin', 'adminpw'); r = await call('/db', { sid: adm });
  const au = (id) => r.j.db.users.find((u) => u.empId === id);
  assert.ok(noPw(r.j.db)); // changed: admin no longer receives passwords
  assert.equal(await seen(adm), '2006-02-28');
  await put(adm, { users: { put: [{ ...au('F2'), password: 'newpw' }, { ...au('F1'), password: '' }] }, attendance: { del: ['F1|2026-11-02'] } }, r.j.ver);
  assert.ok(await pw('F2', 'newpw')); assert.ok(await pw('F1', 'facpw'));
  await fresh(); assert.equal(S.attendance.length, 2);

  step = 'announcement PDF';
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test').toString('base64');
  await put(adm, { announcements: { put: [{ id: 'A2', title: 'circular', audience: ['hospital'], pdf: { name: 'c.pdf', dataUrl: pdf } }] } }, null);
  await fresh(); assert.deepEqual(find('announcements', 'A2').pdf, { name: 'c.pdf', size: 13, url: '/api/pdf?id=A2' });
  assert.equal((await call('/pdf?id=A2', { sid: adm })).j, '%PDF-1.4 test');
  assert.equal((await call('/pdf?id=A2', { sid: fac })).status, 404);
  assert.equal((await call('/pdf?id=A2')).status, 401);
  assert.equal((await put(adm, { announcements: { put: [{ id: 'A3', pdf: { dataUrl: 'data:application/pdf;base64,' + Buffer.from('<html>').toString('base64') } }] } }, null)).status, 400);

  step = 'HR profiles';
  const hr = await login('hr', 'hrpw');
  r = await call('/db', { sid: hr }); const hv = r.j.db;
  assert.ok(noPw(hv)); assert.ok(!hv.users.some((u) => u.role === 'student' || u.role === 'admin'));
  assert.ok(hv.users.some((u) => u.empId === 'F2')); assert.deepEqual(hv.feePayments, []);
  assert.deepEqual(hv.announcements.map((a) => a.id), ['A5']);
  step = 'HR posts a notice for 1st years';
  await put(hr, { announcements: { put: [{ id: 'A8', title: 'fee notice', by: 'HR1', audience: ['year:1'] }, { id: 'A9', title: 'forged', by: 'P1', audience: ['all'] }], del: ['A5'] } }, null);
  await fresh(); assert.ok(find('announcements', 'A8')); assert.equal(find('announcements', 'A9'), undefined); assert.ok(find('announcements', 'A5'));
  assert.deepEqual((await call('/db', { sid: stu })).j.db.announcements.map((a) => a.id).sort(), ['A3', 'A6', 'A8']);
  assert.ok((await call('/db', { sid: hr })).j.db.announcements.some((a) => a.id === 'A8')); // the poster sees their own
  await put(hr, { announcements: { del: ['A8'] } }, null); await fresh(); assert.equal(find('announcements', 'A8'), undefined);
  step = 'HR profiles (writes)';
  const f2 = hv.users.find((u) => u.empId === 'F2');
  await put(hr, { users: { put: [
    { ...f2, joinDate: '2026-06-10', status: 'on-leave', role: 'admin', password: 'x', username: 'zz' },
    { empId: 'N1', username: 'n1', password: 'N1', role: 'admin', name: 'New Hire', dept: 'PATH', designation: 'Tutor' },
    { empId: 'N2', username: 'fac', password: 'x', role: 'faculty', name: 'Dup' },
    { empId: 'ADM001', username: 'admin', role: 'admin', name: 'Hacked' },
    { empId: 'HR1', username: 'hr', role: 'admin', name: 'Me' },
  ], del: ['F1'] } }, r.j.ver);
  await fresh();
  const sf2 = find('users', 'F2', 'empId');
  assert.deepEqual([sf2.joinDate, sf2.status, sf2.role, sf2.username], ['2026-06-10', 'on-leave', 'faculty', 'fac2']); assert.ok(await pw('F2', 'newpw'));
  assert.equal(find('users', 'N1', 'empId').role, 'faculty'); assert.ok(await pw('N1', 'N1'));
  assert.equal(find('users', 'N2', 'empId'), undefined); assert.equal(find('users', 'ADM001', 'empId').name, 'Admin');
  assert.equal(find('users', 'HR1', 'empId').role, 'hr'); assert.ok(find('users', 'F1', 'empId'));

  step = 'HR documents + reviews';
  const pdfUrl = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 pan').toString('base64');
  await put(hr, {
    documents: { put: [{ id: 'D1', empId: 'F2', type: 'PAN', title: 'ABCDE1234F', file: { name: 'pan.pdf', dataUrl: pdfUrl }, by: 'HR1', at: '2026-11-30' },
      { id: 'D2', empId: 'S1', type: 'PAN', title: 'student', file: null }] },
    reviews: { put: [{ id: 'R1', empId: 'F2', period: '2025-26', rating: 12, comments: 'Good', by: 'HR1', at: '2026-11-30' }] },
  }, null);
  await fresh();
  assert.deepEqual(find('documents', 'D1').file, { name: 'pan.pdf', size: 12, type: 'application/pdf', url: '/api/file?kind=doc&id=D1' });
  assert.equal(find('documents', 'D2'), undefined); assert.equal(find('reviews', 'R1').rating, 10);
  assert.equal((await call('/file?kind=doc&id=D1', { sid: hr })).j, '%PDF-1.4 pan');
  assert.equal((await call('/file?kind=doc&id=D1', { sid: fac })).status, 404);
  assert.equal(await login('fac2', 'newpw'), undefined); // set by the admin, so temporary
  const f2s = await login('fac2', 'newpw', 'NewFac2#pw'); assert.ok(f2s);
  assert.equal((await call('/file?kind=doc&id=D1', { sid: f2s })).status, 404); // PAN / Aadhaar: HR and admin only
  r = await call('/db', { sid: fac }); assert.deepEqual([r.j.db.reviews, r.j.db.documents], [[], []]);

  step = 'regularizations';
  const png = 'data:image/png;base64,' + Buffer.from('\x89PNG proof', 'latin1').toString('base64');
  await put(f2s, { regularizations: { put: [
    { id: 'G1', empId: 'F2', date: '2026-11-01', reason: 'Punch missed', proof: { name: 'p.png', dataUrl: png }, status: 'Pending', at: '2026-11-30' },
    { id: 'G2', empId: 'F1', date: '2026-11-01', reason: 'Not mine', proof: { name: 'p.png', dataUrl: png }, status: 'Pending', at: '2026-11-30' },
    { id: 'G3', empId: 'F2', date: '2026-11-02', reason: 'No proof', proof: null, status: 'Pending' },
  ] } }, null);
  await fresh();
  assert.equal(find('regularizations', 'G1').proof.url, '/api/file?kind=reg&id=G1');
  assert.equal(find('regularizations', 'G2'), undefined); assert.equal(find('regularizations', 'G3'), undefined);
  await put(f2s, { regularizations: { put: [{ ...find('regularizations', 'G1'), status: 'Approved' }] }, attendance: { put: [{ empId: 'F2', date: '2026-11-01', status: 'P' }] } }, null);
  await fresh();
  const att = (e, d) => S.attendance.find((a) => a.empId === e && a.date === d);
  assert.equal(find('regularizations', 'G1').status, 'Pending'); assert.equal(att('F2', '2026-11-01').status, 'A');
  r = await call('/db', { sid: fac }); assert.equal(r.j.db.regularizations.length, 0);
  r = await call('/db', { sid: f2s }); assert.deepEqual(r.j.db.regularizations.map((x) => x.id), ['G1']);
  await put(hr, { regularizations: { put: [{ ...find('regularizations', 'G1'), status: 'Approved', remark: 'ok' }] },
    attendance: { put: [{ empId: 'F2', date: '2026-11-01', status: 'P', regularized: 'G1' }, { empId: 'S1', date: '2026-11-01', status: 'P' }] } }, null);
  await fresh();
  assert.deepEqual([find('regularizations', 'G1').status, find('regularizations', 'G1').actedBy], ['Approved', 'HR1']);
  assert.equal(att('F2', '2026-11-01').status, 'P'); assert.equal(att('S1', '2026-11-01'), undefined);
  assert.equal((await call('/file?kind=reg&id=G1', { sid: hr })).status, 200);

  step = 'biometric punches';
  const send = async (body, key) => { const x = await fetch(`${base}/punches`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) }); return { status: x.status, j: await x.json() }; };
  const key = 'k'.repeat(40), punch = { code: 'f1', at: '2026-12-01T09:00:00', device: 'Gate' };
  assert.equal((await send({ rows: [punch] })).status, 401); assert.equal((await send({ rows: [punch] }, 'k'.repeat(39))).status, 401);
  assert.equal((await send({ rows: 'x' }, key)).status, 400); assert.equal((await send({ rows: Array(1001).fill(punch) }, key)).status, 400);
  r = await send({ rows: [punch, { code: 'ZZ9', at: '2026-12-01T09:05:00' }, { code: 'S1', at: '2026-12-01T09:06:00' }, { code: 'F1', at: 'junk' }] }, key);
  assert.deepEqual([r.status, r.j.added, r.j.rejected, r.j.unknown], [200, 3, 1, ['ZZ9']]);
  assert.equal((await send({ rows: [punch] }, key)).j.added, 0); // sent twice, stored once
  const range = '/punches?from=2026-12-01&to=2026-12-01';
  assert.equal((await call(range)).status, 401); assert.equal((await call(range, { sid: fac })).status, 403); assert.equal((await call(range, { sid: hod })).status, 403);
  assert.equal((await call('/punches?from=2026-12-02&to=2026-12-01', { sid: hr })).status, 400);
  r = await call(range, { sid: hr }); assert.deepEqual(r.j.rows.map((x) => [x.emp_code, x.name]), [['ZZ9', null], ['F1', 'Fac']]); // no student punches
  assert.equal((await send({ rows: [], devices: Array(201).fill({ serial: 'X' }) }, key)).status, 400);
  assert.equal((await send({ rows: [], devices: [{ serial: 'gate', name: 'Main gate', idleSec: 20 }] }, key)).status, 200);
  r = await call(range, { sid: hr }); assert.deepEqual(r.j.devices.map((d) => [d.serial, d.name, d.online, d.punches]), [['GATE', 'Main gate', true, 1]]);
  assert.ok(r.j.sync.at); assert.equal((await call(`${range}&unmatched=1`, { sid: adm })).j.total, 1); assert.equal((await call(`${range}&q=fac`, { sid: hr })).j.total, 1);

  step = 'an uploaded file cannot pose as a web page';
  await put(f2s, { regularizations: { put: [
    { id: 'G9', empId: 'F2', date: '2026-11-03', reason: 'x', status: 'Pending', at: '2026-11-30', proof: { name: 'p', type: 'text/html', url: '/api/file?kind=reg&id=G9' } },
    { id: 'G9', empId: 'F2', date: '2026-11-03', reason: 'x', status: 'Pending', at: '2026-11-30', proof: { name: 'p.png', dataUrl: png } }] } }, null);
  const file = await fetch(`${base}/file?kind=reg&id=G9`, { headers: { cookie: `sid=${hr}` } });
  assert.deepEqual([file.status, file.headers.get('content-type')], [200, 'application/octet-stream']); assert.match(file.headers.get('content-security-policy'), /script-src 'none'/);
  const page = await fetch(base.replace('/api', '/')), rule = page.headers.get('content-security-policy'), nonce = /'nonce-([^']+)'/.exec(rule)[1];
  const tags = (await page.text()).match(/<script[^>]*>/g); assert.ok(tags.length && tags.every((t) => t.includes(`nonce="${nonce}"`))); assert.ok(!/script-src[^;]*unsafe/.test(rule));

  step = 'HR deletes + resigned';
  await put(hr, { reviews: { del: ['R1'] }, users: { del: ['F2'] } }, null);
  await fresh(); assert.equal(find('reviews', 'R1'), undefined); assert.ok(find('users', 'F2', 'empId'));
  await put(hr, { users: { put: [{ ...find('users', 'F2', 'empId'), status: 'resigned' }] } }, null);
  assert.equal((await call('/db', { sid: f2s })).status, 401);
  assert.equal((await call('/login', { method: 'POST', body: { username: 'fac2', password: 'NewFac2#pw' } })).status, 403);

  step = 'own password';
  assert.equal((await call('/password', { method: 'POST', sid: fac, body: { current: 'bad', next: 'NewFac#pw1' } })).status, 400);
  assert.equal((await call('/password', { method: 'POST', sid: fac, body: { current: 'facpw', next: 'newfacpw' } })).status, 400); // too weak
  assert.equal((await call('/password', { method: 'POST', sid: fac, body: { current: 'facpw', next: 'NewFac#pw1' } })).j.ok, true);
  assert.ok(await login('fac', 'NewFac#pw1'));

  step = 'deleted import stays deleted';
  r = await call('/db', { sid: adm }); await put(adm, { users: { del: ['2410767001'] } }, r.j.ver);
  await call('/db', { sid: adm }); await fresh(); assert.equal(find('users', '2410767001', 'empId'), undefined);

  console.log('api.pg.check: all passed');
} catch (e) { console.error(`FAILED at "${step}":`, e.message); process.exitCode = 1; }
finally {
  app.kill(); await c.end().catch(() => {});
  await Promise.race([server.stop(), new Promise((r) => setTimeout(r, 15000))]); // pg_ctl stop can hang on Windows
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(process.exitCode ?? 0);
}
