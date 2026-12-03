/* CampusHub AIMS — Postgres data layer (server only).
 *
 * Replaces the old "whole ERP in one jsonb row" store. Data lives in real tables (web/db/001_schema.sql),
 * but this module still hands the API route the same legacy-shaped object it always worked with
 * ({ users, attendance, leaves, ... }), so role filtering (view) and write rules (apply) in
 * app/api/[op]/route.js and the whole browser contract are unchanged.
 *
 *   loadView(me)              -> { db, ver }        only the rows that role's screen needs (filters run in SQL)
 *   loadForWrite(changes)     -> { db, ver }        only the rows a write touches, plus a light list of accounts
 *   save(next, ver, base)     -> new ver | null     writes what differs between base and next in ONE transaction; null = someone else wrote first
 *   version()                 -> current ver        one cheap row, for the 30 s change poll
 *   findLogin / checkPassword / setPassword          scrypt hashes in user_credentials (no plaintext anywhere)
 *
 * Fields the tables don't have a column for are kept in each row's "extra" jsonb, so nothing is lost.
 * Server: DATABASE_URL (the local one from scripts/localdb.mjs, or Supabase's Postgres connection string).
 */
import crypto from 'node:crypto';
import pg from 'pg';

const DB_VERSION = 6; // must equal DB_VERSION in lib/erp.js

// ---------- passwords: scrypt$N$r$p$salt$hash ----------
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16), N = 16384, r = 8, p = 1;
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${crypto.scryptSync(String(pw), salt, 64, { N, r, p }).toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  const [tag, N, r, p, salt, hash] = String(stored || '').split('$');
  if (tag !== 'scrypt' || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), want.length, { N: +N, r: +r, p: +p });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// ---------- batches: 'II MBBS (2025–26)' <-> { id, program, year, academic year } ----------
const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
const PROG = { MBBS: 'MBBS', BPT: 'BPT', MLT: 'MLT', Nursing: 'NURS' };
const COURSE = { BPT: 'BPT', MLT: 'MLT', NURS: 'Nursing' }; // MBBS students carry no `course` in the legacy data
const PHASE = { 1: 'Phase I', 2: 'Phase II', 3: 'Phase III Part I', 4: 'Phase III Part II' };
export function parseBatch(label) {
  const m = /^(\w+)\s+(\w+)\s+\((\d{4})\s*[–-]\s*(\d{2})\)$/.exec(label || '');
  if (!m || !ROMAN[m[1]] || !PROG[m[2]]) return null;
  const program_id = PROG[m[2]], study_year = ROMAN[m[1]], academic_year = `${m[3]}-${m[4]}`;
  return { id: `${program_id}-${study_year}-${academic_year}`, program_id, study_year, academic_year, label, phase: program_id === 'MBBS' ? PHASE[study_year] || null : null };
}

