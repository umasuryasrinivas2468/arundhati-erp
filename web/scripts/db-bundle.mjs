// Builds plain-SQL files that recreate this app's database (structure + data) in an EMPTY Postgres/Supabase database,
// then PROVES them by restoring into a throwaway Postgres and comparing every table.
//   node scripts/db-bundle.mjs db <DATABASE_URL> <outDir>          from a running database (e.g. the Supabase test project); read-only
//   node scripts/db-bundle.mjs backup <erp_state.json> <outDir>    from an old-format backup (loads a throwaway Postgres first)
// Output (run in this order, in the Supabase SQL editor or `psql -f`; each file is safe to re-run):
//   1-structure.sql        tables, indexes, row-level security (db/001_schema.sql)
//   2-data-NN.sql          users, attendance, announcements ... (split into editor-sized parts)
//   3-timetable.sql        the timetable migrations (db/003...) + the schema_migrations bookkeeping
//   4-late-data.sql        only if there are rows that need the timetable first (one-off timetable changes)
//   snapshot.json          every table, every row (faithful backup, includes the timetable tables)
// The files contain password hashes (and, from an old backup, nothing in plain text): keep them out of git.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { migrate } from './localdb.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dbDir = path.join(root, 'db');
const migrations = fs.readdirSync(dbDir).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
const read = (f) => fs.readFileSync(path.join(dbDir, f), 'utf8');
// Tables whose rows come from the migration files themselves (bell times, subjects, batches A/B/C, weekly slots, postings, leave types).
const SEEDED = new Set(['programs', 'leave_types', 'subjects', 'periods', 'sections', 'timetable_slots', 'clinical_postings', 'schema_migrations']);
const EARLY = ['settings', 'departments', 'batches', 'users', 'user_credentials', 'rooms', 'academic_calendar', 'attendance_imports', 'attendance', 'attendance_unmatched',
  'announcements', 'announcement_audience', 'notifications', 'leaves', 'leave_events', 'fee_structures', 'fee_payments', 'regularizations', 'reviews', 'hr_documents', 'roster_imports', 'audit_log'];
const LATE = ['timetable_overrides']; // points at periods, which the timetable migrations create

