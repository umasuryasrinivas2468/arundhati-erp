// Biometric punch rules (lib/punches.js, db/013_biometric_punches.sql) against a throwaway Postgres.   node test/punches.check.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { cleanPunches, cleanDevices } from '../lib/punches.js';

const now = new Date('2026-12-23T04:00:00Z'); // 09:30 in India
const good = { code: ' ab1 ', at: '2026-12-23T09:01:05', device: 'Gate' };
assert.deepEqual(cleanPunches([good], now), { rows: [{ code: 'AB1', at: '2026-12-23T09:01:05', device: 'Gate', direction: '' }], rejected: 0 });
assert.equal(cleanPunches([null, {}, { ...good, code: '' }, { ...good, at: '2026-02-30T09:00:00' }, { ...good, at: '2026-12-23 09:00:00' }, { ...good, at: '2026-12-23T12:00:00' }, { ...good, at: '1999-12-23T09:00:00' }], now).rejected, 7);
assert.equal(cleanDevices(undefined), null); assert.equal(cleanDevices('x'), null); // no list sent: the known devices stay
assert.deepEqual(cleanDevices([{ serial: ' cq1 ', name: 'Gate', location: 'Block A', idleSec: 30.4 }, { serial: 'CQ1' }, { serial: '' }, null, { serial: 'CQ2', idleSec: -5 }, { serial: 'CQ3', idleSec: 'x' }]),
  [{ serial: 'CQ1', name: 'Gate', location: 'Block A', idleSec: 30 }, { serial: 'CQ2', name: '', location: '', idleSec: 0 }, { serial: 'CQ3', name: '', location: '', idleSec: null }]);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-punchcheck-')), port = Number(process.env.CHECK_PG_PORT || 54343);