// ---------- column mapping (legacy key, column, mode) ----------
// req: required, as is · str: ''<->null · opt: omitted when null · time: 'HH:MM' · ts: timestamp (ISO) ·
// tsopt: optional timestamp · json: optional jsonb · bool: boolean · int: number or omitted
const nz = (v) => (v === '' || v === undefined ? null : v);
const iso = (v) => new Date(v).toISOString();
const OMIT = new Set(['opt', 'tsopt', 'json', 'int']);
const READ = {
  req: (v) => v, str: (v) => v ?? '', opt: (v) => v, int: (v) => v, json: (v) => v, bool: (v) => !!v,
  time: (v) => (v ? String(v).slice(0, 5) : ''), ts: (v) => (v ? iso(v) : v), tsopt: (v) => iso(v),
};
// Some biometric imports stored punch times as Excel day fractions (0.7118 = 17:05); a time column needs HH:MM.
export const fixTime = (v) => {
  if (v == null || v === '') return null;
  if (!/^\d*\.\d+$/.test(String(v))) return v;
  const m = Math.round(Number(v) * 1440);
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const WRITE = { req: (v) => v, ts: (v) => v ?? new Date().toISOString(), bool: (v) => !!v, time: fixTime };

const SPEC = {
  users: {
    table: 'users', pk: ['emp_id'], key: (u) => u.empId,
    cols: [['empId', 'emp_id', 'req'], ['username', 'username', 'req'], ['name', 'name', 'req'], ['role', 'role', 'req'],
      ['designation', 'designation', 'str'], ['email', 'email', 'str'], ['phone', 'phone', 'str'], ['dept', 'dept_id', 'opt'],
      ['rollNo', 'roll_no', 'opt'], ['category', 'fee_category', 'opt'], ['quota', 'quota', 'opt'], ['company', 'company', 'opt'],
      ['leaveCategory', 'leave_category', 'opt'], ['reportsTo', 'reports_to', 'opt'], ['timings', 'timings', 'opt'], ['joinDate', 'join_date', 'str']],
    skip: ['password', 'status'],
  },
  uploads: {
    table: 'attendance_imports', pk: ['id'], key: (x) => x.id,
    cols: [['id', 'id', 'req'], ['fileName', 'file_name', 'opt'], ['from', 'from_date', 'opt'], ['to', 'to_date', 'opt'], ['rows', 'rows', 'int'],
      ['replaced', 'replaced', 'int'], ['uploadedBy', 'by_emp_id', 'opt'], ['at', 'at', 'ts']],
  },
  attendance: {
    table: 'attendance', pk: ['emp_id', 'date'], key: (r) => `${r.empId}|${r.date}`,
    cols: [['empId', 'emp_id', 'req'], ['date', 'date', 'req'], ['status', 'status', 'req'], ['inTime', 'in_time', 'time'], ['outTime', 'out_time', 'time'], ['uploadId', 'import_id', 'opt']],
  },
  announcements: {
    table: 'announcements', pk: ['id'], key: (a) => a.id, skip: ['audience'],
    cols: [['id', 'id', 'req'], ['title', 'title', 'req'], ['body', 'body', 'opt'], ['priority', 'priority', 'opt'], ['by', 'by_emp_id', 'opt'], ['at', 'at', 'ts'], ['pdf', 'pdf', 'json']],
  },
  notifications: {
    table: 'notifications', pk: ['id'], key: (n) => n.id, skip: ['read'],
    cols: [['id', 'id', 'req'], ['to', 'user_id', 'req'], ['text', 'text', 'req'], ['sub', 'sub', 'opt'], ['link', 'link', 'opt'], ['priority', 'priority', 'opt'], ['at', 'at', 'ts']],
  },
  leaves: {
    table: 'leaves', pk: ['id'], key: (l) => l.id,
    cols: [['id', 'id', 'req'], ['empId', 'emp_id', 'req'], ['type', 'type', 'req'], ['from', 'from_date', 'req'], ['to', 'to_date', 'req'],
      ['halfDay', 'half_day', 'bool'], ['reason', 'reason', 'opt'], ['status', 'status', 'req']],
  },
  feePayments: {
    table: 'fee_payments', pk: ['id'], key: (f) => f.id,
    cols: [['id', 'id', 'req'], ['roll', 'roll_no', 'opt']],
  },
  reviews: {
    table: 'reviews', pk: ['id'], key: (r) => r.id,
    cols: [['id', 'id', 'req'], ['empId', 'emp_id', 'req'], ['period', 'period', 'opt'], ['rating', 'rating', 'int'], ['comments', 'comments', 'opt'], ['by', 'by_emp_id', 'opt'], ['at', 'at', 'ts']],
  },
  documents: {
    table: 'hr_documents', pk: ['id'], key: (d) => d.id,
    cols: [['id', 'id', 'req'], ['empId', 'emp_id', 'req'], ['type', 'type', 'opt'], ['title', 'title', 'opt'], ['file', 'file', 'json'], ['by', 'by_emp_id', 'opt'], ['at', 'at', 'ts']],
  },
  regularizations: {
    table: 'regularizations', pk: ['id'], key: (r) => r.id,
    cols: [['id', 'id', 'req'], ['empId', 'emp_id', 'req'], ['date', 'date', 'opt'], ['reason', 'reason', 'opt'], ['proof', 'proof', 'json'], ['status', 'status', 'req'],
      ['actedBy', 'acted_by', 'opt'], ['actedAt', 'acted_at', 'tsopt'], ['remark', 'remark', 'opt'], ['at', 'at', 'ts']],
  },
};
// Foreign-key order: parents before children.
export const COLLS = ['users', 'uploads', 'attendance', 'announcements', 'notifications', 'leaves', 'feePayments', 'reviews', 'documents', 'regularizations'];

function fromRow(spec, r) {
  const o = {};
  for (const [l, c, m] of spec.cols) { const v = r[c]; if (v == null && OMIT.has(m)) continue; o[l] = READ[m](v); }
  return { ...o, ...(r.extra || {}) };
}
function toRow(spec, x) {
  const row = {}, known = new Set([...spec.cols.map((c) => c[0]), ...(spec.skip || [])]);
  for (const [l, c, m] of spec.cols) row[c] = (WRITE[m] || nz)(x[l]);
  row.extra = Object.fromEntries(Object.entries(x).filter(([k]) => !known.has(k)));
  return row;
}

// ---------- special cases ----------
function userFromRow(r, batchById) {
  const u = fromRow(SPEC.users, r), b = r.batch_id && batchById.get(r.batch_id);
  if (b) { u.batch = b.label; u.year = b.study_year; if (COURSE[b.program_id]) u.course = COURSE[b.program_id]; }
  if (r.status && r.status !== 'active') u.status = r.status;
  return u;
}
// -> { row, batch } ; batch is the batches row to make sure exists (or null)
function userToRow(x) {
  const row = toRow(SPEC.users, x), b = parseBatch(x.batch);
  row.status = x.status || 'active';
  row.program_id = b?.program_id ?? null; row.batch_id = b?.id ?? null;
  if (b) for (const k of ['batch', 'year', 'course']) delete row.extra[k];
  return { row, batch: b };
}
const notifFromRow = (r) => ({ ...fromRow(SPEC.notifications, r), read: !!r.read_at });
const notifToRow = (x) => ({ ...toRow(SPEC.notifications, x), read_at: x.read ? new Date().toISOString() : null });

// ---------- all tables <-> legacy object (pure; used by load/save, the migration and the tests) ----------
export function dbFromTables(t) {
  const batchById = new Map((t.batches || []).map((b) => [b.id, b]));
  const aud = new Map();
  (t.announcement_audience || []).forEach((a) => (aud.get(a.announcement_id) || aud.set(a.announcement_id, []).get(a.announcement_id)).push(a.audience));
  const rows = (name, rs, f) => (rs || []).map((r) => (f ? f(r) : fromRow(SPEC[name], r)));
  return {
    version: DB_VERSION,
    institution: (t.settings || []).find((s) => s.key === 'institution')?.value,
    users: rows('users', t.users, (r) => userFromRow(r, batchById)),
    attendance: rows('attendance', t.attendance),
    uploads: rows('uploads', t.attendance_imports),
    leaves: rows('leaves', t.leaves),
    announcements: rows('announcements', t.announcements, (r) => ({ ...fromRow(SPEC.announcements, r), audience: aud.get(r.id) || ['all'] })),
    notifications: rows('notifications', t.notifications, notifFromRow),
    feePayments: rows('feePayments', t.fee_payments),
    reviews: rows('reviews', t.reviews),
    documents: rows('documents', t.hr_documents),
    regularizations: rows('regularizations', t.regularizations),
    rosterImports: (t.roster_imports || []).map((r) => r.id),
  };
}
// Rows for one collection's items, plus the batches/departments they need. Attendance for a code that is not
// an employee goes to attendance_unmatched (kept, never dropped).
export function rowsFor(coll, items, knownEmp) {
  const side = { batches: new Map(), departments: new Set() }, out = { rows: [], unmatched: [], audience: [], side };
  for (const x of items) {
    if (coll === 'users') {
      const { row, batch } = userToRow(x);
      if (batch) side.batches.set(batch.id, batch);
      if (row.dept_id) side.departments.add(row.dept_id);
      out.rows.push(row);
    } else if (coll === 'notifications') out.rows.push(notifToRow(x));
    else if (coll === 'attendance') {
      const row = toRow(SPEC.attendance, x);
      if (knownEmp.has(x.empId)) out.rows.push(row);
      else { const { emp_id, extra, ...rest } = row; out.unmatched.push({ emp_code: emp_id, ...rest }); }
    } else {
      out.rows.push(toRow(SPEC[coll], x));
      if (coll === 'announcements') (x.audience?.length ? x.audience : ['all']).forEach((a) => out.audience.push({ announcement_id: x.id, audience: a }));
    }
  }
  return out;
}

// ---------- Postgres (any server: the local one from scripts/localdb.mjs, or Supabase's connection string) ----------
// Every read selects `to_jsonb(row)`, so values arrive exactly as JSON (dates 'YYYY-MM-DD', times 'HH:MM:SS',
// timestamps ISO) and the mapping above does not care which server it is talking to.
let pool;
const getPool = () => {
  if (pool) return pool;
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL not set (npm run dev starts a local database for you)');
  return (pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8, ...(/supabase\.(co|com)/.test(process.env.DATABASE_URL) ? { ssl: { rejectUnauthorized: false } } : {}) }));
};
export const closePool = async () => { await pool?.end(); pool = undefined; };
const J = async (sql, params = [], c = getPool()) => (await c.query(`select to_jsonb(x) as r from (${sql}) x`, params)).rows.map((r) => r.r);
const one = async (sql, params, c) => (await J(sql, params, c))[0];
const any = (a) => [a.map(String)]; // one text[] parameter for `= any($1)`

