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
 * Every query is a database function (db/006_api.sql), reached like the old code reached erp_state: Supabase REST with
 * SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY. With DATABASE_URL set (local dev, tests) the same functions run over Postgres.
 */
import crypto from 'node:crypto';
import pg from 'pg';
import { WINDOW_DAYS, addDays, istDay } from './usage.js';
import { KNOWN_OLD_LOGINS, className, coordinatorFor, peopleFrom } from './usageReport.js';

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
// The admin portal belongs to the 'admin' login only: any other account marked admin is an ordinary staff (faculty portal) account.
const portalRole = (role, username) => (role === 'admin' && String(username).toLowerCase() !== 'admin' ? 'faculty' : role);
function userFromRow(r, batchById) {
  const u = fromRow(SPEC.users, r), b = r.batch_id && batchById.get(r.batch_id);
  if (b) { u.batch = b.label; u.year = b.study_year; if (COURSE[b.program_id]) u.course = COURSE[b.program_id]; }
  if (r.status && r.status !== 'active') u.status = r.status;
  u.role = portalRole(u.role, u.username);
  return u;
}
// -> { row, batch } ; batch is the batches row to make sure exists (or null)
function userToRow(x) {
  const row = toRow(SPEC.users, x), b = parseBatch(x.batch);
  row.status = x.status || 'active';
  row.role = portalRole(row.role, row.username);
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

// ---------- transport: the db/006_api.sql functions, over Supabase REST or straight Postgres ----------
// Production (like the old code): SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, calls POST /rest/v1/rpc/<fn>.
// Local dev / tests: DATABASE_URL (scripts/localdb.mjs, or any Postgres). Same functions, so same behaviour.
// Each function takes one jsonb `p` and returns jsonb: values arrive exactly as JSON (dates 'YYYY-MM-DD',
// times 'HH:MM:SS', timestamps ISO), so the mapping above does not care which way they came.
let pool;
const getPool = () => pool || (pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8, ...(/supabase\.(co|com)/.test(process.env.DATABASE_URL) ? { ssl: { rejectUnauthorized: false } } : {}) }));
export const closePool = async () => { await pool?.end(); pool = undefined; };
async function call(fn, p = {}) {
  if (process.env.DATABASE_URL) return (await getPool().query(`select public.${fn}($1::jsonb) as r`, [JSON.stringify(p)])).rows[0].r;
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (or DATABASE_URL for a local database)');
  const r = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, {
    method: 'POST', cache: 'no-store', body: JSON.stringify({ p }),
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  });
  if (!r.ok) throw new Error(`Supabase ${fn} failed (${r.status}): ${await r.text()}`);
  return r.json();
}
const verOf = (s) => String(s.find((x) => x.key === 'version')?.value.n ?? 0);

export async function version() {
  return verOf((await call('erp_lite', { users: false })).settings);
}

// ---------- scoped reads: each request fetches only the rows it needs ----------
const minUser = (r) => ({ empId: r.emp_id, username: r.username, role: portalRole(r.role, r.username), dept: r.dept_id ?? null, ...(r.status !== 'active' ? { status: r.status } : {}) });

// One signed-in user (full record), or null.
export async function getUser(empId) {
  const { row, batch } = await call('erp_get', { t: 'users', id: empId });
  return row ? userFromRow(row, new Map(batch ? [[batch.id, batch]] : [])) : null;
}
// One record by id (announcement for its PDF, HR document / proof for its file).
export async function getById(coll, id) {
  const { row, audience } = await call('erp_get', { t: SPEC[coll].table, id });
  if (!row) return null;
  return coll === 'announcements' ? { ...fromRow(SPEC[coll], row), audience: audience?.length ? audience : ['all'] } : fromRow(SPEC[coll], row);
}

// What `me` may see, filtered in the database (view() in the route still makes the final cut).
export async function loadView(me) {
  const t = await call('erp_view', { emp: me.empId, role: me.role, dept: me.dept ?? null, roll: me.rollNo ?? null });
  return { db: dbFromTables(t), ver: verOf(t.settings) };
}

