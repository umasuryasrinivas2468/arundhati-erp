// Security + sync check for app/api/[op]/route.js against a fake Supabase. Needs a build first:
//   npm run build && node test/api.check.mjs
import http from 'node:http';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const SB = 3197, APP = 3196;
const users = [
  { empId: 'ADM001', username: 'admin', password: 'adminpw', role: 'admin', name: 'Admin' },
  { empId: 'P1', username: 'prin', password: 'prinpw', role: 'principal', name: 'Principal' },
  { empId: 'D1', username: 'dean', password: 'deanpw', role: 'dean', name: 'Dean' },
  { empId: 'H1', username: 'hod', password: 'hodpw', role: 'hod', dept: 'PATH', name: 'Hod' },
  { empId: 'F1', username: 'fac', password: 'facpw', role: 'faculty', dept: 'PATH', name: 'Fac', phone: '999', company: 'AIMS-COLLEGE' },
  { empId: 'F2', username: 'fac2', password: 'fac2pw', role: 'faculty', dept: 'ANAT', name: 'Fac2', company: 'AIMS-HOSPITAL' },
  { empId: 'S1', rollNo: 'S1', username: 's1', password: 's1pw', role: 'student', name: 'Stu' },
  // already on the server with a changed password: the paramedical roster import must leave it alone
  { empId: '2308364039', rollNo: '2308364039', username: '2308364039@aims.ac.in', password: 'changed', role: 'student', name: 'Revella Angeleena' },
];
let row = {
  data: { version: 6, users, attendance: [{ empId: 'F1', date: '2026-11-01', status: 'P' }, { empId: 'F2', date: '2026-11-01', status: 'A' }],
    leaves: [{ id: 'L2', empId: 'F2', status: 'Pending HOD', history: [] }], announcements: [{ id: 'A1', title: 'hospital only', audience: ['hospital'] }],
    notifications: [{ id: 'N1', to: 'F2', text: 'x', read: false }], uploads: [], feePayments: [] },
  updated_at: '2026-11-28T00:00:00.000Z',
};
let n = 0;
const files = new Map();
const fake = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
    const b = Buffer.concat(chunks);
    if (u.pathname.startsWith('/storage/v1/object/')) {
      if (req.method === 'POST') { files.set(u.pathname, b); return res.end('{}'); }
      if (files.has(u.pathname)) { res.setHeader('Content-Type', 'application/pdf'); return res.end(files.get(u.pathname)); }
      res.statusCode = 404; return res.end('{}');
    }
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET') return res.end(JSON.stringify([{ data: row.data, updated_at: row.updated_at }]));
    if (req.method === 'PATCH') {
      if (Date.parse(u.searchParams.get('updated_at').slice(3)) !== Date.parse(row.updated_at)) return res.end('[]');
      row = { data: JSON.parse(b).data, updated_at: new Date(Date.parse('2026-11-28T00:00:00Z') + 1000 * ++n).toISOString() };
      return res.end(JSON.stringify([{ updated_at: row.updated_at }]));
    }
    res.statusCode = 405; res.end('[]');
  });
}).listen(SB);

const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(APP)], {
  env: { ...process.env, SUPABASE_URL: `http://127.0.0.1:${SB}`, SUPABASE_SERVICE_ROLE_KEY: 'svc', SESSION_SECRET: 'x'.repeat(40) }, stdio: 'ignore',
});
const base = `http://127.0.0.1:${APP}/api`;
for (let i = 0; ; i++) { try { await fetch(`${base}/db`); break; } catch { if (i > 60) throw new Error('app did not start'); await new Promise((r) => setTimeout(r, 500)); } }