export async function version() {
  const { rows } = await getPool().query("select value->>'n' as n from settings where key = 'version'");
  return rows.length ? rows[0].n : null;
}
const settingsRows = () => J("select key, value from settings where key in ('version', 'institution')");
const verOf = (s) => String(s.find((x) => x.key === 'version')?.value.n ?? 0);

// ---------- scoped reads: each request fetches only the rows it needs ----------
const LEADERS = ['admin', 'principal', 'dean'];
const minUser = (r) => ({ empId: r.emp_id, username: r.username, role: r.role, dept: r.dept_id ?? null, ...(r.status !== 'active' ? { status: r.status } : {}) });
const USER_MIN = 'emp_id, username, role, dept_id, status';
const batchesFor = async (users) => { const ids = [...new Set(users.map((u) => u.batch_id).filter(Boolean))]; return ids.length ? J('select * from batches where id = any($1)', [ids]) : []; };

// One signed-in user (full record), or null.
export async function getUser(empId) {
  const r = await one('select * from users where emp_id = $1', [empId]);
  return r ? userFromRow(r, new Map((await batchesFor([r])).map((b) => [b.id, b]))) : null;
}
// One record by id (announcement for its PDF, HR document / proof for its file).
export async function getById(coll, id) {
  const spec = SPEC[coll], r = await one(`select * from ${spec.table} where ${spec.pk[0]} = $1`, [id]);
  if (!r) return null;
  if (coll !== 'announcements') return fromRow(spec, r);
  const aud = await J('select audience from announcement_audience where announcement_id = $1', [id]);
  return { ...fromRow(spec, r), audience: aud.length ? aud.map((a) => a.audience) : ['all'] };
}