const connect = async (url) => {
  const c = new pg.Client({ connectionString: url, ...(/supabase\.(co|com)/.test(url) ? { ssl: { rejectUnauthorized: false } } : {}) });
  await c.connect(); await c.query("set time zone 'UTC'"); return c;
};
const tablesOf = async (c) => (await c.query("select tablename t from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.t);

// One INSERT per ~150 KB of rows; jsonb_populate_recordset does the typing, so no per-column formatting can go wrong.
async function statements(c, tables) {
  const out = [];
  for (const t of tables) {
    const rows = (await c.query(`select to_jsonb(r) j from "${t}" r`)).rows.map((r) => r.j);
    for (let i = 0; i < rows.length;) {
      let n = 0, size = 0;
      while (i + n < rows.length && size < 150000) size += JSON.stringify(rows[i + n++]).length;
      const lit = c.escapeLiteral(JSON.stringify(rows.slice(i, i + n)));
      const src = `select * from jsonb_populate_recordset(null::"${t}", ${lit}::jsonb)`;
      out.push(t === 'settings' ? `insert into "settings" ${src} on conflict (key) do update set value = excluded.value;` : `insert into "${t}" ${src} on conflict do nothing;`);
      i += n;
    }
  }
  return out;
}
const split = (stmts, maxKb) => {
  const parts = [[]]; let size = 0;
  for (const s of stmts) { if (size + s.length > maxKb * 1024 && parts.at(-1).length) { parts.push([]); size = 0; } parts.at(-1).push(s); size += s.length; }
  return parts;
};

async function bundle(src, out) {
  const all = await tablesOf(src);
  const unknown = all.filter((t) => ![...EARLY, ...LATE, ...SEEDED].includes(t));
  if (unknown.length) throw new Error(`new table(s) not covered by db-bundle.mjs: ${unknown.join(', ')}`);
  fs.mkdirSync(out, { recursive: true });
  const write = (name, text) => { fs.writeFileSync(path.join(out, name), text); return name; };
  const files = [write('1-structure.sql', `-- Structure: ${migrations[0]}\n${read(migrations[0])}`)];

  const stmts = await statements(src, EARLY);
  const seqs = (await src.query("select table_name t, column_name c from information_schema.columns where table_schema = 'public' and column_default like 'nextval%'")).rows
    .filter((x) => !SEEDED.has(x.t)).map((x) => `select setval(pg_get_serial_sequence('"${x.t}"', '${x.c}'), greatest(coalesce((select max("${x.c}") from "${x.t}"), 0), 1));`);
  const parts = split([...stmts, ...seqs], 400);
  parts.forEach((p, i) => files.push(write(`2-data-${String(i + 1).padStart(2, '0')}.sql`, `-- Data part ${i + 1} of ${parts.length} (safe to re-run)\n${p.join('\n')}\n`)));

  files.push(write('3-timetable.sql', `-- Timetable migrations (timetables for I, II and Final MBBS Part I) + migration bookkeeping\n${migrations.slice(1).map((f) => `-- ===== ${f} =====\n${read(f)}`).join('\n')}
create table if not exists schema_migrations (file text primary key, applied_at timestamptz not null default now());
insert into schema_migrations (file) values ${migrations.map((f) => `('${f}')`).join(', ')} on conflict do nothing;
`));
  const late = await statements(src, LATE);
  if (late.length) files.push(write('4-late-data.sql', `${late.join('\n')}\n`));

  const snap = {};
  for (const t of all) snap[t] = (await src.query(`select to_jsonb(r) j from "${t}" r`)).rows.map((r) => r.j);
  write('snapshot.json', JSON.stringify(snap));
  write('README.txt', `Run in order: ${files.join(', ')}\nEach file can be pasted into the Supabase SQL editor (or: psql "<connection string>" -f <file>).\nThey need an EMPTY database. snapshot.json is a plain JSON copy of every table.\nGenerated ${new Date().toISOString()} by scripts/db-bundle.mjs. Contains password hashes: do not commit.\n`);
  return { files, tables: all, counts: Object.fromEntries(all.map((t) => [t, snap[t].length])) };
}

const sig = async (c, t) => (await c.query(`select count(*)::int n, md5(coalesce(string_agg(to_jsonb(r)::text, '|' order by to_jsonb(r)::text collate "C"), '')) h from "${t}" r`)).rows[0];
const shape = async (c) => (await c.query("select md5(string_agg(table_name || '.' || column_name || ':' || data_type, ',' order by table_name, ordinal_position)) h from information_schema.columns where table_schema = 'public'")).rows[0].h;

async function verify(src, out, files, tables, adminUrl) {
  const admin = await connect(adminUrl);
  await admin.query('drop database if exists restore_check'); await admin.query('create database restore_check'); await admin.end();
  const dst = await connect(adminUrl.replace(/\/postgres$/, '/restore_check'));
  for (const f of files) await dst.query(fs.readFileSync(path.join(out, f), 'utf8'));
  let ok = (await shape(src)) === (await shape(dst));
  console.log(`${ok ? 'OK  ' : 'FAIL'} table/column structure identical`);
  for (const t of tables.filter((t) => t !== 'schema_migrations')) {
    const a = await sig(src, t), b = await sig(dst, t);
    const same = a.n === b.n && (SEEDED.has(t) || a.h === b.h); // seeded tables come from the migration files: compare counts only
    if (!same) ok = false;
    if (!same || a.n) console.log(`${same ? 'OK  ' : 'FAIL'} ${t.padEnd(24)} source ${String(a.n).padStart(5)}  restored ${String(b.n).padStart(5)}${SEEDED.has(t) ? '  (from migrations)' : ''}`);
  }
  await dst.end();
  return ok;
}

const [mode, input, outDir] = process.argv.slice(2);
if (!['db', 'backup'].includes(mode) || !input || !outDir) throw new Error('usage: node scripts/db-bundle.mjs db <DATABASE_URL> <outDir> | backup <erp_state.json> <outDir>');
// random port: a Postgres worker left over from an earlier run (Windows) can keep its port busy
const PORT = 54350 + Math.floor(Math.random() * 400), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-bundle-'));
const adminUrl = `postgres://postgres:postgres@localhost:${PORT}/postgres`;
const server = new EmbeddedPostgres({ databaseDir: path.join(tmp, 'pg'), user: 'postgres', password: 'postgres', port: PORT, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
let ok = false;
try {
  await server.initialise(); await server.start();
  let src;
  if (mode === 'db') src = await connect(input);
  else {
    const a = await connect(adminUrl); await a.query('create database src'); await a.end();
    const url = adminUrl.replace(/\/postgres$/, '/src');
    src = await connect(url);
    await src.query(read(migrations[0]));                                  // structure first: the loader needs the tables
    const r = spawnSync(process.execPath, [path.join(root, 'scripts/migrate-to-tables.mjs'), input], { env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8' });
    console.log(r.stdout.split('\n').filter((l) => /OK |FAIL|loaded|match/.test(l)).join('\n'));
    if (r.status) throw new Error(`loading the backup failed:\n${r.stderr || r.stdout}`);
    await migrate(src);                                                    // then the timetable migrations (they need the batches)
  }
  const { files, tables, counts } = await bundle(src, outDir);
  console.log(`\nWrote ${files.length} SQL files + snapshot.json to ${outDir}`);
  console.log('Rows:', Object.entries(counts).filter(([, n]) => n).map(([t, n]) => `${t} ${n}`).join(', '));
  console.log('\nRestore check (run the files, in order, on an empty throwaway database, then compare every table):');
  ok = await verify(src, outDir, files, tables, adminUrl);
  await src.end();
  console.log(ok ? '\nVERIFIED: the SQL recreates the same structure and data.' : '\nMISMATCH: do not use these files.');
} catch (e) { console.error('FAILED:', e.message); }
finally {
  await Promise.race([server.stop().catch(() => {}), new Promise((r) => setTimeout(r, 15000))]); // pg_ctl stop can hang or fail on Windows
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(ok ? 0 : 1);
}