const call = async (path, { method = 'GET', body, sid } = {}) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(sid ? { cookie: `sid=${sid}` } : {}) }, body: body && JSON.stringify(body) });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { j = text; }
  return { status: r.status, j, sid: /sid=([^;]*)/.exec(r.headers.get('set-cookie') || '')?.[1] };
};
const login = async (username, password) => (await call('/login', { method: 'POST', body: { username, password } })).sid;
const put = (sid, changes, ver) => call('/db', { method: 'PUT', sid, body: { changes, ver } });
const noPw = (db) => db.users.every((u) => !('password' in u));
const find = (coll, id, k = 'id') => row.data[coll].find((x) => x[k] === id);

try {
  // signed out: nothing readable or writable
  let r = await call('/db'); assert.equal(r.status, 401); assert.equal(r.j.db, undefined);
  r = await put(null, { users: { del: ['ADM001'] } }); assert.equal(r.status, 401);
  r = await call('/db', { sid: 'forged.9999999999999.mac' }); assert.equal(r.status, 401);
  assert.equal((await call('/login', { method: 'POST', body: { username: 'fac', password: 'nope' } })).status, 401);

  // the first database read after a deploy (here: that login) applies the one-time roster import
  // (lib/students.js): new students are added, existing accounts untouched, recorded so it never reruns
  const imported = row.data.users.length - users.length;
  assert.equal(imported, 234); assert.deepEqual(row.data.rosterImports, ['paramedical-ii-iii-2026-11']);
  assert.equal(find('users', '2308364039', 'empId').password, 'changed');
  const para = find('users', '2410767001', 'empId');
  assert.deepEqual([para.role, para.course, para.year, para.password, para.username], ['student', 'Nursing', 2, '2410767001', '2410767001@aims.ac.in']);
  assert.ok(!row.data.users.some((u) => u.course && u.year === 1));
  assert.ok(await login('AIMS/MLT/2419', 'AIMS/MLT/2419')); assert.ok(await login('2307321001@aims.ac.in', '2307321001'));

  // faculty: own records only, no passwords, no students, only announcements for their group
  const fac = await login('fac', 'facpw'); assert.ok(fac);
  r = await call('/db', { sid: fac }); assert.equal(r.j.me, 'F1'); const fv = r.j.db; const fver = r.j.ver;
  assert.ok(noPw(fv)); assert.ok(!fv.users.some((u) => u.role === 'student'));
  assert.deepEqual(fv.attendance.map((a) => a.empId), ['F1']); assert.equal(fv.leaves.length, 0); assert.equal(fv.notifications.length, 0);
  assert.equal(fv.announcements.length, 0); assert.equal(fv.users.find((u) => u.empId === 'F2').phone, undefined);
  assert.equal((await call(`/db?since=${encodeURIComponent(fver)}`, { sid: fac })).j.same, true);

  // faculty can't delete or rewrite: only an own pending leave (+ its notification) lands
  await put(fac, {
    users: { put: [{ ...users[4], role: 'admin' }], del: ['ADM001'] }, attendance: { del: ['F2|2026-11-01'] },
    leaves: { put: [{ id: 'L1', empId: 'F1', status: 'Pending HOD', history: [] }, { id: 'LX', empId: 'F1', status: 'Approved' }, { id: 'L2', empId: 'F2', status: 'Approved' }] },
    notifications: { put: [{ id: 'N2', to: 'H1', text: 'Fac applied', read: true }, { id: 'N1', to: 'F2', text: 'x', read: true }] },
  }, fver);
  assert.equal(row.data.users.length, users.length + imported); assert.equal(find('users', 'F1', 'empId').role, 'faculty'); assert.equal(row.data.attendance.length, 2);
  assert.deepEqual(row.data.leaves.map((l) => `${l.id}:${l.status}`).sort(), ['L1:Pending HOD', 'L2:Pending HOD']);
  assert.equal(find('notifications', 'N2').read, false); assert.equal(find('notifications', 'N1').read, false);
  assert.notEqual((await call(`/db?since=${encodeURIComponent(fver)}`, { sid: fac })).j.same, true);

  // HOD recommends own-dept leave only
  const hod = await login('hod', 'hodpw');
  r = await call('/db', { sid: hod }); assert.deepEqual(r.j.db.leaves.map((l) => l.id), ['L1']); assert.equal(r.j.db.announcements.length, 1);
  await put(hod, { leaves: { put: [{ ...r.j.db.leaves[0], status: 'Pending Principal', history: [{ by: 'H1' }] }, { id: 'L2', empId: 'F2', status: 'Rejected' }] } }, r.j.ver);
  assert.equal(find('leaves', 'L1').status, 'Pending Principal'); assert.equal(find('leaves', 'L2').status, 'Pending HOD');

  // student sees self only
  const stu = await login('s1', 's1pw'); r = await call('/db', { sid: stu });
  assert.ok(noPw(r.j.db)); assert.equal(r.j.db.users.filter((u) => u.role === 'student').length, 1);

  // principal + dean edit at the same time from the same stale version: both changes survive
  const pr = await login('prin', 'prinpw'), dn = await login('dean', 'deanpw');
  r = await call('/db', { sid: pr }); assert.ok(noPw(r.j.db)); const stale = r.j.ver;
  const f1 = r.j.db.users.find((u) => u.empId === 'F1');
  assert.equal((await put(pr, { users: { put: [{ ...f1, phone: '111', password: 'hacked' }] } }, stale)).j.behind, false);
  r = await put(dn, { attendance: { put: [{ empId: 'F1', date: '2026-11-02', status: 'P' }] } }, stale);
  assert.equal(r.j.behind, true);
  assert.equal(find('users', 'F1', 'empId').phone, '111'); assert.equal(find('users', 'F1', 'empId').password, 'facpw');
  assert.equal(row.data.attendance.length, 3);

  // admin sees passwords and can set one; blank keeps the stored one; leaders can delete
  const adm = await login('admin', 'adminpw'); r = await call('/db', { sid: adm });
  const au = (id) => r.j.db.users.find((u) => u.empId === id);
  assert.equal(au('F2').password, 'fac2pw');
  await put(adm, { users: { put: [{ ...au('F2'), password: 'newpw' }, { ...au('F1'), password: '' }] }, attendance: { del: ['F1|2026-11-02'] } }, r.j.ver);
  assert.equal(find('users', 'F2', 'empId').password, 'newpw'); assert.equal(find('users', 'F1', 'empId').password, 'facpw');
  assert.equal(row.data.attendance.length, 2);

  // announcement PDF goes to Storage; only its audience can fetch it
  const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test').toString('base64');
  await put(adm, { announcements: { put: [{ id: 'A2', title: 'circular', audience: ['hospital'], pdf: { name: 'c.pdf', dataUrl: pdf } }] } }, null);
  assert.deepEqual(find('announcements', 'A2').pdf, { name: 'c.pdf', size: 13, url: '/api/pdf?id=A2' });
  assert.equal((await call('/pdf?id=A2', { sid: adm })).j, '%PDF-1.4 test');
  assert.equal((await call('/pdf?id=A2', { sid: fac })).status, 404);
  assert.equal((await call('/pdf?id=A2')).status, 401);
  assert.equal((await put(adm, { announcements: { put: [{ id: 'A3', pdf: { dataUrl: 'data:application/pdf;base64,' + Buffer.from('<html>').toString('base64') } }] } }, null)).status, 500);

  // own password change needs the current one
  assert.equal((await call('/password', { method: 'POST', sid: fac, body: { current: 'bad', next: 'newfacpw' } })).status, 400);
  assert.equal((await call('/password', { method: 'POST', sid: fac, body: { current: 'facpw', next: 'newfacpw' } })).j.ok, true);
  assert.ok(await login('fac', 'newfacpw'));

  // an imported student an admin deletes stays deleted
  r = await call('/db', { sid: adm }); await put(adm, { users: { del: ['2410767001'] } }, r.j.ver);
  await call('/db', { sid: adm }); assert.equal(find('users', '2410767001', 'empId'), undefined);

  console.log('api.check: all passed');
} finally { app.kill(); fake.close(); }