// What `me` may see, fetched with filters in the database (view() in the route still makes the final cut).
export async function loadView(me) {
  const jobs = {};
  const job = (name, sql, params) => { jobs[name] = J(sql, params); };
  job('settings', "select key, value from settings where key in ('version', 'institution')");
  job('announcements', 'select * from announcements order by id');
  job('announcement_audience', 'select * from announcement_audience');
  job('notifications', 'select * from notifications where user_id = $1', [me.empId]);
  if (LEADERS.includes(me.role)) {
    for (const n of ['users', 'attendance', 'attendance_imports', 'leaves', 'fee_payments', 'reviews', 'hr_documents', 'regularizations', 'batches']) job(n, `select * from ${n}`);
  } else if (me.role === 'hr') {
    job('users', "select * from users where role not in ('admin', 'student')");
    job('attendance', "select a.* from attendance a join users u on u.emp_id = a.emp_id where u.role not in ('admin', 'student')");
    for (const n of ['leaves', 'reviews', 'hr_documents', 'regularizations']) job(n, `select * from ${n}`);
  } else {
    job('users', "select * from users where role <> 'student' or emp_id = $1", [me.empId]);
    if (me.role === 'hod' && me.dept) {
      job('attendance', 'select a.* from attendance a join users u on u.emp_id = a.emp_id where u.dept_id = $1', [me.dept]);
      job('leaves', 'select l.* from leaves l join users u on u.emp_id = l.emp_id where u.dept_id = $1', [me.dept]);
    } else { job('attendance', 'select * from attendance where emp_id = $1', [me.empId]); job('leaves', 'select * from leaves where emp_id = $1', [me.empId]); }
    job('regularizations', 'select * from regularizations where emp_id = $1', [me.empId]);
    if (me.rollNo) job('fee_payments', 'select * from fee_payments where roll_no = $1', [me.rollNo]);
  }
  const names = Object.keys(jobs), vals = await Promise.all(names.map((n) => jobs[n]));
  const t = Object.fromEntries(names.map((n, i) => [n, vals[i]]));
  if (!t.batches) t.batches = await batchesFor(t.users || []);
  return { db: dbFromTables(t), ver: verOf(t.settings) };
}

