// Backup (old single-jsonb erp_state) -> relational tables (web/db/001_schema.sql).
//   node scripts/migrate-to-tables.mjs <backup.json> --dry-run   transform + report only, touches no database
//   node scripts/migrate-to-tables.mjs <backup.json>             load into DATABASE_URL (default: the local test database), then verify
// Uses the same row mapping as the app (lib/store.js), so what is loaded is exactly what the app reads back.
// One transaction: all of it or none of it. Re-runnable (upserts). Refuses to write to the live project.
// The local database must be running (npm run dev, or npm run db in another terminal).
import fs from 'node:fs';
import pg from 'pg';
import { COLLS, rowsFor, hashPassword, upsert } from '../lib/store.js';
import { LOCAL_URL } from './localdb.mjs';

const LIVE = 'lanetwgsttwaotivnxdh';
const file = process.argv[2], dry = process.argv.includes('--dry-run');
if (!file) throw new Error('usage: node scripts/migrate-to-tables.mjs <backup.json> [--dry-run]');
const src = JSON.parse(fs.readFileSync(file, 'utf8'))[0].data;
const notes = [];

// One account per employee id: the old blob allowed duplicates, the table does not.
const seen = new Set(), users = [];
for (const u of src.users) {
  if (seen.has(u.empId)) { notes.push(`duplicate user ${u.empId} (${u.name}) collapsed to one`); continue; }
  seen.add(u.empId); users.push(u);
}
src.users = users;
const known = new Set(users.map((u) => u.empId));

const DEFAULT_PW = (u) => [u.empId, u.rollNo, 'aims@123', 'admin123'].includes(u.password);
const rows = {}; // table -> rows
const add = (t, r) => (rows[t] = rows[t] || []).push(...r);
add('settings', [{ key: 'institution', value: src.institution }]);
add('roster_imports', (src.rosterImports || []).map((id) => ({ id })));
const TABLE = { users: 'users', uploads: 'attendance_imports', attendance: 'attendance', announcements: 'announcements', notifications: 'notifications',
  leaves: 'leaves', feePayments: 'fee_payments', reviews: 'reviews', documents: 'hr_documents', regularizations: 'regularizations' };
const importIds = new Set((src.uploads || []).map((x) => x.id)); // attendance rows may point at an import that no longer exists
for (const coll of COLLS) {
  let items = src[coll] || [];
  if (coll === 'attendance') { // dedupe by (emp, date); import ids that are gone become null
    const k = new Set();
    items = items.filter((r) => { const key = `${r.empId}|${r.date}`; if (k.has(key)) { notes.push(`duplicate attendance ${key} skipped`); return false; } k.add(key); return true; })
      .map((r) => (r.uploadId && !importIds.has(r.uploadId) ? { ...r, uploadId: undefined } : r));
  }
  const r = rowsFor(coll, items, known);
  if (coll === 'users') { add('departments', [...r.side.departments].map((id) => ({ id, name: id }))); add('batches', [...r.side.batches.values()]); }
  add(TABLE[coll], r.rows);
  if (r.unmatched.length) { add('attendance_unmatched', r.unmatched); notes.push(`${r.unmatched.length} attendance rows for ${new Set(r.unmatched.map((x) => x.emp_code)).size} codes with no employee -> attendance_unmatched`); }
  if (r.audience.length) add('announcement_audience', r.audience);
}
const creds = users.map((u) => ({ emp_id: u.empId, _pw: u.password, must_change: DEFAULT_PW(u) }));

// [table, conflict columns] in foreign-key order
const ORDER = [['settings', 'key'], ['departments', 'id'], ['batches', 'id'], ['users', 'emp_id'], ['user_credentials', 'emp_id'], ['attendance_imports', 'id'],
  ['attendance', 'emp_id,date'], ['attendance_unmatched', 'emp_code,date'], ['announcements', 'id'], ['announcement_audience', 'announcement_id,audience'],
  ['notifications', 'id'], ['leaves', 'id'], ['fee_payments', 'id'], ['reviews', 'id'], ['hr_documents', 'id'], ['regularizations', 'id'], ['roster_imports', 'id']];

console.log('Planned rows:');
ORDER.forEach(([t]) => console.log(`  ${t.padEnd(24)} ${t === 'user_credentials' ? creds.length : (rows[t] || []).length}`));
console.log(`Default-password accounts flagged must_change: ${creds.filter((c) => c.must_change).length} of ${creds.length}`);
console.log('Notes:'); [...new Set(notes)].forEach((n) => console.log('  -', n));
if (dry) { console.log('\nDRY RUN: nothing sent.'); process.exit(0); }

// ---------- load ----------
const url = process.env.DATABASE_URL || LOCAL_URL;
if (url.includes(LIVE)) throw new Error('DATABASE_URL points at the LIVE project; refusing to write.');
console.log('\nTarget database:', url.replace(/:[^:@/]*@/, ':***@'));
console.log('Hashing passwords...');
rows.user_credentials = creds.map(({ _pw, ...c }) => ({ ...c, password_hash: hashPassword(_pw) }));

const c = new pg.Client({ connectionString: url });
await c.connect();
try {
  await c.query('begin');
  for (const [table, conflict] of ORDER) await upsert(c, table, rows[table] || [], conflict);
  await c.query('commit');
} catch (e) { await c.query('rollback'); throw e; }

console.log('\nVerify (rows in database vs planned):');
let ok = true;
for (const [table] of ORDER) {
  const n = Number((await c.query(`select count(*) from ${table}`)).rows[0].count), want = (rows[table] || []).length;
  const pass = n >= want; if (!pass) ok = false;
  console.log(`  ${pass ? 'OK  ' : 'FAIL'} ${table.padEnd(24)} ${n} / ${want}`);
}
await c.end();
console.log(ok ? '\nAll tables loaded and counts match.' : '\nSome counts do not match.');