// Just what apply() needs to decide a write: every account's id/username/role/department, plus the existing
// rows for exactly the keys in `changes`.
export async function loadForWrite(changes = {}) {
  const p = { keys: {} };
  for (const coll of COLLS) {
    const keys = [...(changes[coll]?.put || []).map(SPEC[coll].key), ...(changes[coll]?.del || [])].map(String);
    if (!keys.length) continue;
    if (coll === 'attendance') { const ds = keys.map((k) => k.split('|')[1]).sort(); p.att_from = ds[0]; p.att_to = ds.at(-1); }
    else p.keys[SPEC[coll].table] = keys;
  }
  const { minimal, ...t } = await call('erp_for_write', p);
  const fullIds = new Set((t.users || []).map((r) => r.emp_id));
  const full = dbFromTables(t);
  full.users = [...full.users, ...minimal.filter((r) => !fullIds.has(r.emp_id)).map(minUser)];
  return { db: full, ver: verOf(t.settings) };
}
// Accounts + applied roster imports, for the once-per-boot roster import check.
export async function loadUsersLite() {
  const r = await call('erp_lite', { users: true });
  return { db: { users: r.minimal.map(minUser), rosterImports: r.roster }, ver: verOf(r.settings) };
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
// Direct Postgres insert-or-update (scripts/migrate-to-tables.mjs and the tests load data with this).
export async function upsert(c, table, rows, conflict, ignore = false) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]), keyCols = conflict.split(','), set = cols.filter((k) => !keyCols.includes(k));
  const list = cols.map(ident).join(', ');
  const sql = `insert into ${table} (${list}) select ${list} from jsonb_populate_recordset(null::${table}, $1::jsonb) ` +
    `on conflict (${keyCols.map(ident).join(', ')}) ${ignore || !set.length ? 'do nothing' : `do update set ${set.map((k) => `${ident(k)} = excluded.${ident(k)}`).join(', ')}`}`;
  for (const ch of chunks(rows, 1000)) await c.query(sql, [JSON.stringify(ch)]);
}

// Atomic (erp_save is one transaction): the version bump (compare-and-set) and every row write commit together or not at all.
export async function save(next, ver, base) {
  const ch = diff(base, next);
  if (!ch) return ver;
  const ops = [], up = (t, rows, c, ignore = false) => rows.length && ops.push({ op: 'up', t, c, rows, ignore });
  for (const coll of [...COLLS].reverse()) { // deletes, children first
    const keys = (ch[coll]?.del || []).map(String);
    if (keys.length) ops.push(coll === 'attendance' ? { op: 'del_att', v: keys } : { op: 'del', t: SPEC[coll].table, v: keys });
  }
  const known = new Set((next.users || []).map((u) => u.empId));
  for (const coll of COLLS) { // puts, parents first
    const items = ch[coll]?.put || [];
    if (!items.length) continue;
    const spec = SPEC[coll], r = rowsFor(coll, items, known);
    if (coll === 'users') {
      up('departments', [...r.side.departments].map((id) => ({ id, name: id })), 'id', true);
      up('batches', [...r.side.batches.values()], 'id', true);
    }
    up(spec.table, r.rows, spec.pk.join(','));
    up('attendance_unmatched', r.unmatched, 'emp_code,date');
    if (coll === 'announcements') {
      ops.push({ op: 'del', t: 'announcement_audience', v: items.map((a) => a.id) });
      up('announcement_audience', r.audience, 'announcement_id,audience');
    }
    if (coll === 'users') // a password that comes in with a user (admin sets it, HR creates a login) is hashed, never stored. Someone else chose it, so its owner must replace it at sign-in.
      up('user_credentials', items.filter((u) => typeof u.password === 'string' && u.password).map((u) => ({ emp_id: u.empId, password_hash: hashPassword(u.password), must_change: true, changed_at: new Date().toISOString() })), 'emp_id');
  }
  if (ch.institution !== undefined) up('settings', [{ key: 'institution', value: ch.institution }], 'key');
  if (ch.rosterImports) up('roster_imports', ch.rosterImports.map((id) => ({ id })), 'id', true);
  const r = await call('erp_save', { ver: Number(ver), ops });
  return r.ver == null ? null : String(r.ver); // null: someone else wrote since we loaded; the caller reloads and retries
}

// ---------- sign-in ----------
// Candidates whose username, id or email equals q (case-insensitive), then the one whose password matches.
export async function findLogin(q, password) {
  const rows = await call('erp_login', { q });
  const hit = rows.find((r) => verifyPassword(password, r.password_hash));
  if (!hit) return null;
  const { row } = await call('erp_get', { t: 'user_credentials', id: hit.emp_id }); // erp_login doesn't return must_change
  return { empId: hit.emp_id, status: hit.status, mustChange: !!row?.must_change };
}
export async function checkPassword(empId, password) {
  const { row } = await call('erp_get', { t: 'user_credentials', id: empId });
  return !!row && verifyPassword(password, row.password_hash);
}
export async function setPassword(empId, password) {
  await call('erp_save', { ver: null, ops: [{ op: 'up', t: 'user_credentials', c: 'emp_id', rows: [{ emp_id: empId, password_hash: hashPassword(password), must_change: false, changed_at: new Date().toISOString() }] }] });
}