// Just what apply() needs to decide a write: every account's id/username/role/department, plus the existing
// rows for exactly the keys in `changes`.
export async function loadForWrite(changes = {}) {
  const [settings, minimal] = await Promise.all([settingsRows(), J(`select ${USER_MIN} from users`)]);
  const t = {}, jobs = [];
  const keysOf = (coll) => [...(changes[coll]?.put || []).map(SPEC[coll].key), ...(changes[coll]?.del || [])].map(String);
  for (const coll of COLLS) {
    const keys = keysOf(coll);
    if (!keys.length) continue;
    const spec = SPEC[coll];
    if (coll === 'attendance') {
      const ds = keys.map((k) => k.split('|')[1]).sort();
      jobs.push(J('select * from attendance where date between $1 and $2', [ds[0], ds.at(-1)]).then((r) => { t.attendance = r; }));
    } else jobs.push(J(`select * from ${spec.table} where ${spec.pk[0]} = any($1)`, any(keys)).then((r) => { t[spec.table] = r; }));
  }
  await Promise.all(jobs);
  const fullIds = new Set((t.users || []).map((r) => r.emp_id));
  t.batches = await batchesFor(t.users || []);
  if (t.announcements?.length) t.announcement_audience = await J('select * from announcement_audience where announcement_id = any($1)', any(t.announcements.map((a) => a.id)));
  const full = dbFromTables({ ...t, settings });
  full.users = [...full.users, ...minimal.filter((r) => !fullIds.has(r.emp_id)).map(minUser)];
  return { db: full, ver: verOf(settings) };
}
// Accounts + applied roster imports, for the once-per-boot roster import check.
export async function loadUsersLite() {
  const [settings, users, roster] = await Promise.all([settingsRows(), J(`select ${USER_MIN} from users`), J('select id from roster_imports')]);
  return { db: { users: users.map(minUser), rosterImports: roster.map((r) => r.id) }, ver: verOf(settings) };
}

