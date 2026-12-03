// npm run dev: starts the local test database (unless DATABASE_URL is set, in the environment or in .env.local,
// or one is already running) and then the app.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { startLocalDb, migrate, LOCAL_URL } from './localdb.mjs';

const own = process.env.DATABASE_URL || /^\s*DATABASE_URL=\S/m.test(fs.existsSync('.env.local') ? fs.readFileSync('.env.local', 'utf8') : '');
let db;
if (!own) {
  const c = new pg.Client({ connectionString: LOCAL_URL });
  const up = await c.connect().then(() => true, () => false);
  if (up) { console.log('Local test database already running.'); await migrate(c); await c.end(); }
  else { console.log('Starting the local test database...'); db = await startLocalDb(); }
  process.env.DATABASE_URL = LOCAL_URL;
  console.log(`Local Postgres: ${LOCAL_URL}`);
}
const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev'], { stdio: 'inherit', env: process.env });
const stop = async () => { app.kill(); await db?.stop(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
app.on('exit', async (code) => { await db?.stop(); process.exit(code ?? 0); });