// ---------- timetable (read-only for students; only their batch + section) ----------
// Section (practical batch A/B/C) comes from the roll number's serial (last 3 digits) and the section's roll range.
// The student's practical batch (A/B/C) and clinical-posting group(s), from the roll-number ranges.
function pickSections(u, sections) {
  const serial = parseInt(String(u.roll_no || '').slice(-3), 10);
  const full = Number(u.roll_no);                                          // ranges above 999 hold full roll numbers (Final MBBS batch A spans 2023 + 2024 rolls)
  const all = (kind) => sections.filter((s) => { const n = s.roll_to > 999 ? full : serial; return s.kind === kind && s.roll_from != null && n >= s.roll_from && n <= s.roll_to; });
  return { section: all('practical')[0] || null, groups: all('clinical') }; // Final Part II has a 4-week and a 2-week group
}
function shape({ batch, periods, subjects }, section, groups, { slots, calendar, overrides, postings }) {
  const own = periods.filter((p) => p.batch_id);                          // a batch with its own bell times uses only those
  const range = (x) => x && { name: x.name, from: x.roll_from, to: x.roll_to };
  const nameOf = new Map(groups.map((g) => [g.id, g.name]));
  // current / upcoming group first (finished ones last), then in the order their postings begin
  const today = new Date().toISOString().slice(0, 10), mine = (g) => postings.filter((x) => x.section_id === g.id);
  const done = (g) => mine(g).length > 0 && mine(g).every((x) => x.to_date < today), starts = (g) => mine(g)[0]?.from_date || '9999';
  groups.sort((a, b) => done(a) - done(b) || starts(a).localeCompare(starts(b)));
  return { batch, section: range(section), group: range(groups[0]), groups: groups.map(range), periods: own.length ? own : periods, subjects, slots, calendar, overrides,
    postings: postings.filter((x) => !x.section_id || nameOf.has(x.section_id)).map(({ section_id, ...x }) => ({ ...x, group: nameOf.get(section_id) })) };
}
export async function getTimetable(empId) {
  const base = await call('erp_tt_base', { emp: empId });
  if (!base.user?.batch_id) return { batch: null };
  const { section, groups } = pickSections(base.user, base.sections);
  const rest = await call('erp_tt_rest', { batch: base.user.batch_id, program: base.user.program_id, sections: [section?.id, ...groups.map((g) => g.id)].filter(Boolean), groups: groups.map((g) => g.id) });
  return shape(base, section, groups, rest);
}
// The signed-in user AND their timetable in one round trip (db/010). null if erp_timetable isn't installed yet.
let oneCallMissingAt = 0; // when erp_timetable was last found missing: don't pay for asking again for 5 minutes
export async function getUserAndTimetable(empId) {
  if (Date.now() - oneCallMissingAt < 5 * 60e3) return null;
  let t;
  try { t = await call('erp_timetable', { emp: empId }); }
  catch (e) { if (/could not find the function|does not exist/i.test(e.message)) { oneCallMissingAt = Date.now(); return null; } throw e; }
  const me = t.me?.row ? userFromRow(t.me.row, new Map(t.me.batch ? [[t.me.batch.id, t.me.batch]] : [])) : null;
  if (!t.rest) return { me, tt: { batch: null } };
  const { section, groups } = pickSections(t.base.user, t.base.sections);
  const ids = new Set([section?.id, ...groups.map((g) => g.id)].filter(Boolean));
  const slots = t.rest.slots.filter((x) => !x.section_id || ids.has(x.section_id)).map(({ section_id, ...x }) => x);
  const postings = t.rest.postings.filter((x) => ids.has(x.section_id));
  return { me, tt: shape(t.base, section, groups, { ...t.rest, slots, postings }) };
}

// ---------- faculty timetable (db/014_faculty_timetable.sql) ----------
// One staff member's classes and their department's. Empty until db/014 is run.
export async function getTeaching(empId) {
  try { return await call('erp_teaching', { emp: empId }); }
  catch (e) { if (/could not find the function|does not exist/i.test(e.message)) return { dept: null, classes: [], batches: [], subjects: [], calendar: [] }; throw e; }
}