// What changed from a to b: { coll: { put:[items], del:[keys] }, institution?, rosterImports? }, or null.
function diff(a, b) {
  const out = {};
  for (const coll of COLLS) {
    const key = SPEC[coll].key;
    const before = new Map((a[coll] || []).map((x) => [key(x), JSON.stringify(x)]));
    const put = (b[coll] || []).filter((x) => before.get(key(x)) !== JSON.stringify(x));
    const now = new Set((b[coll] || []).map(key));
    const del = [...before.keys()].filter((k) => !now.has(k));
    if (put.length || del.length) out[coll] = { put, del };
  }
  if (a.institution !== b.institution) out.institution = b.institution;
  const had = new Set(a.rosterImports || []), newRoster = (b.rosterImports || []).filter((id) => !had.has(id));
  if (newRoster.length) out.rosterImports = newRoster;
  return Object.keys(out).length ? out : null;
}

const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const ident = (s) => `"${s}"`;
// Insert-or-update rows (objects keyed by column name) in one statement per 1000 rows. Works for every table:
// jsonb_populate_recordset casts the JSON values to the column types.
export async function upsert(c, table, rows, conflict, ignore = false) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]), keyCols = conflict.split(','), set = cols.filter((k) => !keyCols.includes(k));
  const list = cols.map(ident).join(', ');
  const sql = `insert into ${table} (${list}) select ${list} from jsonb_populate_recordset(null::${table}, $1::jsonb) ` +
    `on conflict (${keyCols.map(ident).join(', ')}) ${ignore || !set.length ? 'do nothing' : `do update set ${set.map((k) => `${ident(k)} = excluded.${ident(k)}`).join(', ')}`}`;
  for (const ch of chunks(rows, 1000)) await c.query(sql, [JSON.stringify(ch)]);
}

