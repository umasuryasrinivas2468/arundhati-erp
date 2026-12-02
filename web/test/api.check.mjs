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
  { empId: 'HR1', username: 'hr', password: 'hrpw', role: 'hr', name: 'HR Office' },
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
  // (the HR office login import is skipped here: this fixture already has a user named "hr")
  assert.equal(imported, 234); assert.deepEqual(row.data.rosterImports, ['paramedical-ii-iii-2026-11', 'hr-office-login-2026-11']);
  assert.equal(find('users', 'HR001', 'empId'), undefined);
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

  // HR: all staff (no passwords, no students), may edit profiles but never role/password/admin/HR/students
  const hr = await login('hr', 'hrpw');
  r = await call('/db', { sid: hr }); let hv = r.j.db;
  assert.ok(noPw(hv)); assert.ok(!hv.users.some((u) => u.role === 'student' || u.role === 'admin'));
  assert.ok(hv.users.some((u) => u.empId === 'F2')); assert.deepEqual(hv.feePayments, []);
  const f2 = hv.users.find((u) => u.empId === 'F2');
  await put(hr, { users: { put: [
    { ...f2, joinDate: '2026-06-10', status: 'on-leave', role: 'admin', password: 'x', username: 'zz' },
    { empId: 'N1', username: 'n1', password: 'N1', role: 'admin', name: 'New Hire', dept: 'PATH', designation: 'Tutor' },
    { empId: 'N2', username: 'fac', password: 'x', role: 'faculty', name: 'Dup' },
    { empId: 'ADM001', username: 'admin', role: 'admin', name: 'Hacked' },
    { empId: 'HR1', username: 'hr', role: 'admin', name: 'Me' },
  ], del: ['F1'] } }, r.j.ver);
  const sf2 = find('users', 'F2', 'empId');
  assert.deepEqual([sf2.joinDate, sf2.status, sf2.role, sf2.password, sf2.username], ['2026-06-10', 'on-leave', 'faculty', 'newpw', 'fac2']);
  assert.deepEqual([find('users', 'N1', 'empId').role, find('users', 'N1', 'empId').password], ['faculty', 'N1']);
  assert.equal(find('users', 'N2', 'empId'), undefined); assert.equal(find('users', 'ADM001', 'empId').name, 'Admin');
  assert.equal(find('users', 'HR1', 'empId').role, 'hr'); assert.ok(find('users', 'F1', 'empId'));

  // HR documents and reviews; files are stored privately and only HR/leaders/the employee can open them
  const pdfUrl = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 pan').toString('base64');
  await put(hr, {
    documents: { put: [{ id: 'D1', empId: 'F2', type: 'PAN', title: 'ABCDE1234F', file: { name: 'pan.pdf', dataUrl: pdfUrl }, by: 'HR1', at: '2026-11-30' },
      { id: 'D2', empId: 'S1', type: 'PAN', title: 'student', file: null }] },
    reviews: { put: [{ id: 'R1', empId: 'F2', period: '2025-26', rating: 9, comments: 'Good', by: 'HR1', at: '2026-11-30' }] },
  }, null);
  assert.deepEqual(find('documents', 'D1').file, { name: 'pan.pdf', size: 12, type: 'application/pdf', url: '/api/file?kind=doc&id=D1' });
  assert.equal(find('documents', 'D2'), undefined); assert.equal(find('reviews', 'R1').rating, 5);
  assert.equal((await call('/file?kind=doc&id=D1', { sid: hr })).j, '%PDF-1.4 pan');
  assert.equal((await call('/file?kind=doc&id=D1', { sid: fac })).status, 404);
  const f2s = await login('fac2', 'newpw');
  assert.equal((await call('/file?kind=doc&id=D1', { sid: f2s })).j, '%PDF-1.4 pan');
  r = await call('/db', { sid: fac }); assert.deepEqual([r.j.db.reviews, r.j.db.documents], [[], []]);

  // staff request a regularization for themselves only; only HR (or leaders) decide it
  const png = 'data:image/png;base64,' + Buffer.from('\x89PNG proof', 'latin1').toString('base64');
  await put(f2s, { regularizations: { put: [
    { id: 'G1', empId: 'F2', date: '2026-11-01', reason: 'Punch missed', proof: { name: 'p.png', dataUrl: png }, status: 'Pending', at: '2026-11-30' },
    { id: 'G2', empId: 'F1', date: '2026-11-01', reason: 'Not mine', proof: { name: 'p.png', dataUrl: png }, status: 'Pending', at: '2026-11-30' },
    { id: 'G3', empId: 'F2', date: '2026-11-02', reason: 'No proof', proof: null, status: 'Pending' },
  ] } }, null);
  assert.equal(find('regularizations', 'G1').proof.url, '/api/file?kind=reg&id=G1');
  assert.equal(find('regularizations', 'G2'), undefined); assert.equal(find('regularizations', 'G3'), undefined);
  await put(f2s, { regularizations: { put: [{ ...find('regularizations', 'G1'), status: 'Approved' }] }, attendance: { put: [{ empId: 'F2', date: '2026-11-01', status: 'P' }] } }, null);
  const att = (e, d) => row.data.attendance.find((a) => a.empId === e && a.date === d);
  assert.equal(find('regularizations', 'G1').status, 'Pending'); assert.equal(att('F2', '2026-11-01').status, 'A');
  r = await call('/db', { sid: fac }); assert.equal(r.j.db.regularizations.length, 0);
  r = await call('/db', { sid: f2s }); assert.deepEqual(r.j.db.regularizations.map((x) => x.id), ['G1']);
  await put(hr, { regularizations: { put: [{ ...find('regularizations', 'G1'), status: 'Approved', remark: 'ok' }] },
    attendance: { put: [{ empId: 'F2', date: '2026-11-01', status: 'P', regularized: 'G1' }, { empId: 'S1', date: '2026-11-01', status: 'P' }] } }, null);
  assert.deepEqual([find('regularizations', 'G1').status, find('regularizations', 'G1').actedBy], ['Approved', 'HR1']);
  assert.equal(att('F2', '2026-11-01').status, 'P'); assert.equal(att('S1', '2026-11-01'), undefined);
  assert.equal((await call('/file?kind=reg&id=G1', { sid: hr })).status, 200);

  // HR may delete reviews/documents, never users; resigned staff are signed out and can't sign in
  await put(hr, { reviews: { del: ['R1'] }, users: { del: ['F2'] } }, null);
  assert.equal(find('reviews', 'R1'), undefined); assert.ok(find('users', 'F2', 'empId'));
  await put(hr, { users: { put: [{ ...find('users', 'F2', 'empId'), status: 'resigned' }] } }, null);
  assert.equal((await call('/db', { sid: f2s })).status, 401);
  assert.equal((await call('/login', { method: 'POST', body: { username: 'fac2', password: 'newpw' } })).status, 403);

  // own password change needs the current one
  assert.equal((await call('/password', { method: 'POST', sid: fac, body: { current: 'bad', next: 'newfacpw' } })).status, 400);
  assert.equal((await call('/password', { method: 'POST', sid: fac, body: { current: 'facpw', next: 'newfacpw' } })).j.ok, true);
  assert.ok(await login('fac', 'newfacpw'));

  // an imported student an admin deletes stays deleted
  r = await call('/db', { sid: adm }); await put(adm, { users: { del: ['2410767001'] } }, r.j.ver);
  await call('/db', { sid: adm }); assert.equal(find('users', '2410767001', 'empId'), undefined);

  console.log('api.check: all passed');
} finally { app.kill(); fake.close(); }