// Who takes a student's dated classes (teacher names on their timetable). Empty until db/014 is run.
export async function getTaught(empId) {
  try { return await call('erp_taught', { emp: empId }); }
  catch (e) { if (/could not find the function|does not exist/i.test(e.message)) return []; throw e; }
}

// ---------- learning resources (db/015_learning_resources.sql) ----------
// { items, batches, subjects } for one student or teacher (with id: that item only, if they may see it). null until db/015 is run.
export async function loadResources(emp, id) {
  try { return await call('erp_resources', { emp, ...(id ? { id } : {}) }); }
  catch (e) { if (/could not find the function|does not exist/i.test(e.message)) return null; throw e; }
}
export const addResource = async (row) => (await call('erp_resource_add', row)).ok;
export const deleteResource = async (id, emp) => (await call('erp_resource_delete', { id, emp })).ok;

// ---------- Active Users report (db/011_user_daily_activity.sql) ----------
// One row per user per day. The Set keeps it to one insert per user per day in this process; the table's key
// ignores the rest (restarts). Never awaited, never throws: a failed insert must not touch the request. After a
// failure all inserts pause for a minute, so a missing table or a database blip isn't hit by every request.
const seen = { day: '', ids: new Set(), pausedUntil: 0 };
export function markSeen(empId) {
  const day = istDay();
  if (seen.day !== day) { seen.day = day; seen.ids = new Set(); }
  if (seen.ids.has(empId) || Date.now() < seen.pausedUntil) return;
  const ids = seen.ids.add(empId);
  call('erp_seen', { emp: empId, day }).catch((e) => {
    ids.delete(empId); seen.pausedUntil = Date.now() + 60e3;
    console.error('user_daily_activity insert failed:', e?.message || e);
  });
}

const classSections = (batchId, sections) => sections.filter((s) => s.batch_id === batchId && !/week/i.test(s.name));
// A student's timetable group: the practical batch (I, II MBBS), else the clinical batch (III, IV MBBS).
// IV MBBS also has 2-week posting groups; those are a second grouping of the same students, so they are left out.
function sectionOf(u, sections) {
  const { section, groups } = pickSections(u, classSections(u.batch_id, sections));
  return (section || groups[0])?.name || '';
}
// { people, start, today } for 'students' | 'faculty', kept for 60 seconds (filters and pages all read the same copy).
const usageCache = new Map();
export function loadUsage(who) {
  const today = istDay(), hit = usageCache.get(who);
  if (hit && hit.today === today && Date.now() - hit.at < 60e3) return hit.data;
  const data = call('erp_usage', { who, today, from: addDays(today, -WINDOW_DAYS), old: KNOWN_OLD_LOGINS })
    .then((raw) => ({ people: peopleFrom(raw, who, sectionOf), start: raw.start, today }));
  usageCache.set(who, { today, at: Date.now(), data });
  data.catch(() => { if (usageCache.get(who)?.data === data) usageCache.delete(who); }); // a failure is not cached
  return data;
}

// ---------- class coordinators (db/012_class_coordinators.sql) ----------
// { classes: [{ batch, label, sections: [names] }], rows: [{ batch_id, section, emp_id, name }] }. Not cached: it decides who may
// see which students. Nobody is a coordinator until db/012 is run.
export async function loadCoordinators() {
  let r;
  try { r = await call('erp_coordinators'); }
  catch (e) { if (/could not find the function|does not exist/i.test(e.message)) return { classes: [], rows: [], sections: [] }; throw e; }
  const classes = r.batches.map((b) => {
    const all = classSections(b.id, r.sections), practical = all.filter((s) => s.kind === 'practical'); // same choice as sectionOf
    return { batch: b.id, name: className(b), label: b.label, sections: (practical.length ? practical : all).map((s) => s.name) };
  });
  return { classes, rows: r.rows, sections: r.sections };
}
export const setCoordinator = async (batch, section, emp, by) => (await call('erp_set_coordinator', { batch, section, emp, by })).ok;
// The coordinator of one signed-in student (a user object, as getUser returns it), or null.
export async function coordinatorOf(me) {
  const { rows, sections } = await loadCoordinators(), batch = parseBatch(me.batch)?.id;
  return batch ? coordinatorFor(rows, batch, sectionOf({ batch_id: batch, roll_no: me.rollNo }, sections)) : null;
}

// ---------- biometric punches (db/013_biometric_punches.sql) ----------
export const addPunches = (rows, devices) => call('erp_punches_add', { rows, ...(devices ? { devices } : {}) });
export const listPunches = (q) => call('erp_punches_list', q);