// Atomic: the version bump (compare-and-set) and every row write commit together or not at all.
export async function save(next, ver, base) {
  const ch = diff(base, next);
  if (!ch) return ver;
  const n = Number(ver), c = await getPool().connect();
  try {
    await c.query('begin');
    const claim = await c.query("update settings set value = jsonb_build_object('n', $1::int) where key = 'version' and (value->>'n')::int = $2", [n + 1, n]);
    if (!claim.rowCount) { await c.query('rollback'); return null; } // someone else wrote since we loaded; the caller reloads and retries

    for (const coll of [...COLLS].reverse()) { // deletes, children first
      const keys = (ch[coll]?.del || []).map(String);
      if (!keys.length) continue;
      if (coll === 'attendance') {
        const m = "(emp_id, date::text) in (select split_part(k, '|', 1), split_part(k, '|', 2) from unnest($1::text[]) k)";
        await c.query(`delete from attendance where ${m}`, any(keys));
        await c.query(`delete from attendance_unmatched where ${m.replace('emp_id', 'emp_code')}`, any(keys));
      } else await c.query(`delete from ${SPEC[coll].table} where ${SPEC[coll].pk[0]} = any($1)`, any(keys));
    }
    const known = new Set((next.users || []).map((u) => u.empId));
    for (const coll of COLLS) { // puts, parents first
      const items = ch[coll]?.put || [];
      if (!items.length) continue;
      const spec = SPEC[coll], r = rowsFor(coll, items, known);
      if (coll === 'users') {
        await upsert(c, 'departments', [...r.side.departments].map((id) => ({ id, name: id })), 'id', true);
        await upsert(c, 'batches', [...r.side.batches.values()], 'id', true);
      }
      await upsert(c, spec.table, r.rows, spec.pk.join(','));
      await upsert(c, 'attendance_unmatched', r.unmatched, 'emp_code,date');
      if (coll === 'announcements') {
        await c.query('delete from announcement_audience where announcement_id = any($1)', any(items.map((a) => a.id)));
        await upsert(c, 'announcement_audience', r.audience, 'announcement_id,audience');
      }
      if (coll === 'users') { // a password that comes in with a user (admin sets it, HR creates a login) is hashed, never stored
        const creds = items.filter((u) => typeof u.password === 'string' && u.password).map((u) => ({ emp_id: u.empId, password_hash: hashPassword(u.password), must_change: false, changed_at: new Date().toISOString() }));
        await upsert(c, 'user_credentials', creds, 'emp_id');
      }
    }
    if (ch.institution !== undefined) await upsert(c, 'settings', [{ key: 'institution', value: ch.institution }], 'key');
    if (ch.rosterImports) await upsert(c, 'roster_imports', ch.rosterImports.map((id) => ({ id })), 'id', true);
    await c.query('commit');
    return String(n + 1);
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}

// ---------- sign-in ----------
// Candidates whose username, id or email equals q (case-insensitive), then the one whose password matches.
export async function findLogin(q, password) {
  const rows = await J('select u.emp_id, u.status, c.password_hash from users u join user_credentials c on c.emp_id = u.emp_id where lower(u.username) = $1 or lower(u.emp_id) = $1 or lower(u.email) = $1 limit 5', [q]);
  const hit = rows.find((r) => verifyPassword(password, r.password_hash));
  return hit ? { empId: hit.emp_id, status: hit.status } : null;
}
export async function checkPassword(empId, password) {
  const r = await one('select password_hash from user_credentials where emp_id = $1', [empId]);
  return !!r && verifyPassword(password, r.password_hash);
}
export async function setPassword(empId, password) {
  await upsert(getPool(), 'user_credentials', [{ emp_id: empId, password_hash: hashPassword(password), must_change: false, changed_at: new Date().toISOString() }], 'emp_id');
}

// ---------- timetable (read-only for students; one request, only their batch + section) ----------
// Section (practical batch A/B/C) comes from the roll number's serial (last 3 digits) and the section's roll range.
export async function getTimetable(empId) {
  const u = await one('select emp_id, role, program_id, batch_id, roll_no from users where emp_id = $1', [empId]);
  if (!u?.batch_id) return { batch: null };
  const serial = parseInt(String(u.roll_no || '').slice(-3), 10);
  const [batch, sections, periods, subjects] = await Promise.all([
    one('select id, label, phase, program_id, study_year, academic_year from batches where id = $1', [u.batch_id]),
    J('select id, name, kind, roll_from, roll_to from sections where batch_id = $1 order by name', [u.batch_id]),
    J('select id, seq, start_t, end_t, is_break, label, batch_id from periods where batch_id is null or batch_id = $1 order by seq', [u.batch_id]),
    J('select code, name, color from subjects'),
  ]);
  const full = Number(u.roll_no);                                          // ranges above 999 hold full roll numbers (Final MBBS batch A spans 2023 + 2024 rolls)
  const pick = (kind) => sections.find((s) => { const n = s.roll_to > 999 ? full : serial; return s.kind === kind && s.roll_from != null && n >= s.roll_from && n <= s.roll_to; }) || null;
  const section = pick('practical'), group = pick('clinical');           // practical batch A/B/C, clinical-posting group A1..D2
  const own = periods.filter((p) => p.batch_id);                          // a batch with its own bell times uses only those
  const [slots, calendar, overrides, postings] = await Promise.all([
    J(`select s.weekday, s.period_id, s.subject, s.kind, s.span, s.weeks, s.title, s.room, s.valid_from, s.valid_to, f.name as faculty
       from timetable_slots s left join users f on f.emp_id = s.faculty_id
       where s.batch_id = $1 and (s.section_id is null or s.section_id = any($2)) and (s.valid_to is null or s.valid_to >= current_date - 7)
       order by s.valid_from, s.id`, [u.batch_id, [section?.id, group?.id].filter(Boolean)]),
    J(`select from_date, to_date, kind, name from academic_calendar
       where (batch_id is null or batch_id = $1) and (program_id is null or program_id = $2) and to_date >= current_date - 62 and from_date <= current_date + 400
       order by from_date`, [u.batch_id, u.program_id]),
    J(`select date, period_id, action, subject, room, note from timetable_overrides
       where batch_id = $1 and date >= current_date - 7 order by date`, [u.batch_id]),
    group ? J('select from_date, to_date, posting from clinical_postings where section_id = $1 order by from_date', [group.id]) : [],
  ]);
  const range = (x) => x && { name: x.name, from: x.roll_from, to: x.roll_to };
  return { batch, section: range(section), group: range(group), periods: own.length ? own : periods, subjects, slots, calendar, overrides, postings };
}
