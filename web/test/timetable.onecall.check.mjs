// The one-round-trip timetable (db/010 erp_timetable) must answer exactly like the old two-call path, for every
// student of every MBBS year. Runs on a throwaway Postgres with all the timetable migrations.  node test/timetable.onecall.check.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const PGPORT = 54341, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-tt1-'));
const server = new EmbeddedPostgres({ databaseDir: path.join(tmp, 'pg'), user: 'postgres', password: 'postgres', port: PGPORT, persistent: false,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
await server.initialise(); await server.start();
process.env.DATABASE_URL = `postgres://postgres:postgres@localhost:${PGPORT}/postgres`;
const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
try {
  await c.query('set session_replication_role = replica'); // no parent rows (programs, departments, batches) needed
  for (const f of fs.readdirSync(new URL('../db/', import.meta.url)).filter((f) => /^0\d\d_.*\.sql$/.test(f)).sort())
    await c.query(fs.readFileSync(new URL(`../db/${f}`, import.meta.url), 'utf8'));
  const batches = { 'MBBS-1-2026-27': '2601052', 'MBBS-2-2025-26': '2501052', 'MBBS-3-2024-25': '2401052', 'MBBS-4-2023-24': '2301052' };
  const rolls = [];
  for (const [b, pre] of Object.entries(batches)) for (let i = 1; i <= 165; i++) rolls.push([`${pre}${String(i).padStart(3, '0')}`, b]);
  rolls.push(['2401052149', 'MBBS-4-2023-24']); // a 2024 roll inside the Final MBBS batch (full-roll ranges)
  for (const [r, b] of rolls) await c.query(`insert into users (emp_id, username, name, role, program_id, batch_id, roll_no) values ($1, $1, $1, 'student', 'MBBS', $2, $1) on conflict (emp_id) do update set batch_id = excluded.batch_id`, [r, b]);
  await c.query(`insert into users (emp_id, username, name, role) values ('F1', 'f1', 'Fac', 'faculty')`);

  const S = await import('../lib/store.js');
  let n = 0;
  for (const [r] of rolls) {
    const one = await S.getUserAndTimetable(r);
    assert.ok(one, 'erp_timetable is installed');
    assert.equal(one.me.empId, r); assert.equal(one.me.role, 'student');
    assert.deepEqual(one.tt, await S.getTimetable(r), r);
    if (one.tt.slots?.length) n++;
  }
  assert.ok(n > 600, `students with a timetable: ${n}`);
  const f = await S.getUserAndTimetable('F1'); assert.equal(f.me.role, 'faculty'); assert.deepEqual(f.tt, { batch: null });
  assert.equal((await S.getUserAndTimetable('nobody')).me, null);
  await S.closePool();
  console.log(`timetable.onecall.check: all passed (${rolls.length} students, ${n} with a timetable)`);
} finally {
  await c.end(); await server.stop(); fs.rmSync(tmp, { recursive: true, force: true });
}
