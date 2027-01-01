/* CampusHub AIMS — the server API (Next.js Route Handler, data in Supabase).
 *
 *   POST /api/login     { username, password } -> sets an HttpOnly session cookie. A default or temporary password gets
 *                       { mustChange: true } and no session until the call is repeated with { next: <new password> }.
 *   POST /api/logout
 *   POST /api/password  { current, next }      -> change your own password
 *   POST /api/personal  { gender, dob }        -> a student saves their own personal details (optional; lib/personal.js)
 *   GET  /api/db        -> { ok, db, me, ver }: only what the signed-in user may see (401 when signed out)
 *   GET  /api/db?since=<ver> -> { ok, same:true } when nothing changed since <ver> (cheap poll)
 *   PUT  /api/db        { changes, ver } (POST too, for sendBeacon): what the browser changed since its
 *                       last sync, per collection { put:[items], del:[keys] }. Applied on top of the
 *                       LATEST state, filtered by role (see apply()), so concurrent edits don't clobber
 *                       each other. -> { ok, ver, behind } (behind: others wrote too, so refetch).
 *   GET  /api/active-users?who=students|faculty&dept=&year=&section=&level=&search=&page=&all=1 -> who opens the
 *                       portal and how often (all=1 returns every matching row, for CSV). Admin and principal: everyone.
 *                       A class coordinator: only the students of their own class or section.
 *   GET  /api/coordinators -> admin, principal: every class and its coordinators; student: their own coordinator;
 *                       faculty, HOD: the classes they coordinate
 *   PUT  /api/coordinators { batch, section ('' = whole class), empId (null = remove) } (admin only)
 *   POST /api/punches   { rows: [{ code, at, device, direction }], devices?: [{ serial, name, location, idleSec }] } from the
 *                       eSSL server's sync script (deploy/essl), with Authorization: Bearer <PUNCH_SYNC_KEY>, no session.
 *                       An empty rows list is a heartbeat; devices is every machine registered in eSSL.
 *   GET  /api/punches?from=&to=&q=&unmatched=1&page= -> every biometric punch, newest first, and the machines (HR and Admin)
 *   GET  /api/pdf?id=<announcement id> -> the attached PDF (Supabase Storage, private bucket)
 *
 * Data lives in Postgres tables in Supabase (lib/store.js; schema web/db/001_schema.sql), read/written via REST.
 * Passwords are scrypt hashes in user_credentials; the browser never receives them.
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (server only), SESSION_SECRET (>= 32 chars),
 *      PUNCH_SYNC_KEY (>= 32 chars; without it POST /api/punches is off).
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import nodePath from 'node:path';
import { applyRosterImports } from '@/lib/rosters';
import { clMonthLeft } from '@/lib/leaveRules';
import { passwordProblem } from '@/lib/passwordPolicy';
import { personalProblem } from '@/lib/personal';
import { loadView, loadForWrite, loadUsersLite, getUser, getById, getTimetable, getUserAndTimetable, getTeaching, getTaught, save, version, findLogin, checkPassword, setPassword, markSeen, loadUsage, loadCoordinators, setCoordinator, coordinatorOf, addPunches, listPunches, loadResources, addResource, deleteResource } from '@/lib/store';
import { checkResource } from '@/lib/resources';
import { MAX_ROWS, MAX_DEVICES, cleanPunches, cleanDevices } from '@/lib/punches';
import { LEVELS } from '@/lib/usage';
import { coordinatorFor, studentsOf, usageReport } from '@/lib/usageReport';

export const dynamic = 'force-dynamic';

const LEADERS = ['admin', 'principal', 'dean'];
const USAGE_VIEWERS = ['admin', 'principal']; // Active Users report: everyone
const COORDINATOR_ROLES = ['faculty', 'hod'];   // may be a class coordinator, who sees their own students in it
const TEACHING_ROLES = ['faculty', 'hod', 'principal', 'dean'];
const PUNCH_VIEWERS = ['admin', 'hr'];
const PUNCH_PAGE = 100;
const PENDING = ['Pending HOD', 'Pending Principal'];

// A problem the person can fix: its message is shown to them. Any other error stays in the server log (route() below).
class UserError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

// ---------- Supabase store ----------
const sbBase = () => {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set');
  return { url: url.replace(/\/+$/, ''), auth: { apikey: key, Authorization: `Bearer ${key}` } };
};
// The data lives in Postgres tables (lib/store.js, schema in db/001_schema.sql). Reads are scoped: each request
// fetches only the rows its role needs (loadView) or only the rows a write touches (loadForWrite).
// save(next, ver, base) writes only what differs from base and returns the new version, or null when someone
// else wrote since our load (caller retries).
// Pending one-time roster imports (lib/rosters.js) are applied on the first request after a boot.
let rosterDone = false;
async function ensureRoster() {
  if (rosterDone) return;
  const cur = await loadUsersLite();
  const next = applyRosterImports(cur.db);
  if (!next || await save(next, cur.ver, cur.db)) rosterDone = true; // lost a race: the next request tries again
}
const sameVer = (a, b) => a != null && b != null && String(a) === String(b);

// ---------- announcement PDFs: Supabase Storage, private bucket (created on first upload) ----------
const BUCKET = 'announcements';
// Without SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (local development) files go to a folder on disk instead (same calls, same buckets).
const FILES_DIR = process.env.LOCAL_FILES_DIR || nodePath.join(process.env.LOCALAPPDATA || os.homedir(), 'arundhati-erp-files');
async function localStorage(path, init) {
  const m = /^\/object\/([\w-]+)\/(.+)$/.exec(path);
  if (!m) return new Response('{}', { status: 200 });                       // POST /bucket: nothing to create
  const file = nodePath.join(FILES_DIR, m[1], ...m[2].split('/').map(decodeURIComponent));
  if (!file.startsWith(FILES_DIR)) return new Response('Bad path', { status: 400 });
  if (init.method === 'DELETE') { await fs.rm(file, { force: true }); return new Response('{}', { status: 200 }); }
  if (init.method === 'POST') { await fs.mkdir(nodePath.dirname(file), { recursive: true }); await fs.writeFile(file, init.body); return new Response('{}', { status: 200 }); }
  try { return new Response(await fs.readFile(file), { status: 200 }); } catch { return new Response('Not found', { status: 404 }); }
}
function storage(path, init = {}) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return localStorage(path, init);
  const { url, auth } = sbBase();
  return fetch(`${url}/storage/v1${path}`, { ...init, cache: 'no-store', headers: { ...auth, ...init.headers } });
}
const pdfPath = (id) => `/object/${BUCKET}/${encodeURIComponent(id)}.pdf`;
async function putObject(bucket, path, bytes, type) {
  const put = () => storage(path, { method: 'POST', headers: { 'Content-Type': type, 'x-upsert': 'true' }, body: bytes });
  let r = await put();
  if (!r.ok && /bucket not found/i.test(await r.clone().text())) {
    await storage('/bucket', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: bucket, name: bucket, public: false }) });
    r = await put();
  }
  if (!r.ok) throw new Error(`Upload failed (${r.status}): ${await r.text()}`);
}
async function uploadPdf(id, dataUrl) {
  const m = /^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  const bytes = m && Buffer.from(m[1], 'base64');
  if (!bytes || bytes.subarray(0, 4).toString() !== '%PDF') throw new UserError('Attachment must be a PDF');
  if (bytes.length > 10e6) throw new UserError('PDF must be under 10 MB');
  await putObject(BUCKET, pdfPath(id), bytes, 'application/pdf');
  return bytes.length;
}

// ---------- HR files (employee documents, regularization proofs): private bucket ----------
const HR_BUCKET = 'hr-files';
const HR_KINDS = { doc: { coll: 'documents', field: 'file' }, reg: { coll: 'regularizations', field: 'proof' } };
const hrPath = (kind, id) => `/object/${HR_BUCKET}/${kind}/${encodeURIComponent(id)}`;
const MAGIC = { 'application/pdf': (b) => b.subarray(0, 4).toString() === '%PDF', 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8, 'image/png': (b) => b.subarray(1, 4).toString() === 'PNG' };
// { name, dataUrl } -> stored in Storage -> { name, size, type, url }
async function uploadHrFile(kind, id, f) {
  const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(f?.dataUrl || '');
  const type = m?.[1], bytes = m && Buffer.from(m[2], 'base64');
  if (!bytes || !Object.hasOwn(MAGIC, type) || !MAGIC[type](bytes)) throw new UserError('Files must be PDF, JPG or PNG');
  if (bytes.length > 5e6) throw new UserError('Files must be under 5 MB');
  await putObject(HR_BUCKET, hrPath(kind, id), bytes, type);
  return { name: String(f.name || 'file').slice(0, 120), size: bytes.length, type, url: `/api/file?kind=${kind}&id=${encodeURIComponent(id)}` };
}
// Only a stored file reference may enter the state (never inline data), and only as one of the types we accept: the file is
// served with it, so a browser's own claim (say text/html) must not get through.
const cleanFile = (f) => (f && typeof f.url === 'string' && f.url.startsWith('/api/file?') && !f.dataUrl ? { name: f.name, size: f.size, type: Object.hasOwn(MAGIC, f.type) ? f.type : 'application/octet-stream', url: f.url } : null);

// ---------- learning resource files: private bucket, one object per resource ----------
const LR_BUCKET = 'learning-resources';
const lrPath = (id) => `/object/${LR_BUCKET}/${encodeURIComponent(id)}`;

// ---------- sessions: "base64url(empId).expiry.hmac" in an HttpOnly cookie ----------
const TTL = 12 * 3600;
function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
  return s;
}
const sign = (s) => crypto.createHmac('sha256', secret()).update(s).digest('base64url');
const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function token(empId) { const s = `${Buffer.from(empId).toString('base64url')}.${Date.now() + TTL * 1000}`; return `${s}.${sign(s)}`; }
function session(req) {
  const t = /(?:^|;\s*)sid=([\w-]+\.\d+\.[\w-]+)/.exec(req.headers.get('cookie') || '')?.[1];
  if (!t) return null;
  const [id, exp, mac] = t.split('.');
  if (!sameText(mac, sign(`${id}.${exp}`)) || Number(exp) < Date.now()) return null;
  const empId = Buffer.from(id, 'base64url').toString();
  markSeen(empId); // Active Users report: one row per user per day, in the background
  return empId;
}
// ponytail: logout only clears the cookie; a copied token stays valid until it expires (12h). Add a revocation list if that matters.
const cookie = (v, maxAge) => `sid=${v}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;

// Failed-login throttle per IP: 10 misses / 15 min. One Node process on EC2, so in memory is enough.
const fails = new Map();
const ipOf = (req) => String(req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
const throttled = (ip) => { const f = fails.get(ip); return f && f.n >= 10 && f.until > Date.now(); };
const miss = (ip) => { const f = fails.get(ip); fails.set(ip, f && f.until > Date.now() ? { n: f.n + 1, until: f.until } : { n: 1, until: Date.now() + 15 * 60e3 }); };

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
const byEmp = (db, empId) => db?.users?.find((u) => u.empId === empId);
const isStaffUser = (u) => u.role !== 'admin' && u.role !== 'student';
const FORMER = ['resigned', 'terminated']; // HR status: can no longer sign in

// ---------- what each role may see ----------
// Admin: everything (the admin screens show login credentials). Principal/Dean: everything but passwords.
// HOD: their department. Others: their own records. Non-leaders see other staff only by name/role.
// ponytail: passwords are stored in plaintext inside the blob (service-role only). Move to scrypt hashes
// in their own table (as the old server did) once the admin screens stop displaying them.
const noPassword = ({ password, ...u }) => u;
const noPersonal = ({ personal, ...u }) => u; // a student's personal details: themselves and the admin only
// status only for former staff, so faculty can leave them out of the class-cover list (nothing else is shared).
const publicUser = ({ empId, name, role, designation, dept, company, status }) => ({ empId, name, role, designation, dept, company, ...(FORMER.includes(status) ? { status } : {}) });
// Mirrors announcements.groupsOf/visibleTo in lib/erp.js.
const COMPANY_GROUP = { 'AIMS-DOCTORS': 'doctors', 'AIMS-COLLEGE': 'college', 'AIMS-HOSPITAL': 'hospital', 'AIMS-OTHER STAFF': 'other' };
function visibleTo(a, u) {
  const aud = a.audience && a.audience.length ? a.audience : ['all'];
  if (aud.includes('all') || a.by === u.empId || ['admin', 'principal', 'dean', 'hod'].includes(u.role)) return true;
  const groups = u.role === 'student' ? ['students', `year:${u.year}`] : ['staff', COMPANY_GROUP[u.company], u.dept && `dept:${u.dept}`].filter(Boolean);
  return aud.some((g) => groups.includes(g));
}
function view(db, me) {
  if (me.role === 'admin') return db;
  // PAN and Aadhaar: HR and admin only.
  if (LEADERS.includes(me.role)) return { ...db, users: db.users.map((u) => noPersonal(noPassword(u))), documents: (db.documents || []).filter((d) => !ID_DOCS.includes(d.type)) };
  if (me.role === 'hr') {
    // HR: every staff record (no passwords, no students), staff attendance and leave, all HR records.
    const staff = new Set(db.users.filter(isStaffUser).map((u) => u.empId));
    return {
      ...db,
      users: db.users.filter((u) => staff.has(u.empId)).map(noPassword),
      attendance: db.attendance.filter((r) => staff.has(r.empId)),
      leaves: db.leaves,
      notifications: db.notifications.filter((n) => n.to === me.empId),
      announcements: db.announcements.filter((a) => visibleTo(a, me)),
      uploads: [],
      feePayments: [],
      reviews: db.reviews || [], documents: db.documents || [], regularizations: db.regularizations || [],
    };
  }
  const deptOf = new Map(db.users.map((u) => [u.empId, u.dept]));
  const sees = (empId) => empId === me.empId || (me.role === 'hod' && deptOf.get(empId) === me.dept);
  return {
    ...db,
    users: db.users.filter((u) => u.empId === me.empId || u.role !== 'student').map((u) => (sees(u.empId) ? noPassword(u) : publicUser(u))),
    attendance: db.attendance.filter((r) => sees(r.empId)),
    leaves: db.leaves.filter((l) => sees(l.empId)),
    notifications: db.notifications.filter((n) => n.to === me.empId),
    announcements: db.announcements.filter((a) => visibleTo(a, me)),
    uploads: [],
    feePayments: (db.feePayments || []).filter((f) => f.roll === me.rollNo),
    reviews: [], documents: [],
    regularizations: (db.regularizations || []).filter((r) => r.empId === me.empId),
  };
}

// ---------- what each role may write ----------
const ID_DOCS = ['PAN', 'Aadhaar'];
// A change-set is { <collection>: { put: [items], del: [keys] }, institution? }: what the browser
// changed since its last sync (diff() in lib/erp.js, same keys). Items are matched by these keys:
const KEY = {
  users: (u) => u.empId, attendance: (r) => `${r.empId}|${r.date}`, leaves: (l) => l.id, announcements: (a) => a.id,
  uploads: (u) => u.id, feePayments: (f) => f.id, reviews: (r) => r.id, documents: (d) => d.id, regularizations: (r) => r.id,
  notifications: (n) => n.id, // last: apply() allows one only for a leave or request accepted before it
};
const str = (v, n = 200) => (typeof v === 'string' ? v.slice(0, n) : '');
// HR may edit these profile fields of a staff record (never role, username or password).
const HR_PROFILE = ['name', 'email', 'phone', 'dept', 'designation', 'company', 'empType', 'joinDate', 'timings', 'status', 'exitDate'];
const EMP_STATUS = ['active', 'on-leave', 'resigned', 'terminated'];
const profile = (x) => {
  const p = {};
  for (const k of HR_PROFILE) if (k in x) p[k] = x[k] == null ? '' : str(String(x[k]));
  if ('status' in p && !EMP_STATUS.includes(p.status)) p.status = 'active';
  if (p.dept === '') p.dept = null;
  return p;
};
const REG = { PENDING: 'Pending', DONE: ['Approved', 'Rejected'] };
const cleanDoc = (d) => ({ id: str(d.id, 80), empId: str(d.empId, 40), type: str(d.type, 60), title: str(d.title), file: cleanFile(d.file), by: str(d.by, 40), at: str(d.at, 40) });
const cleanReview = (r) => ({ id: str(r.id, 80), empId: str(r.empId, 40), period: str(r.period, 40), rating: Math.min(10, Math.max(1, Math.round(+r.rating) || 1)), comments: str(r.comments, 2000), by: str(r.by, 40), at: str(r.at, 40) });
const cleanReg = (r) => ({ id: str(r.id, 80), empId: str(r.empId, 40), date: str(r.date, 10), reason: str(r.reason, 500), proof: cleanFile(r.proof), status: REG.PENDING, at: str(r.at, 40) });
// Leaders (admin/principal/dean) may change anything; a password only changes when admin sets a
// non-blank one. Everyone else: their own leave applications/cancellations, a HOD's recommend/reject
// on their department's pending leaves, read-marks on their own notifications, and one notification to each person
// concerned by a leave or regularization accepted in the same change-set. Anything else in it is ignored.
// ownLeaves: the applicant's other leaves, for the CL monthly cap (loadForWrite only fetches the rows being written).
function apply(stored, changes, me, ownLeaves = []) {
  const db = { ...stored };
  const leader = LEADERS.includes(me.role);
  const hr = me.role === 'hr';
  const staffIds = new Set(stored.users.filter(isStaffUser).map((u) => u.empId));
  const deptOf = new Map(stored.users.map((u) => [u.empId, u.dept]));
  const mayTell = []; // who this change-set may notify, one entry per notification (never for a student: they have none to send)
  const idsOf = (...roles) => stored.users.filter((u) => roles.includes(u.role)).map((u) => u.empId);
  const approvers = (dept) => [...stored.users.filter((u) => u.role === 'hod' && dept && u.dept === dept).map((u) => u.empId), ...idsOf('principal')];
  for (const [coll, key] of Object.entries(KEY)) {
    const c = changes[coll];
    if (!c || typeof c !== 'object') continue;
    const map = new Map((stored[coll] || []).map((x) => [key(x), x]));
    for (const x of Array.isArray(c.put) ? c.put : []) {
      if (!x || typeof x !== 'object' || key(x) == null) continue;
      const k = key(x), s = map.get(k);
      if (leader) {
        if (coll === 'documents') map.set(k, { ...x, file: cleanFile(x.file) });
        else if (coll === 'regularizations') map.set(k, { ...x, proof: cleanFile(x.proof) });
        else if (coll !== 'users') map.set(k, x);
        else map.set(k, { ...x, personal: s?.personal, password: me.role === 'admin' && typeof x.password === 'string' && x.password ? x.password : undefined }); // hashed by store.save, never kept
      } else if (hr && coll === 'users') {
        if (s) { if (isStaffUser(s) && s.role !== 'hr') map.set(k, { ...s, ...profile(x) }); }
        // New employee: always a plain staff (faculty) login; the code must be free as an id and as a username.
        else if (/^[A-Z0-9-]{2,}$/.test(k) && typeof x.username === 'string' && x.username &&
                 !stored.users.some((u) => [String(u.username).toLowerCase(), String(u.empId).toLowerCase()].includes(x.username.toLowerCase()))) {
          map.set(k, { ...profile(x), empId: k, username: str(x.username, 60).toLowerCase(), password: typeof x.password === 'string' && x.password ? x.password : k,
            role: 'faculty', status: EMP_STATUS.includes(x.status) ? x.status : 'active', reportsTo: str(x.reportsTo) || 'HR' });
        }
      } else if (hr && coll === 'attendance') {
        if (staffIds.has(x.empId) && /^\d{4}-\d{2}-\d{2}$/.test(x.date) && ['P', 'A', 'L', 'HD', 'OD'].includes(x.status)) {
          map.set(k, { ...(s || { empId: x.empId, date: x.date, inTime: '', outTime: '' }), status: x.status, ...(x.regularized ? { regularized: str(x.regularized, 80) } : {}) });
        }
      } else if (hr && coll === 'announcements') {
        if (!s && x.by === me.empId && typeof x.title === 'string') map.set(k, x);
      } else if (hr && coll === 'reviews') {
        if (staffIds.has(x.empId)) map.set(k, cleanReview(x));
      } else if (hr && coll === 'documents') {
        if (staffIds.has(x.empId)) map.set(k, cleanDoc(x));
      } else if (hr && coll === 'regularizations') {
        if (s && s.status === REG.PENDING && REG.DONE.includes(x.status)) { map.set(k, { ...s, status: x.status, actedBy: me.empId, actedAt: new Date().toISOString(), remark: str(x.remark, 300) }); mayTell.push(s.empId); }
      } else if (coll === 'regularizations') {
        // Staff: a new request for themselves, with an uploaded proof.
        if (!s && x.empId === me.empId && x.status === REG.PENDING && cleanFile(x.proof)) { map.set(k, cleanReg(x)); mayTell.push(...idsOf('hr')); }
      } else if (coll === 'leaves') {
        if (!s) {
          // Class cover (lib/erp.js leaves.apply): a faculty member names a current faculty/HOD colleague of their department.
          const cover = me.role === 'faculty' ? stored.users.filter((u) => u.empId !== me.empId && me.dept && u.dept === me.dept && ['faculty', 'hod'].includes(u.role) && !FORMER.includes(u.status)) : [];
          const sub = cover.some((u) => u.empId === x.substitute) ? x.substitute : '';
          // CL: monthly cap, 2 for doctors and 1 for others (lib/leaveRules.js), counting requests already accepted in this change-set.
          const clOk = x.type !== 'CL' || Number(x.days) <= clMonthLeft([...ownLeaves.filter((l) => !map.has(l.id)), ...map.values()], me, x.from);
          if (x.empId === me.empId && PENDING.includes(x.status) && (sub || !cover.length) && clOk) { map.set(k, { ...x, substitute: sub, coverNote: str(x.coverNote), history: [] }); mayTell.push(...approvers(me.dept), sub); }
        }
        else if (s.empId === me.empId && PENDING.includes(s.status) && x.status === 'Cancelled') { map.set(k, { ...s, status: x.status, history: x.history }); mayTell.push(...approvers(me.dept), s.substitute); }
        else if (me.role === 'hod' && s.empId !== me.empId && deptOf.get(s.empId) === me.dept &&
                 s.status === 'Pending HOD' && ['Pending Principal', 'Rejected'].includes(x.status)) { map.set(k, { ...s, status: x.status, history: x.history }); mayTell.push(s.empId, ...idsOf('principal')); }
      } else if (coll === 'notifications') {
        // ponytail: the wording still comes from the sender's browser, so staff could reword the notice about their own
        // request. Write it here if that is ever abused.
        if (s) { if (s.to === me.empId && x.read) map.set(k, { ...s, read: true }); }
        else if (typeof x.to === 'string' && typeof x.text === 'string') {
          const { id, to, text, sub, link, priority, at } = x, own = to === me.empId && String(id).startsWith('NA-'), i = me.role === 'student' ? -1 : mayTell.indexOf(to);
          if (!own && i < 0) continue;
          if (!own) mayTell.splice(i, 1);
          map.set(k, { id, to, text: text.slice(0, 300), sub, link, priority, at, read: to === me.empId && x.read === true }); // a read mark for a notice (notifications.for in lib/erp.js)
        }
      }
    }
    if (leader && Array.isArray(c.del)) for (const k of c.del) map.delete(k);
    else if (hr && ['reviews', 'documents'].includes(coll) && Array.isArray(c.del)) for (const k of c.del) map.delete(k);
    else if (hr && coll === 'announcements' && Array.isArray(c.del)) for (const k of c.del) { if (map.get(k)?.by === me.empId) map.delete(k); }
    db[coll] = [...map.values()];
  }
  if (leader && typeof changes.institution === 'string') db.institution = changes.institution;
  return db;
}

// The JSON body, read only up to `max` bytes, so a huge request can't fill the server's memory.
const SMALL = 1e4, LARGE = 25e6; // LARGE: a 10 MB file is 13.4 MB as base64
async function body(req, max = SMALL) {
  const tooBig = () => new UserError('That is too much data to send at once.', 413);
  if (Number(req.headers.get('content-length')) > max) throw tooBig();
  const parts = []; let n = 0;
  for await (const part of req.body || []) { if ((n += part.length) > max) throw tooBig(); parts.push(part); }
  try { return JSON.parse(Buffer.concat(parts).toString()) ?? {}; } catch { return {}; }
}

async function handle(req, op) {
  if (op === 'login' && req.method === 'POST') {
    const ip = ipOf(req);
    if (throttled(ip)) return json(429, { ok: false, error: 'Too many attempts. Try again in 15 minutes.' });
    const { username, password, next } = await body(req);
    const q = String(username || '').trim().toLowerCase();
    await ensureRoster();
    const u = typeof password === 'string' && password && await findLogin(q, password);
    if (!u) { miss(ip); return json(401, { ok: false, error: 'Invalid username or password. Please try again.' }); }
    if (FORMER.includes(u.status)) return json(403, { ok: false, error: 'This account is no longer active. Please contact HR.' });
    if (u.mustChange) {
      if (next === undefined) return json(403, { ok: false, mustChange: true, error: 'Set a new password to continue.' });
      const problem = passwordProblem(next, password);
      if (problem) return json(400, { ok: false, mustChange: true, error: problem });
      await setPassword(u.empId, next);
    }
    fails.delete(ip);
    return json(200, { ok: true, me: u.empId }, { 'Set-Cookie': cookie(token(u.empId), TTL) });
  }
  if (op === 'logout') return json(200, { ok: true }, { 'Set-Cookie': cookie('', 0) });

  // The eSSL server's sync script: a shared key instead of a session.
  if (op === 'punches' && req.method === 'POST') {
    const key = process.env.PUNCH_SYNC_KEY || '';
    if (key.length < 32) return json(503, { ok: false, error: 'Punch sync is not set up on this server' });
    if (!sameText(req.headers.get('authorization') || '', `Bearer ${key}`)) return json(401, { ok: false, error: 'Wrong sync key' });
    const { rows, devices } = await body(req, 1e6);
    if (!Array.isArray(rows) || rows.length > MAX_ROWS) return json(400, { ok: false, error: `Send { rows: [...] } with at most ${MAX_ROWS} rows` });
    if (devices?.length > MAX_DEVICES) return json(400, { ok: false, error: `At most ${MAX_DEVICES} devices` });
    const clean = cleanPunches(rows);
    return json(200, { ok: true, rejected: clean.rejected, ...(await addPunches(clean.rows, cleanDevices(devices))) });
  }

  const empId = session(req);
  const signedOut = () => json(401, { ok: false, error: 'Not signed in' }, { 'Set-Cookie': cookie('', 0) });
  if (!empId) return signedOut();
  // A signed-in user (not former staff) or nothing; used by every endpoint below.
  const actorIn = (db) => { const u = byEmp(db, empId); return u && !FORMER.includes(u.status) ? u : null; };
  const who = async () => { const u = await getUser(empId); return u && !FORMER.includes(u.status) ? u : null; };

  if (op === 'db' && req.method === 'GET') {
    const since = new URL(req.url).searchParams.get('since');
    if (since) {
      if (sameVer(await version(), since)) return json(200, { ok: true, same: true });
    }
    const me = await who();
    if (!me) return signedOut();
    await ensureRoster();
    const { db, ver } = await loadView(me);
    return json(200, { ok: true, db: view(db, me), me: empId, ver });
  }

  if (op === 'pdf' && req.method === 'GET') {
    const id = new URL(req.url).searchParams.get('id') || '';
    const me = await who();
    const a = me && await getById('announcements', id);
    if (!a || !a.pdf || !visibleTo(a, me)) return json(404, { ok: false, error: 'Not found' });
    const r = await storage(pdfPath(id));
    if (!r.ok) return json(404, { ok: false, error: 'Not found' });
    const name = String(a.pdf.name || 'attachment.pdf').replace(/[^\w.\- ]+/g, '_');
    return new Response(r.body, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
  }

  if (op === 'file' && req.method === 'GET') {
    const q = new URL(req.url).searchParams, kind = HR_KINDS[q.get('kind')], id = q.get('id') || '';
    const me = await who();
    if (!me) return signedOut();
    const item = kind && await getById(kind.coll, id);
    const allowed = item && (ID_DOCS.includes(item.type) ? ['hr', 'admin'].includes(me.role) : LEADERS.includes(me.role) || me.role === 'hr' || item.empId === me.empId);
    const f = allowed && item[kind.field];
    if (!f?.url) return json(404, { ok: false, error: 'Not found' });
    const r = await storage(hrPath(q.get('kind'), id));
    if (!r.ok) return json(404, { ok: false, error: 'Not found' });
    const name = String(f.name || 'file').replace(/[^\w.\- ]+/g, '_');
    return new Response(r.body, { headers: { 'Content-Type': f.type || 'application/octet-stream', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
  }

  // GET /api/timetable -> the signed-in student's weekly pattern (their batch + practical section), bell
  // schedule, academic calendar and one-off changes. Read-only; resolved per date in the browser (lib/timetable.js).
  if (op === 'timetable' && req.method === 'GET') {
    const [one, taught] = await Promise.all([getUserAndTimetable(empId), getTaught(empId)]); // side by side; `one` is null until db/010 is run
    const me = one ? (one.me && !FORMER.includes(one.me.status) ? one.me : null) : await who();
    if (!me) return signedOut();
    if (me.role !== 'student') return json(403, { ok: false, error: 'The timetable is available to students.' });
    return json(200, { ok: true, taught, ...(one ? one.tt : await getTimetable(empId)) });
  }

  // GET /api/teaching -> the signed-in staff member's classes, and their department's (faculty, HOD, Principal, Dean)
  if (op === 'teaching' && req.method === 'GET') {
    const me = await who();
    if (!me) return signedOut();
    if (!TEACHING_ROLES.includes(me.role)) return json(403, { ok: false, error: 'The faculty timetable is for teaching staff.' });
    return json(200, { ok: true, ...(await getTeaching(empId)) });
  }

  // Learning resources: faculty upload and delete their own; students read their class's.
  if (op === 'resources') {
    const me = await who();
    if (!me) return signedOut();
    if (!['faculty', 'student'].includes(me.role)) return json(403, { ok: false, error: 'Learning resources are for faculty and students.' });
    if (req.method === 'GET') {
      const r = await loadResources(empId);
      return json(200, { ok: true, ready: !!r, items: [], batches: [], subjects: [], ...r });
    }
    if (me.role !== 'faculty') return json(403, { ok: false, error: 'Only faculty can upload or delete learning resources.' });
    if (req.method === 'DELETE') {
      const id = new URL(req.url).searchParams.get('id') || '';
      if (!(await deleteResource(id, empId))) return json(404, { ok: false, error: 'Not found' });
      await storage(lrPath(id), { method: 'DELETE' });
      return json(200, { ok: true });
    }
    if (req.method === 'POST') {
      const { row, bytes, error } = checkResource(await body(req, LARGE));
      if (error) return json(400, { ok: false, error });
      const id = crypto.randomUUID();
      if (bytes) await putObject(LR_BUCKET, lrPath(id), bytes, row.file.type);
      if (!(await addResource({ ...row, id, emp: empId }))) {
        if (bytes) await storage(lrPath(id), { method: 'DELETE' });
        return json(400, { ok: false, error: 'Unknown subject or class' });
      }
      return json(200, { ok: true });
    }
  }

  // GET /api/resource-file?id=<resource id> -> its file, for whoever may see the resource
  if (op === 'resource-file' && req.method === 'GET') {
    const id = new URL(req.url).searchParams.get('id') || '';
    if (!(await who())) return signedOut();
    const f = id && (await loadResources(empId, id))?.items[0]?.file;
    const r = f && await storage(lrPath(id));
    if (!r?.ok) return json(404, { ok: false, error: 'Not found' });
    const name = String(f.name).replace(/[^\w.\- ]+/g, '_');
    const show = f.type === 'application/pdf' || f.type.startsWith('image/') ? 'inline' : 'attachment';
    return new Response(r.body, { headers: { 'Content-Type': f.type, 'Content-Disposition': `${show}; filename="${name}"`, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
  }

  if (op === 'active-users' && req.method === 'GET') {
    const me = await who();
    if (!me) return signedOut();
    const seesAll = USAGE_VIEWERS.includes(me.role), coordinates = COORDINATOR_ROLES.includes(me.role);
    const coordinators = seesAll || coordinates ? (await loadCoordinators()).rows : [];
    const mine = coordinates ? coordinators.filter((c) => c.emp_id === me.empId) : [];
    if (!seesAll && !mine.length) return json(403, { ok: false, error: 'Only the Admin, the Principal and class coordinators can open this report.' });
    const q = Object.fromEntries(new URL(req.url).searchParams);
    if (!['students', 'faculty'].includes(q.who)) return json(400, { ok: false, error: 'who must be students or faculty' });
    if (!seesAll && q.who !== 'students') return json(403, { ok: false, error: 'Coordinators can see their own students only.' });
    if (q.level && !LEVELS.some((l) => l.id === q.level)) return json(400, { ok: false, error: 'Unknown usage level' });
    const { people, start, today } = await loadUsage(q.who);
    const report = usageReport(seesAll ? people : studentsOf(people, mine), start, today, { ...q, all: q.all === '1' });
    if (q.who === 'students') report.rows = report.rows.map((r) => ({ ...r, coordinator: coordinatorFor(coordinators, r.batch, r.section)?.name || '' }));
    return json(200, { ok: true, ...report });
  }

  if (op === 'punches' && req.method === 'GET') {
    const me = await who();
    if (!me) return signedOut();
    if (!PUNCH_VIEWERS.includes(me.role)) return json(403, { ok: false, error: 'Only HR and the Admin can see biometric punches.' });
    const q = Object.fromEntries(new URL(req.url).searchParams), isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
    if (!isDay(q.from) || !isDay(q.to) || q.to < q.from) return json(400, { ok: false, error: 'Choose a valid date range' });
    const page = Math.min(1e5, Math.max(1, parseInt(q.page, 10) || 1));
    const r = await listPunches({ from: q.from, to: q.to, q: str(q.q, 80).trim(), unmatched: q.unmatched === '1', limit: PUNCH_PAGE, offset: (page - 1) * PUNCH_PAGE });
    return json(200, { ok: true, ...r, page, pages: Math.max(1, Math.ceil(r.total / PUNCH_PAGE)) });
  }

  if (op === 'coordinators' && req.method === 'GET') {
    const me = await who();
    if (!me) return signedOut();
    if (me.role === 'student') return json(200, { ok: true, coordinator: (await coordinatorOf(me))?.name || null });
    const { classes, rows } = await loadCoordinators();
    if (USAGE_VIEWERS.includes(me.role)) return json(200, { ok: true, classes, coordinators: rows });
    const nameOf = new Map(classes.map((c) => [c.batch, c.name]));
    const mine = COORDINATOR_ROLES.includes(me.role) ? rows.filter((c) => c.emp_id === me.empId) : [];
    return json(200, { ok: true, mine: mine.map((c) => `${nameOf.get(c.batch_id) || c.batch_id}${c.section ? ` · Section ${c.section}` : ''}`) });
  }
  if (op === 'coordinators' && req.method === 'PUT') {
    const me = await who();
    if (!me) return signedOut();
    if (me.role !== 'admin') return json(403, { ok: false, error: 'Only the Admin can choose class coordinators.' });
    const { batch, section, empId: pick } = await body(req);
    const cls = (await loadCoordinators()).classes.find((c) => c.batch === batch);
    if (!cls || (section !== '' && !cls.sections.includes(section))) return json(400, { ok: false, error: 'Unknown class or section' });
    if (pick !== null && typeof pick !== 'string') return json(400, { ok: false, error: 'empId must be an employee ID or null' });
    if (!(await setCoordinator(batch, section, pick, me.empId))) return json(400, { ok: false, error: 'Choose a current faculty member or HOD.' });
    return json(200, { ok: true });
  }

  if (op === 'password' && req.method === 'POST') {
    const { current, next } = await body(req);
    const problem = passwordProblem(next, current);
    if (problem) return json(400, { ok: false, error: problem });
    if (!(await who())) return signedOut();
    if (typeof current !== 'string' || !(await checkPassword(empId, current))) return json(400, { ok: false, error: 'Current password is incorrect' });
    await setPassword(empId, next);
    return json(200, { ok: true });
  }

  // A student's own personal details. Kept in users.extra, so no new column is needed.
  if (op === 'personal' && req.method === 'POST') {
    const { gender, dob } = await body(req), problem = personalProblem({ gender, dob });
    if (problem) return json(400, { ok: false, error: problem });
    for (let i = 0; i < 5; i++) {
      const cur = await loadForWrite({ users: { put: [{ empId }] } }), me = actorIn(cur.db);
      if (!me) return signedOut();
      if (me.role !== 'student') return json(403, { ok: false, error: 'Personal details are for students.' });
      const personal = { gender, dob, at: new Date().toISOString() };
      if (await save({ ...cur.db, users: cur.db.users.map((u) => (u === me ? { ...u, personal } : u)) }, cur.ver, cur.db)) return json(200, { ok: true, personal });
    }
    return json(409, { ok: false, error: 'The server is busy, please try again.' });
  }

  if (op === 'db' && (req.method === 'PUT' || req.method === 'POST')) {
    const { changes, ver: clientVer } = await body(req, LARGE);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return json(400, { ok: false, error: 'Request body must be { changes, ver }' });
    await ensureRoster();
    let cur = await loadForWrite(changes);
    const actor = actorIn(cur.db);
    if (!actor) return signedOut();
    // New HR files go to Storage first: documents from HR/leaders, a regularization proof from its owner.
    const canUpload = { doc: () => actor.role === 'hr' || LEADERS.includes(actor.role), reg: (x) => x.empId === actor.empId };
    for (const [kind, { coll, field }] of Object.entries(HR_KINDS)) {
      for (const x of Array.isArray(changes[coll]?.put) ? changes[coll].put : []) {
        if (typeof x?.[field]?.dataUrl !== 'string' || typeof x.id !== 'string') continue;
        if (canUpload[kind](x) && !(cur.db[coll] || []).some((y) => y.id === x.id)) x[field] = await uploadHrFile(kind, x.id, x[field]);
        else x[field] = null;
      }
    }
    // New PDFs go to Storage first; the state keeps only name/size + a link.
    for (const a of Array.isArray(changes.announcements?.put) ? changes.announcements.put : []) {
      if ((LEADERS.includes(actor.role) || actor.role === 'hr') && typeof a?.pdf?.dataUrl === 'string' && typeof a.id === 'string') {
        const size = await uploadPdf(a.id, a.pdf.dataUrl);
        a.pdf = { name: String(a.pdf.name || 'attachment.pdf'), size, url: `/api/pdf?id=${encodeURIComponent(a.id)}` };
      }
    }
    const newCl = (Array.isArray(changes.leaves?.put) ? changes.leaves.put : []).some((x) => x?.type === 'CL' && x.empId === actor.empId);
    // The write load has only id/role/department; the CL cap also needs company and designation.
    const applicant = newCl ? await getUser(actor.empId) : null;
    const ownLeaves = newCl && !LEADERS.includes(actor.role) ? (await loadView(actor)).db.leaves.filter((l) => l.empId === actor.empId) : [];
    for (let i = 0; i < 5; i++) {
      const me = actorIn(cur.db);
      if (!me) return signedOut();
      const ver = await save(apply(cur.db, changes, { ...applicant, ...me }, ownLeaves), cur.ver, cur.db);
      if (ver) return json(200, { ok: true, ver, behind: !sameVer(cur.ver, clientVer) });
      cur = await loadForWrite(changes);
    }
    return json(409, { ok: false, error: 'The server is busy, please try again.' });
  }
  return json(404, { ok: false, error: 'Not found' });
}

async function route(req, { params }) {
  try { return await handle(req, (await params).op); }
  catch (e) {
    if (e instanceof UserError) return json(e.status, { ok: false, error: e.message });
    console.error('api:', e); // the details (database messages, settings) are for the server log only
    return json(500, { ok: false, error: 'Something went wrong on the server. Please try again.' });
  }
}
export { route as GET, route as PUT, route as POST, route as DELETE };
