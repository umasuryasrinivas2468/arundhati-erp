// Local test database: a real PostgreSQL server on localhost (no Docker, no install, no internet after npm install).
//   node scripts/localdb.mjs            start it and keep it running (Ctrl+C stops it)
// Data lives OUTSIDE the repo/OneDrive in %LOCALAPPDATA%\arundhati-erp-pg and survives restarts.
// Every start applies any db/NNN_*.sql not applied yet (tracked in schema_migrations). Connect with any Postgres tool:
//   postgres://postgres:postgres@localhost:54329/arundhati
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

export const PORT = Number(process.env.LOCAL_DB_PORT || 54329);
export const LOCAL_URL = `postgres://postgres:postgres@localhost:${PORT}/arundhati`;
const dir = process.env.LOCAL_DB_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), 'arundhati-erp-pg');
const dbDir = fileURLToPath(new URL('../db/', import.meta.url));

export async function startLocalDb() {
  const server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port: PORT, persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: (e) => console.error(String(e).trim()) });
  if (!fs.existsSync(path.join(dir, 'PG_VERSION'))) await server.initialise();
  await server.start();
  const admin = new pg.Client({ connectionString: LOCAL_URL.replace(/\/arundhati$/, '/postgres') });
  await admin.connect();
  if (!(await admin.query("select 1 from pg_database where datname = 'arundhati'")).rowCount) await admin.query('create database arundhati');
  await admin.end();
  const c = new pg.Client({ connectionString: LOCAL_URL });
  await c.connect();
  await migrate(c);
  await c.end();
  return server;
}

// Applies db/NNN_*.sql files not applied yet, in order, each in its own transaction (db/manual/ is never auto-run).
export async function migrate(c) {
  await c.query('create table if not exists schema_migrations (file text primary key, applied_at timestamptz not null default now())');
  // a database created before this table existed already has 001
  if ((await c.query("select to_regclass('public.users') as t")).rows[0].t) await c.query("insert into schema_migrations (file) values ('001_schema.sql') on conflict do nothing");
  const done = new Set((await c.query('select file from schema_migrations')).rows.map((r) => r.file));
  for (const f of fs.readdirSync(dbDir).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort()) {
    if (done.has(f)) continue;
    await c.query('begin');
    try {
      await c.query(fs.readFileSync(path.join(dbDir, f), 'utf8'));
      await c.query('insert into schema_migrations (file) values ($1)', [f]);
      await c.query('commit');
      console.log(`Applied ${f}`);
    } catch (e) { await c.query('rollback'); throw new Error(`${f}: ${e.message}`); }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const server = await startLocalDb();
  console.log(`Local Postgres running: ${LOCAL_URL}\nData folder: ${dir}`);
  const stop = async () => { await server.stop(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
