// Faculty timetable: db/014 on a throwaway Postgres with the yearly timetables, and the day rules in lib/timetable.js.
//   node test/teaching.check.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { teachingDay, dayRows, parseISO } from '../lib/timetable.js';

const port = Number(process.env.CHECK_PG_PORT || 54345), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-teach-'));
const server = new EmbeddedPostgres({ databaseDir: path.join(tmp, 'pg'), user: 'postgres', password: 'postgres', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
await server.initialise(); await server.start();
const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${port}/postgres` }); await c.connect();
const sql = (f) => fs.readFileSync(new URL(`../db/${f}`, import.meta.url), 'utf8'), m14 = sql('014_faculty_timetable.sql');
const count = async (q) => Number((await c.query(`select count(*) n from ${q}`)).rows[0].n);
const teaching = async (emp) => (await c.query('select erp_teaching($1::jsonb) r', [JSON.stringify({ emp })])).rows[0].r;
try {
  await c.query('set session_replication_role = replica'); // no parent rows needed
  for (const f of ['001_schema.sql', '003_timetable.sql', '004_timetable_mbbs2.sql', '005_timetable_final1.sql', '006_api.sql', '007_timetable_final2.sql', '008_timetable_mbbs2_update.sql', '010_timetable_one_call.sql']) await c.query(sql(f));
  // one dummy account per name pattern in the migration, except the last Forensic one (a teacher without an account)
  const people = [...m14.matchAll(/^ {2}\('([A-Z]+)', '([^']+)', '(%[^']+%)'\)/gm)].map(([, dept, printed, pat]) => ({ dept, printed, emp: `${dept}-${pat.replaceAll('%', '')}`, name: `X ${pat.replaceAll('%', ' ')} Y` }));
  assert.equal(people.length, 37);
  const missing = people.find((p) => /Uday/.test(p.printed)), who = (n) => people.find((p) => p.printed.includes(n)).emp;
  const user = (emp, name, dept) => c.query("insert into users (emp_id, username, name, role, dept_id) values ($1, $1, $2, 'faculty', $3)", [emp, name, dept]);
  for (const p of people) if (p !== missing) await user(p.emp, p.name, p.dept);
  await user('GM1', 'Physician', 'GM'); await user('CLERK', 'Clerk', null); await user('TWIN', 'Another Harika', 'BIOC'); // same first name, other department

  await c.query('set session_replication_role = origin'); // the migration itself runs with foreign keys on, as on the real database
  const res = await c.query(m14), list = res.filter((r) => r.rows?.length).at(-1).rows;
  assert.equal(list.length, 37); assert.deepEqual(list.filter((r) => r.linked_to === 'NO ACCOUNT FOUND').map((r) => r.name_in_pdf), [missing.printed]);
  assert.equal(await count('teaching_classes'), 274);
  const links = await count('teaching_class_staff');
  await c.query(m14); assert.deepEqual([await count('teaching_classes'), await count('teaching_class_staff')], [274, links]); // safe to re-run

  // a teacher: own classes, with the batch, and nobody else's marked as theirs
  let t = await teaching(who('Thanuja')); const day = (s, x = t) => teachingDay(parseISO(s), x), brief = (r) => [r.start.slice(0, 5), r.end.slice(0, 5), r.section, r.topic];
  assert.deepEqual(day('2026-12-09').filter((r) => r.mine).map(brief), [['11:00', '13:00', null, 'Dissection: Elbow and radio-ulnar joints'], ['14:00', '16:00', 'C', 'Histology: Bone slides']]);
  assert.deepEqual(day('2026-12-09').map((r) => [r.start.slice(0, 5), r.dated]), [['09:00', true], ['11:00', true], ['14:00', true]]); // nothing twice
  // after the schedule ends the department still has its weekly timetable, without teachers
  assert.deepEqual(day('2027-01-11').map((r) => [r.start.slice(0, 5), r.section, r.dated, r.mine]), [['09:00', null, false, false], ['11:00', null, false, false], ['14:00', 'A', false, false]]);
  // pages missing from the scan (Biochemistry, 16 December) are filled the same way
  t = await teaching(who('Beena')); assert.deepEqual(day('2026-12-16').map((r) => [r.start.slice(0, 5), r.section, r.dated]), [['10:00', null, false], ['14:00', 'B', false]]);
  assert.equal((await teaching('TWIN')).classes.filter((x) => x.mine).length, 0);
  // two batches at once, and a clinical posting group that the dated schedule covers
  t = await teaching(who('Samia')); assert.deepEqual(day('2026-12-22').map((r) => [r.start.slice(0, 5), r.batch_id.slice(0, 6), r.section, r.dated, r.mine]), [['10:15', 'MBBS-2', 'D2', true, false], ['10:15', 'MBBS-3', 'C', true, true], ['14:00', 'MBBS-3', null, true, false]]);
  // a clinical department has no dated schedule: weekly lectures plus the groups posted there that day
  t = await teaching('GM1'); assert.equal(t.classes.length, 0);
  assert.deepEqual(day('2026-12-28').map((r) => [r.start.slice(0, 5), r.batch_id.slice(0, 6), r.section, r.kind]), [['09:00', 'MBBS-4', 'E', 'C'], ['10:15', 'MBBS-2', 'A1', 'C'], ['10:15', 'MBBS-2', 'A2', 'C'], ['12:00', 'MBBS-4', null, 'L'], ['15:00', 'MBBS-3', null, 'L'], ['16:00', 'MBBS-4', null, 'S']]);
  t = await teaching('CLERK'); assert.deepEqual([t.classes, t.batches], [[], []]);
  // students: teacher names on their own weekly timetable, for their own practical batch
  const student = async (roll) => {
    await c.query("insert into users (emp_id, username, name, role, program_id, batch_id, roll_no) values ($1, $1, 'S', 'student', 'MBBS', 'MBBS-1-2026-27', $1)", [roll]);
    process.env.DATABASE_URL = `postgres://postgres:postgres@localhost:${port}/postgres`;
    const S = await import('../lib/store.js');
    return { ...(await S.getUserAndTimetable(roll)).tt, taught: await S.getTaught(roll), close: S.closePool };
  };
  await c.query('set session_replication_role = replica');
  const names = (tt, d) => dayRows(parseISO(d), tt).filter((r) => r.slot && !r.covered).map((r) => [r.start.slice(0, 5), r.slot.faculty || '']);
  const sc = await student('2601052120'), sa = await student('2601052001');
  assert.deepEqual(names(sc, '2026-12-09'), [['09:00', 'Dr. Vijay Kumar'], ['10:00', 'Dr. Beena T B'], ['11:00', 'Dr. Thanuja, Ms. Atiya, Mr. Mudasir, Dr. Vijay Kumar'], ['14:00', 'Dr. Thanuja']]);
  assert.deepEqual(names(sa, '2026-12-09').at(-1), ['14:00', 'Dr. Komal']); // batch A has Physiology that afternoon
  assert.ok(names(sa, '2027-02-10').every(([, n]) => !n)); // no dated schedule, no names
  await sa.close();
  console.log(`teaching.check: all passed (274 classes, ${links} teacher links)`);
} catch (e) { console.error('FAILED:', e.message); process.exitCode = 1; } finally {
  await c.end(); await Promise.race([server.stop().catch(() => {}), new Promise((r) => setTimeout(r, 15000))]);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}
process.exit(process.exitCode ?? 0);