const server = new EmbeddedPostgres({ databaseDir: path.join(tmp, 'pg'), user: 'postgres', password: 'postgres', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
await server.initialise(); await server.start();
const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${port}/postgres` }); await c.connect();
const sql = (f) => c.query(fs.readFileSync(new URL(`../db/${f}`, import.meta.url), 'utf8'));
try {
  await sql('001_schema.sql'); await sql('006_api.sql'); await sql('013_biometric_punches.sql'); await sql('013_biometric_punches.sql'); // safe to re-run
  await c.query(`insert into users (emp_id, username, name, role, timings, status) values ('A1','a1','A1','faculty','9.00Am to 4.00PM','active'),('A2','a2','A2','faculty',null,'active'),('A3','a3','A3','faculty','','active'),
    ('N1','n1','N1','faculty','8.00PM to 8.00AM','active'),('S1','s1','S1','student',null,'active'),('X1','x1','X1','faculty',null,'resigned')`);
  const add = async (today, rows = []) => (await c.query('select erp_punches_add($1) r', [JSON.stringify({ today, rows: rows.map(([code, at]) => ({ code, at: `${at}:00`, device: 'Gate' })) })])).rows[0].r;
  const day = async (emp, d) => { const r = (await c.query('select status, in_time::text i, out_time::text o from attendance where emp_id = $1 and date = $2', [emp, d])).rows[0]; return r ? [r.status, r.i?.slice(0, 5) ?? 'null', r.o?.slice(0, 5) ?? 'null'].join(' ') : null; };
  const ver = async () => (await c.query(`select (value->>'n')::int n from settings where key = 'version'`)).rows[0].n;

  // Wed 23 Dec: the first sync starts the clock; an old backlog is listed but fills nothing.
  let v = await ver(); assert.equal((await add('2026-12-23')).added, 0); assert.equal(await ver(), v); // heartbeat: no version bump
  await add('2026-12-23', [['a1', '2026-12-21T09:00'], ['a1', '2026-12-21T17:00']]); assert.equal(await day('A1', '2026-12-21'), null);
  let r = await add('2026-12-23', [['a1', '2026-12-23T09:00'], ['A2', '2026-12-23T09:10'], ['N1', '2026-12-23T20:00'], ['S1', '2026-12-23T09:00'], ['X1', '2026-12-23T09:00'], ['ZZ', '2026-12-23T09:00']]);
  assert.deepEqual([r.added, r.changed, r.unknown], [6, 2, ['ZZ']]); assert.ok(await ver() > v);
  assert.equal(await day('A1', '2026-12-23'), 'P 09:00 null');       // still at work: present, no out time
  await add('2026-12-23', [['A1', '2026-12-23T09:01']]); assert.equal(await day('A1', '2026-12-23'), 'P 09:00 null'); // double tap
  await add('2026-12-23', [['A1', '2026-12-23T16:05']]); assert.equal(await day('A1', '2026-12-23'), 'P 09:00 16:05');
  for (const e of ['N1', 'S1', 'X1']) assert.equal(await day(e, '2026-12-23'), null, e);

  // Next day settles the 23rd: a single punch becomes a half day; nobody is marked absent by default. A late punch repairs it.
  await add('2026-12-24'); assert.equal(await day('A1', '2026-12-23'), 'P 09:00 16:05'); assert.equal(await day('A2', '2026-12-23'), 'HD 09:10 null'); assert.equal(await day('A3', '2026-12-23'), null);
  v = await ver(); await add('2026-12-24'); assert.equal(await ver(), v);
  await add('2026-12-24', [['A2', '2026-12-23T15:00']]); assert.equal(await day('A2', '2026-12-23'), 'P 09:10 15:00');

  // Excel, regularized and hand-entered days are never touched; leave wins; holidays and Sundays get no record.
  await c.query(`insert into attendance_imports (id) values ('UP1'); insert into attendance (emp_id, date, status, import_id, extra) values ('A1','2026-12-24','A','UP1','{}'),('A2','2026-12-24','P',null,'{"source":"punch","regularized":"G1"}'),('A3','2026-12-24','OD',null,'{}');
    insert into leaves (id, emp_id, type, from_date, to_date, half_day, status) values ('L1','A1','CL','2026-12-26','2026-12-26',false,'Approved'),('L2','A2','OD','2026-12-26','2026-12-26',false,'Approved'),('L3','A3','CL','2026-12-26','2026-12-26',true,'Approved'),('L4','A1','CL','2026-12-28','2026-12-28',false,'Rejected');
    insert into academic_calendar (from_date, to_date, kind, name) values ('2026-12-25','2026-12-25','holiday','Christmas')`);
  for (const d of ['24', '25', '26', '27']) await add(`2026-12-${d}`, ['A1', 'A2', 'A3'].flatMap((e) => [[e, `2026-12-${d}T09:00`], [e, `2026-12-${d}T17:00`]]));
  assert.deepEqual([await day('A1', '2026-12-24'), await day('A2', '2026-12-24'), await day('A3', '2026-12-24')], ['A null null', 'P null null', 'OD null null']);
  assert.equal(await day('A1', '2026-12-25'), null); assert.equal(await day('A1', '2026-12-27'), null); // holiday, Sunday
  assert.deepEqual([(await day('A1', '2026-12-26')).slice(0, 2), (await day('A2', '2026-12-26')).slice(0, 2), (await day('A3', '2026-12-26')).slice(0, 2)], ['L ', 'OD', 'HD']);

  // Absences, once switched on: only staff who punch, only on a day somebody punched, and the setting survives syncs.
  await c.query(`update settings set value = value || '{"absent": true}' where key = 'punch_sync'`);
  await c.query(`insert into users (emp_id, username, name, role) values ('A4','a4','A4','faculty')`); // never punched
  await add('2026-12-28', [['A1', '2026-12-28T09:00'], ['A1', '2026-12-28T13:00']]); await add('2026-12-30');
  assert.deepEqual([await day('A1', '2026-12-28'), await day('A2', '2026-12-28'), await day('A4', '2026-12-28'), await day('A2', '2026-12-29')], ['P 09:00 13:00', 'A null null', null, null]);
  await add('2026-12-30', [['A2', '2026-12-28T09:00'], ['A2', '2026-12-28T14:00']]); assert.equal(await day('A2', '2026-12-28'), 'P 09:00 14:00'); // the machine was offline

  // Devices: the list is replaced as a whole, a sync without one leaves it alone, and online means contact in the last 10 minutes.
  const send = (p) => c.query('select erp_punches_add($1)', [JSON.stringify({ today: '2026-12-30', rows: [], ...p })]);
  const list = async (q = '') => (await c.query('select erp_punches_list($1) r', [JSON.stringify({ from: '2026-12-30', to: '2026-12-30', q, limit: 50, offset: 0 })])).rows[0].r;
  assert.deepEqual([(await list()).devices, (await list()).sync.devicesAt], [[], undefined]);
  await send({ rows: [{ code: 'A1', at: '2026-12-30T09:00:00', device: 'cq1' }, { code: 'A2', at: '2026-12-30T09:05:00', device: 'CQ9' }],
    devices: [{ serial: 'CQ1', name: 'Main gate', location: 'Block A', idleSec: 599 }, { serial: 'CQ2', name: '', idleSec: 601 }, { serial: 'CQ3', name: 'Lab', idleSec: null }] });
  let l = await list(); const dev = (s) => l.devices.find((d) => d.serial === s);
  assert.deepEqual(l.devices.map((d) => [d.serial, d.online, d.punches]), [['CQ2', false, 0], ['CQ3', false, 0], ['CQ1', true, 1]]); // trouble first
  assert.equal(dev('CQ1').last_punch, '2026-12-30T09:00:00'); assert.equal(dev('CQ3').last_ping, null); assert.ok(l.sync.devicesAt);
  assert.deepEqual(l.rows.map((x) => [x.device, x.device_name]), [['CQ9', 'CQ9'], ['cq1', 'Main gate']]);
  assert.equal((await list('main gate')).total, 1); assert.equal((await list('cq1')).total, 1);
  await send({}); assert.equal((await list()).devices.length, 3);
  await send({ devices: [{ serial: 'CQ1', name: 'Gate 1', idleSec: 5 }] }); l = await list(); assert.deepEqual(l.devices.map((d) => d.name), ['Gate 1']);
  await send({ devices: [] }); l = await list(); assert.deepEqual([l.devices, l.total], [[], 2]); // punches outlive the device

  const night = async (t) => (await c.query('select erp_overnight($1) o', [t])).rows[0].o;
  assert.deepEqual([await night('8.00PM to 8.00AM'), await night('9.00Am to 4.00PM'), await night('2:30 pm to 10 pm'), await night('General'), await night(null)], [true, false, false, false, false]);
  console.log('punches.check: all passed');
} catch (e) { console.error('FAILED:', e.stack.split('\n').slice(0, 6).join('\n')); process.exitCode = 1; }
finally {
  await c.end().catch(() => {}); await Promise.race([server.stop(), new Promise((ok) => setTimeout(ok, 15000))]);
  fs.rmSync(tmp, { recursive: true, force: true }); process.exit(process.exitCode ?? 0);
}
