/* CampusHub AIMS — data + business-logic layer.
 *
 * React/Next data layer:
 *   - everything comes from the server; this file goes to every visitor, so it holds no accounts or records
 *   - the DB loads ASYNchronously (fetch) instead of a synchronous XHR; call
 *     ERP.ready() once and await it before reading data (the ErpProvider does this)
 *   - save() notifies subscribers so React can re-render (ERP.subscribe)
 *   - auth has no navigation side-effects; homeFor() returns a route path and
 *     route-guarding lives in a React hook (useRequireRole)
 *
 * Backend contract is UNCHANGED: GET /api/db -> { ok, db }, PUT /api/db <- { db }.
 */
import { DEPARTMENTS } from './departments';
import { clMonthLeft, clMonthLimit, clPerYear } from './leaveRules';

const OLD_KEY = 'arundhati-erp-db-v1'; // where the removed offline mode kept its copy; load() clears it

const INSTITUTION = 'Arundhati Medical College & Hospital';

const LEAVE_TYPES = [
  { code: 'CL', name: 'Casual Leave', quota: 24 },
  { code: 'AL', name: 'Academic Leave', quota: 8 },
  { code: 'CCL', name: 'Compensatory Casual Leave', quota: null },
  { code: 'OD', name: 'On Duty', quota: null },
  { code: 'LOP', name: 'Loss of Pay', quota: null },
];

const STATUS = {
  P: { label: 'Present', tone: 'ok' },
  A: { label: 'Absent', tone: 'bad' },
  L: { label: 'On Leave', tone: 'warn' },
  HD: { label: 'Half Day', tone: 'info' },
  OD: { label: 'On Duty', tone: 'accent' },
};

const LEAVE_STATE = {
  PENDING_HOD: 'Pending HOD',
  PENDING_PRINCIPAL: 'Pending Principal',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
};

// ---------- helpers ----------
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const uid = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const isSunday = (s) => parseISO(s).getDay() === 0;

function daysBetween(from, to) {
  const out = [];
  for (let d = parseISO(from); d <= parseISO(to); d.setDate(d.getDate() + 1)) out.push(iso(d));
  return out;
}
const workingDays = (from, to) => daysBetween(from, to).filter((d) => !isSunday(d));

const DB_VERSION = 6;

// MBBS annual tuition fee per admission category (₹ per academic year).
const FEE_BY_CATEGORY = { A: 60000, B: 1155000, C: 2300000 };
// Academic year label for a date; the AY rolls over in June.
function academicYearOf(d = new Date()) {
  const y = d.getFullYear();
  return d.getMonth() >= 5 ? `${y}-${String((y + 1) % 100).padStart(2, '0')}` : `${y - 1}-${String(y % 100).padStart(2, '0')}`;
}
const CURRENT_AY = academicYearOf();

// ---------- persistence ----------
// `base` is the state as last synced with the server. A save sends only diff(base, db),
// which the server applies on top of the LATEST state (app/api/[op]/route.js), so two people editing
// at once don't overwrite each other. The view refreshes every 30 s and when the tab regains focus.
const API = (typeof window !== 'undefined' && window.ERP_API_URL) || '/api/db';
let db = null;
let me = null;   // empId of the signed-in user (from the session cookie)
let base = null; // last state known to the server
let ver = null;  // its version
let gen = 0;     // bumped on sign-in/out, so a reply for an older session is ignored
let loadPromise = null;
let putInFlight = false, putTimer = null;

const listeners = new Set();
const emit = () => { listeners.forEach((fn) => { try { fn(); } catch (e) {} }); };
function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// -> { db, me, ver } (or { same:true }) when signed in, null when signed out or the server can't be reached.
async function serverGet(since) {
  try {
    const res = await fetch(since ? `${API}?since=${encodeURIComponent(since)}` : API, { cache: 'no-store' });
    const j = res.ok && await res.json();
    return j && j.ok ? j : null;
  } catch (e) { return null; }
}
// Signed out: nothing is loaded until /api/login succeeds.
const COLLECTIONS = ['users', 'attendance', 'leaves', 'announcements', 'notifications', 'uploads', 'feePayments', 'reviews', 'documents', 'regularizations'];
// Older stored states lack the newer collections (HR: reviews, documents, regularizations).
const withCollections = (d) => { COLLECTIONS.forEach((k) => { if (!Array.isArray(d[k])) d[k] = []; }); return d; };
const emptyDb = () => withCollections({ version: DB_VERSION, institution: INSTITUTION });
function adopt(remote) {
  db = remote.db && remote.db.version === DB_VERSION ? withCollections(remote.db) : emptyDb();
  base = structuredClone(db); ver = remote.ver; me = remote.me; gen++;
}

// Same keys as the server's KEY table.
const SYNC_KEYS = {
  users: (u) => u.empId, attendance: (r) => `${r.empId}|${r.date}`, leaves: (l) => l.id, announcements: (a) => a.id,
  notifications: (n) => n.id, uploads: (u) => u.id, feePayments: (f) => f.id,
  reviews: (r) => r.id, documents: (d) => d.id, regularizations: (r) => r.id,
};
// What changed from a to b: { coll: { put:[items], del:[keys] }, institution? }, or null when nothing did.
function diff(a, b) {
  const out = {};
  for (const [coll, key] of Object.entries(SYNC_KEYS)) {
    const before = new Map((a[coll] || []).map((x) => [key(x), JSON.stringify(x)]));
    const put = (b[coll] || []).filter((x) => before.get(key(x)) !== JSON.stringify(x));
    const now = new Set((b[coll] || []).map(key));
    const del = [...before.keys()].filter((k) => !now.has(k));
    if (put.length || del.length) out[coll] = { put, del };
  }
  if (a.institution !== b.institution) out.institution = b.institution;
  return Object.keys(out).length ? out : null;
}
const pending = () => putInFlight || (base && db && diff(base, db));

// Send local changes (coalesced: one request at a time, retried on failure).
function flush() {
  clearTimeout(putTimer);
  if (putInFlight || !base) return;
  const snap = structuredClone(db);
  const changes = diff(base, snap);
  if (!changes) return;
  putInFlight = true;
  let retry = false;
  const g = gen;
  fetch(API, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes, ver }) })
    .then(async (r) => {
      if (g !== gen) return;
      if (r.status === 401) { me = null; db = emptyDb(); base = null; emit(); return; } // session expired
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { retry = r.status >= 500 || r.status === 409; return; }
      base = snap; ver = j.ver;
      if (j.behind) refresh(true);
    })
    .catch(() => { retry = true; })
    .finally(() => { putInFlight = false; putTimer = setTimeout(flush, retry ? 3000 : 0); });
}
// Pull others' changes; skipped while local changes are unsent (they'd be lost).
async function refresh(force) {
  if (!me || pending()) return;
  const remote = await serverGet(force ? null : ver);
  if (!remote || remote.same || pending()) return;
  adopt(remote); emit();
}

async function load() {
  try { localStorage.removeItem(OLD_KEY); } catch (e) {} // nothing is kept in the browser
  const remote = await serverGet();
  if (remote) adopt(remote); else db = emptyDb();
  return db;
}

// Call once; awaited by the ErpProvider before the app renders.
function ready() { if (!loadPromise) loadPromise = load(); return loadPromise; }
const isReady = () => db !== null;

function save() { flush(); emit(); }

// Alerts on this device (browser notifications); the switch is in the profile panel and the bell.
const ALERTS_KEY = 'arundhati-alerts';
const alertsOn = () => { try { return localStorage.getItem(ALERTS_KEY) === 'on' && Notification.permission === 'granted'; } catch (e) { return false; } };
async function setAlerts(on) { // resolves to whether they are on now
  try {
    if (on && await Notification.requestPermission() === 'granted') localStorage.setItem(ALERTS_KEY, 'on');
    else localStorage.removeItem(ALERTS_KEY);
  } catch (e) {}
  return alertsOn();
}

if (typeof window !== 'undefined') {
  setInterval(() => { if (document.visibilityState === 'visible' || alertsOn()) refresh(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  window.addEventListener('pagehide', () => {
    const changes = base && diff(base, db);
    if (changes) { try { navigator.sendBeacon?.(API, new Blob([JSON.stringify({ changes, ver })], { type: 'application/json' })); } catch (e) {} }
  });
}

// ---------- users ----------
const users = {
  all: () => db.users,
  byEmp: (empId) => db.users.find((u) => u.empId === empId),
  byDept: (dept) => db.users.filter((u) => u.dept === dept),
  staff: () => db.users.filter((u) => u.role !== 'admin' && u.role !== 'student'),
  students: () => db.users.filter((u) => u.role === 'student'),
  byRoll: (roll) => db.users.find((u) => u.role === 'student' && u.rollNo === roll),
  hodOf: (dept) => db.users.find((u) => u.role === 'hod' && u.dept === dept),
  // Colleagues who can take someone's classes while they are on leave: faculty and the HOD of the same department.
  coverCandidates(empId) {
    const me = users.byEmp(empId);
    if (!me || !me.dept) return [];
    return db.users.filter((u) => u.empId !== empId && u.dept === me.dept && ['faculty', 'hod'].includes(u.role) && !FORMER_STATUSES.includes(u.status))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
  add(u) {
    if (db.users.some((x) => x.empId === u.empId)) throw new Error(`Employee ID ${u.empId} already exists`);
    if (db.users.some((x) => x.username === u.username)) throw new Error(`Username ${u.username} already taken`);
    db.users.push({ joinDate: today(), phone: '', ...u }); save();
  },
  update(empId, patch) { Object.assign(users.byEmp(empId), patch); save(); },
  remove(empId) { db.users = db.users.filter((u) => u.empId !== empId); save(); },
};

// ---------- auth (no navigation side-effects) ----------
const HOME = { admin: '/admin', principal: '/principal', dean: '/dean', hod: '/hod', faculty: '/faculty', student: '/student', hr: '/hr' };
// Former staff (HR status) can no longer sign in; the server enforces the same rule.
const FORMER_STATUSES = ['resigned', 'terminated'];
const post = (path, data) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}) })
  .then((r) => r.json().catch(() => ({ ok: false, error: `Server error (${r.status})` })), () => ({ ok: false, error: 'Could not reach the server. Check your internet connection and try again.' }));
const auth = {
  // Resolves to the user; throws with a message to show on failure.
  // next: the new password, when the server answered mustChange (default or temporary password).
  async login(username, password, next) {
    const j = await post('/api/login', { username, password, next });
    if (!j.ok) throw Object.assign(new Error(j.error || 'Invalid username or password. Please try again.'), { mustChange: !!j.mustChange });
    const remote = await serverGet();
    if (!remote) throw new Error('Signed in, but the data could not be loaded. Please try again.');
    personal.ask();
    adopt(remote); emit();
    return users.byEmp(me);
  },
  current: () => users.byEmp(me),
  logout() {
    me = null;
    flush(); gen++; post('/api/logout'); db = emptyDb(); base = null; emit();
  },
  // Resolves to null on success, else an error message.
  async changePassword(current, next) {
    const j = await post('/api/password', { current, next });
    return j.ok ? null : j.error || 'Could not change password';
  },
  homeFor: (role) => HOME[role] || '/',
};

// ---------- a student's own personal details (optional; components/PersonalDetails.jsx) ----------
const SKIP_KEY = 'arundhati-personal-skip'; // closed without filling: not asked again until the next sign-in
const personal = {
  skipped: () => { try { return sessionStorage.getItem(SKIP_KEY) === '1'; } catch (e) { return false; } },
  skip() { try { sessionStorage.setItem(SKIP_KEY, '1'); } catch (e) {} },
  ask() { try { sessionStorage.removeItem(SKIP_KEY); } catch (e) {} },
  // Resolves to null on success, else an error message.
  async save(details) {
    const j = await post('/api/personal', details);
    if (!j.ok) return j.error || 'Could not save your details';
    for (const d of [db, base]) { const u = d?.users.find((x) => x.empId === me); if (u) u.personal = { ...j.personal }; } // both, so it isn't sent again as a change
    emit();
    return null;
  },
};

// ---------- attendance ----------
const attendance = {
  all: () => db.attendance,
  forEmp(empId, from, to) {
    return db.attendance.filter((r) => r.empId === empId && (!from || r.date >= from) && (!to || r.date <= to))
      .sort((a, b) => a.date.localeCompare(b.date));
  },
  forDate: (date) => db.attendance.filter((r) => r.date === date),
  latestDate: () => db.attendance.reduce((m, r) => (r.date > m ? r.date : m), ''),
  summarize(rows) {
    const c = { P: 0, A: 0, L: 0, HD: 0, OD: 0, total: rows.length };
    rows.forEach((r) => { c[r.status] = (c[r.status] || 0) + 1; });
    const base = c.total - c.L;
    c.percent = base ? Math.round(((c.P + c.OD + 0.5 * c.HD) / base) * 1000) / 10 : 0;
    return c;
  },
  summaryFor(empId, from, to) { return attendance.summarize(attendance.forEmp(empId, from, to)); },
  deptSummary(dept, from, to) {
    const ids = new Set(users.byDept(dept).map((u) => u.empId));
    return attendance.summarize(db.attendance.filter((r) => ids.has(r.empId) && (!from || r.date >= from) && (!to || r.date <= to)));
  },
  importRows(rows, fileName, uploadedBy) {
    const id = uid('UP');
    const key = (r) => `${r.empId}|${r.date}`;
    const incoming = new Map(rows.map((r) => [key(r), { ...r, uploadId: id }]));
    let replaced = 0;
    db.attendance = db.attendance.filter((r) => { if (incoming.has(key(r))) { replaced++; return false; } return true; });
    db.attendance.push(...incoming.values());
    const dates = rows.map((r) => r.date).sort();
    const up = { id, fileName, uploadedBy, at: new Date().toISOString(), rows: incoming.size, replaced, from: dates[0], to: dates[dates.length - 1] };
    db.uploads.unshift(up);
    new Set(rows.map((r) => r.empId)).forEach((e) => notify(e, `Attendance updated for ${fmt.date(up.from)} – ${fmt.date(up.to)}`, ['faculty', 'student'].includes(users.byEmp(e)?.role) ? { link: '#attendance' } : {}));
    save();
    return up;
  },
  // Newest first. The server returns uploads in no particular order, so the list must be sorted here.
  uploads: () => [...db.uploads].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)),
  deleteUpload(id) {
    db.attendance = db.attendance.filter((r) => r.uploadId !== id);
    db.uploads = db.uploads.filter((u) => u.id !== id);
    save();
  },
  validate(rawRows) {
    const pick = (o, names) => {
      const k = Object.keys(o).find((h) => names.includes(h.toString().trim().toLowerCase().replace(/[\s_.-]+/g, '')));
      return k === undefined ? '' : o[k];
    };
    const normDate = (v) => {
      if (v instanceof Date && !isNaN(v)) return iso(v);
      if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * 86400000)); return iso(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); }
      const s = String(v).trim();
      let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/); if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
      m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
      return null;
    };
    const normTime = (v) => {
      if (v === '' || v == null) return '';
      if (typeof v === 'number') { const mins = Math.round(v * 1440); return `${pad(Math.floor(mins / 60) % 24)}:${pad(mins % 60)}`; }
      if (v instanceof Date) return `${pad(v.getHours())}:${pad(v.getMinutes())}`;
      const m = String(v).trim().match(/^(\d{1,2}):(\d{2})/); return m ? `${pad(m[1])}:${m[2]}` : '';
    };
    const valid = [], errors = [];
    rawRows.forEach((o, i) => {
      const row = i + 2;
      const empId = String(pick(o, ['employeeid', 'empid', 'empcode', 'employeecode', 'id'])).trim().toUpperCase();
      const dateRaw = pick(o, ['date', 'attendancedate']);
      const statusRaw = String(pick(o, ['status', 'attendance', 'att'])).trim().toUpperCase();
      if (!empId && !dateRaw && !statusRaw) return;
      const status = { PRESENT: 'P', ABSENT: 'A', LEAVE: 'L', 'HALF DAY': 'HD', HALFDAY: 'HD', 'ON DUTY': 'OD', ONDUTY: 'OD' }[statusRaw] || statusRaw;
      let date = normDate(dateRaw);
      if (date && iso(parseISO(date)) !== date) date = null;
      if (!empId) return errors.push({ row, message: 'Missing Employee ID' });
      if (!users.byEmp(empId)) return errors.push({ row, message: `Unknown Employee ID "${empId}"` });
      if (!date) return errors.push({ row, message: `Invalid date "${dateRaw}"` });
      if (!STATUS[status]) return errors.push({ row, message: `Invalid status "${statusRaw}" (use P, A, L, HD, OD)` });
      valid.push({ empId, date, status, inTime: normTime(pick(o, ['intime', 'in', 'checkin', 'punchin'])), outTime: normTime(pick(o, ['outtime', 'out', 'checkout', 'punchout'])) });
    });
    return { valid, errors };
  },
  TEMPLATE_HEADERS: ['Employee ID', 'Name', 'Department', 'Date', 'Status', 'In Time', 'Out Time'],
};

// ---------- leaves ----------
function notify(to, text, extra = {}) {
  db.notifications.unshift({ id: uid('NT'), to, text, sub: extra.sub || '', link: extra.link || '', priority: extra.priority || '', at: new Date().toISOString(), read: false });
}

// Where each role sees its own leave requests.
const leaveLink = (empId) => ({ faculty: '#leaves', hod: '#myleave', dean: '#myleave' })[users.byEmp(empId)?.role] || '';

const leaves = {
  all: () => db.leaves,
  byId: (id) => db.leaves.find((l) => l.id === id),
  forEmp: (empId) => db.leaves.filter((l) => l.empId === empId).sort((a, b) => b.appliedAt.localeCompare(a.appliedAt)),
  forDept: (dept) => db.leaves.filter((l) => users.byEmp(l.empId)?.dept === dept),
  pendingFor(user) {
    if (user.role === 'hod') return db.leaves.filter((l) => l.status === LEAVE_STATE.PENDING_HOD && users.byEmp(l.empId)?.dept === user.dept);
    if (user.role === 'principal') return db.leaves.filter((l) => l.status === LEAVE_STATE.PENDING_PRINCIPAL);
    return [];
  },
  balance(empId, year = String(new Date().getFullYear())) {
    // Entitlements are per calendar year: unused CL lapses after 31 December.
    const u = users.byEmp(empId);
    return LEAVE_TYPES.map((type) => {
      const t = type.code === 'CL' ? { ...type, quota: clPerYear(u) } : type;
      const used = db.leaves.filter((l) => l.empId === empId && l.type === t.code && l.status === LEAVE_STATE.APPROVED && l.from.startsWith(year)).reduce((s, l) => s + l.days, 0);
      const pending = db.leaves.filter((l) => l.empId === empId && l.type === t.code && [LEAVE_STATE.PENDING_HOD, LEAVE_STATE.PENDING_PRINCIPAL].includes(l.status) && l.from.startsWith(year)).reduce((s, l) => s + l.days, 0);
      return { ...t, used, pending, remaining: t.quota == null ? null : t.quota - used };
    });
  },
  apply({ empId, type, from, to, reason, halfDay = false, substitute = '', coverNote = '' }) {
    const u = users.byEmp(empId);
    if (!from || !to || to < from) throw new Error('Choose a valid date range');
    if (!reason || reason.trim().length < 5) throw new Error('Please give a reason (min 5 characters)');
    const days = halfDay ? 0.5 : workingDays(from, to).length;
    if (!days) throw new Error('Selected range has no working days');
    const overlap = db.leaves.find((l) => l.empId === empId && ![LEAVE_STATE.REJECTED, LEAVE_STATE.CANCELLED].includes(l.status) && l.from <= to && l.to >= from);
    if (overlap) throw new Error(`Overlaps with an existing leave (${fmt.date(overlap.from)} – ${fmt.date(overlap.to)})`);
    const bal = leaves.balance(empId, from.slice(0, 4)).find((b) => b.code === type);
    if (bal.quota != null && bal.remaining - bal.pending < days) throw new Error(`Insufficient ${bal.name} balance (${bal.remaining - bal.pending} available)`);
    // CL: monthly cap (lib/leaveRules.js); a leave counts in the month it starts.
    if (type === 'CL') {
      const left = clMonthLeft(db.leaves, u, from);
      if (days > left) throw new Error(`Casual Leave is limited to ${clMonthLimit(db.leaves, u, from)} in this month: ${left} left for ${MONTHS[Number(from.slice(5, 7)) - 1]} ${from.slice(0, 4)}`);
    }
    const status = u.role === 'faculty' && users.hodOf(u.dept) ? LEAVE_STATE.PENDING_HOD : LEAVE_STATE.PENDING_PRINCIPAL;
    // Faculty name a colleague to take their classes (HOD, Dean and Principal apply without one).
    const cover = u.role === 'faculty' ? users.coverCandidates(empId) : [];
    if (cover.length && !cover.some((c) => c.empId === substitute)) throw new Error('Choose who will handle your classes');
    const sub = cover.length ? substitute : '';
    const note = String(coverNote || '').trim().slice(0, 200);
    const l = { id: uid('LV'), empId, type, from, to, days, halfDay, reason: reason.trim(), substitute: sub, coverNote: note, status, appliedAt: new Date().toISOString(), history: [] };
    db.leaves.push(l);
    const approver = status === LEAVE_STATE.PENDING_HOD ? users.hodOf(u.dept) : db.users.find((x) => x.role === 'principal');
    if (approver) notify(approver.empId, `${u.name} applied for ${type} (${days} day${days === 1 ? '' : 's'})`, { link: '#approvals' });
    if (sub) notify(sub, `${u.name} asked you to handle their classes on ${from === to ? fmt.date(from) : `${fmt.date(from)} – ${fmt.date(to)}`}`, { sub: note });
    save();
    return l;
  },
  act(id, actor, action, remark = '') {
    const l = leaves.byId(id);
    if (!l) throw new Error('Leave not found');
    if (!leaves.pendingFor(actor).includes(l)) throw new Error('You cannot act on this request');
    const at = new Date().toISOString();
    if (action === 'reject') {
      l.status = LEAVE_STATE.REJECTED;
      l.history.push({ by: actor.empId, role: actor.role, action: 'Rejected', remark, at });
      notify(l.empId, `Your ${l.type} leave from ${fmt.date(l.from)} was rejected by ${actor.designation || actor.name}`, { sub: remark, link: leaveLink(l.empId) });
    } else if (actor.role === 'hod') {
      l.status = LEAVE_STATE.PENDING_PRINCIPAL;
      l.history.push({ by: actor.empId, role: actor.role, action: 'Recommended', remark, at });
      notify(l.empId, `Your ${l.type} leave was recommended by HOD and forwarded to Principal`, { link: leaveLink(l.empId) });
      const p = db.users.find((x) => x.role === 'principal'); if (p) notify(p.empId, `Leave from ${users.byEmp(l.empId).name} awaiting approval`, { link: '#approvals' });
    } else {
      l.status = LEAVE_STATE.APPROVED;
      l.history.push({ by: actor.empId, role: actor.role, action: 'Approved', remark, at });
      notify(l.empId, `Your ${l.type} leave from ${fmt.date(l.from)} was approved`, { sub: remark, link: leaveLink(l.empId) });
    }
    save();
    return l;
  },
  cancel(id, empId) {
    const l = leaves.byId(id);
    if (!l || l.empId !== empId) throw new Error('Not allowed');
    if (![LEAVE_STATE.PENDING_HOD, LEAVE_STATE.PENDING_PRINCIPAL].includes(l.status)) throw new Error('Only pending requests can be cancelled');
    const approver = l.status === LEAVE_STATE.PENDING_HOD ? users.hodOf(users.byEmp(empId)?.dept) : db.users.find((x) => x.role === 'principal');
    l.status = LEAVE_STATE.CANCELLED;
    if (approver) notify(approver.empId, `${users.byEmp(empId).name} cancelled their ${l.type} leave from ${fmt.date(l.from)}`, { link: '#approvals' });
    if (l.substitute) notify(l.substitute, `${users.byEmp(empId).name} cancelled their leave from ${fmt.date(l.from)}: you no longer need to take their classes`);
    l.history.push({ by: empId, role: 'self', action: 'Cancelled', remark: '', at: new Date().toISOString() });
    save();
  },
};

// ---------- announcements & notifications ----------
// Audience groups whoever posts a notice can target. Students: all students + their year;
// staff: all staff + their `company` group + their department.
const ANNOUNCEMENT_AUDIENCES = [
  { id: 'students', label: 'All students' },
  { id: 'year:1', label: '1st years' },
  { id: 'year:2', label: '2nd years' },
  { id: 'year:3', label: '3rd years' },
  { id: 'year:4', label: '4th years' },
  { id: 'staff', label: 'All faculty / staff' },
  { id: 'doctors', label: 'Doctors' },
  { id: 'college', label: 'Faculty / College staff' },
  { id: 'hospital', label: 'Hospital staff' },
  { id: 'other', label: 'Other staff' },
];
// Plus one group per department: 'dept:<code>' (staff of that department).
const COMPANY_GROUP = { 'AIMS-DOCTORS': 'doctors', 'AIMS-COLLEGE': 'college', 'AIMS-HOSPITAL': 'hospital', 'AIMS-OTHER STAFF': 'other' };

const announcements = {
  AUDIENCES: ANNOUNCEMENT_AUDIENCES,
  all: () => db.announcements.slice().sort((a, b) => b.at.localeCompare(a.at)),
  // Which audience groups a user belongs to.
  groupsOf(user) {
    if (!user) return [];
    if (user.role === 'student') return ['students', `year:${user.year}`];
    return ['staff', COMPANY_GROUP[user.company], user.dept && `dept:${user.dept}`].filter(Boolean);
  },
  // Can this user see this announcement?
  visibleTo(a, user) {
    const aud = (a.audience && a.audience.length) ? a.audience : ['all'];
    if (aud.includes('all')) return true;
    if (!user) return false;
    if (a.by === user.empId) return true; // the poster always sees their own notice
    // Admin / Principal / Dean / HOD always see every notice (oversight).
    if (['admin', 'principal', 'dean', 'hod'].includes(user.role)) return true;
    return aud.some((g) => announcements.groupsOf(user).includes(g));
  },
  forUser: (user) => announcements.all().filter((a) => announcements.visibleTo(a, user)),
  // Human-readable audience label for a notice.
  audienceLabel(a) {
    const aud = (a.audience && a.audience.length) ? a.audience : ['all'];
    if (aud.includes('all')) return 'Everyone';
    return aud.map(announcements.groupLabel).join(', ');
  },
  groupLabel: (g) => (g.startsWith('dept:') ? DEPARTMENTS.find((d) => d.code === g.slice(5))?.name || g.slice(5) : ANNOUNCEMENT_AUDIENCES.find((x) => x.id === g)?.label || g),
  // Priority badge metadata ({ label, cls }) for a notice or priority string.
  priorityMeta(x) {
    const p = (typeof x === 'string' ? x : x?.priority) || 'medium';
    const map = { low: ['Low', 'badge-muted'], medium: ['Medium', 'badge-warn'], high: ['High', 'badge-bad'] };
    const [label, cls] = map[p] || map.medium;
    return { label, cls, priority: p };
  },
  add(title, body, by, audience = ['all'], priority = 'medium', pdf = null) {
    const aud = Array.isArray(audience) && audience.length ? audience : ['all'];
    const prio = ['low', 'medium', 'high'].includes(priority) ? priority : 'medium';
    const att = pdf && pdf.dataUrl ? { name: pdf.name || 'attachment.pdf', dataUrl: pdf.dataUrl, size: pdf.size || 0 } : null;
    db.announcements.push({ id: uid('AN'), title, body, by, at: new Date().toISOString(), audience: aud, priority: prio, pdf: att });
    save(); // everyone who can see it gets a bell notification: notifications.for() makes it from the notice
  },
  remove(id) { db.announcements = db.announcements.filter((a) => a.id !== id); save(); },
};
// A user's bell: their stored notifications (leaves, regularizations, fees...) plus one for each notice of the last 30 days
// they can see. Those are made here from the notices, so they reach every reader whoever posted it (HR's browser, for one,
// has no student list to send them to). A stored row 'NA-<notice>-<user>' only records that the user has read it.
const notifications = {
  for(empId) {
    const user = users.byEmp(empId), own = db.notifications.filter((n) => n.to === empId);
    const ids = new Set(own.map((n) => n.id)), texts = new Set(own.map((n) => n.text));
    const since = new Date(Date.now() - 30 * 864e5).toISOString();
    const notices = announcements.forUser(user).filter((a) => a.by !== empId && a.at > since && !texts.has(`New announcement: ${a.title}`)) // older notices were stored one row per reader
      .map((a) => ({ id: `NA-${a.id}-${empId}`, to: empId, text: 'New announcement', sub: a.title, link: '#announcements', priority: a.priority || 'medium', at: a.at, read: ids.has(`NA-${a.id}-${empId}`) }));
    return [...own.filter((n) => !n.id.startsWith('NA-')), ...notices].sort((a, b) => b.at.localeCompare(a.at));
  },
  unread: (empId) => notifications.for(empId).filter((n) => !n.read).length,
  // ids: which ones; all of them when left out
  markRead(empId, ids = null) {
    const todo = notifications.for(empId).filter((n) => !n.read && (!ids || ids.includes(n.id)));
    if (!todo.length) return;
    for (const n of todo) {
      const stored = db.notifications.find((x) => x.id === n.id);
      if (stored) stored.read = true; else db.notifications.push({ ...n, read: true });
    }
    save();
  },
  send(to, text, extra) { notify(to, text, extra); save(); },
};

// ---------- HR: reviews, documents, attendance regularizations ----------
// Files (document scans, regularization proofs) travel as { name, size, type, dataUrl } and the server
// moves them to private Storage, keeping { name, size, type, url } in the state.
const FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const MAX_FILE = 5e6;
function checkFile(f, what) {
  if (!f || !f.dataUrl) throw new Error(`Attach the ${what}`);
  if (!FILE_TYPES.includes(f.type)) throw new Error(`The ${what} must be a PDF, JPG or PNG file`);
  if (f.size > MAX_FILE) throw new Error(`The ${what} must be under 5 MB`);
  return { name: String(f.name || 'file').slice(0, 120), size: f.size, type: f.type, dataUrl: f.dataUrl };
}
const REG_STATE = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected' };
const hrUsers = () => db.users.filter((u) => u.role === 'hr');

const reviews = {
  all: () => db.reviews.slice().sort((a, b) => b.at.localeCompare(a.at)),
  forEmp: (empId) => reviews.all().filter((r) => r.empId === empId),
  add({ empId, period, rating, comments, by }) {
    const n = Number(rating);
    if (!users.byEmp(empId)) throw new Error('Unknown employee');
    if (!String(period || '').trim()) throw new Error('Enter the review period (e.g. 2025–26)');
    if (!(n >= 1 && n <= 10)) throw new Error('Choose a rating from 1 to 10');
    const r = { id: uid('RV'), empId, period: String(period).trim(), rating: n, comments: String(comments || '').trim(), by, at: new Date().toISOString() };
    db.reviews.push(r); save(); return r;
  },
  remove(id) { db.reviews = db.reviews.filter((r) => r.id !== id); save(); },
};

const DOC_TYPES = ['Aadhaar', 'PAN', 'Degree certificate', 'Experience certificate', 'Registration certificate', 'Appointment letter', 'Relieving letter', 'Bank details', 'Photo', 'Other'];
const documents = {
  TYPES: DOC_TYPES,
  all: () => db.documents.slice().sort((a, b) => b.at.localeCompare(a.at)),
  forEmp: (empId) => documents.all().filter((d) => d.empId === empId),
  add({ empId, type, title, file, by }) {
    if (!users.byEmp(empId)) throw new Error('Unknown employee');
    if (!DOC_TYPES.includes(type)) throw new Error('Choose a document type');
    if (!String(title || '').trim() && !file) throw new Error('Enter the document number/title or attach a file');
    const d = { id: uid('DOC'), empId, type, title: String(title || '').trim(), file: file ? checkFile(file, 'document') : null, by, at: new Date().toISOString() };
    db.documents.push(d); save(); return d;
  },
  remove(id) { db.documents = db.documents.filter((d) => d.id !== id); save(); },
};

const regularizations = {
  STATE: REG_STATE,
  all: () => db.regularizations.slice().sort((a, b) => b.at.localeCompare(a.at)),
  forEmp: (empId) => regularizations.all().filter((r) => r.empId === empId),
  pending: () => regularizations.all().filter((r) => r.status === REG_STATE.PENDING),
  request({ empId, date, reason, proof }) {
    const u = users.byEmp(empId);
    if (!u) throw new Error('Unknown employee');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('Choose the date you missed the punch');
    if (date > today()) throw new Error('The date cannot be in the future');
    if (!reason || reason.trim().length < 5) throw new Error('Please give a reason (min 5 characters)');
    if (db.regularizations.some((r) => r.empId === empId && r.date === date && r.status !== REG_STATE.REJECTED)) throw new Error(`You already have a request for ${fmt.date(date)}`);
    const r = { id: uid('RG'), empId, date, reason: reason.trim().slice(0, 500), proof: checkFile(proof, 'signed proof'), status: REG_STATE.PENDING, at: new Date().toISOString() };
    db.regularizations.push(r);
    hrUsers().forEach((h) => notify(h.empId, `${u.name} requested attendance regularization for ${fmt.date(date)}`, { link: '#regularizations' }));
    save(); return r;
  },
  // Approving marks the day present (keeping any punch times) and tags the record with the request id.
  act(id, actor, action, remark = '') {
    const r = db.regularizations.find((x) => x.id === id);
    if (!r) throw new Error('Request not found');
    if (r.status !== REG_STATE.PENDING) throw new Error('This request was already decided');
    r.status = action === 'approve' ? REG_STATE.APPROVED : REG_STATE.REJECTED;
    Object.assign(r, { actedBy: actor.empId, actedAt: new Date().toISOString(), remark: String(remark || '').trim() });
    if (r.status === REG_STATE.APPROVED) {
      const rec = db.attendance.find((x) => x.empId === r.empId && x.date === r.date);
      if (rec) Object.assign(rec, { status: 'P', regularized: r.id });
      else db.attendance.push({ empId: r.empId, date: r.date, status: 'P', inTime: '', outTime: '', regularized: r.id });
    }
    notify(r.empId, `Your attendance regularization for ${fmt.date(r.date)} was ${r.status.toLowerCase()}`, { sub: r.remark, link: '#regularization' });
    save(); return r;
  },
};

// ---------- formatting ----------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmt = {
  date: (s) => { if (!s) return '—'; const d = parseISO(s.slice(0, 10)); return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; },
  dateTime: (s) => { const d = new Date(s); return `${pad(d.getDate())} ${MONTHS[d.getMonth()]}, ${pad(d.getHours())}:${pad(d.getMinutes())}`; },
  ago(s) {
    const sec = (Date.now() - new Date(s).getTime()) / 1000;
    if (sec < 60) return 'just now'; if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`; return `${Math.floor(sec / 86400)}d ago`;
  },
  deptName: (code) => DEPARTMENTS.find((d) => d.code === code)?.name || '—',
  leaveName: (code) => LEAVE_TYPES.find((t) => t.code === code)?.name || code,
  initials: (name) => name.replace(/^Dr\.\s*/, '').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase(),
  inr: (n) => (n == null || n === '' ? '—' : `₹${Number(n).toLocaleString('en-IN')}`),
  MONTHS,
};

// ---------- fees ----------
const fees = {
  rates: () => ({ ...FEE_BY_CATEGORY }),
  rate: (cat) => FEE_BY_CATEGORY[cat] || 0,
  academicYear: () => CURRENT_AY,
  paymentsFor: (roll, ay = CURRENT_AY) => (db.feePayments || [])
    .filter((p) => p.roll === roll && p.academicYear === ay)
    .sort((a, b) => b.at.localeCompare(a.at)),
  summaryFor(roll) {
    const u = users.byRoll(roll);
    const category = u?.category || null;
    const annual = category ? FEE_BY_CATEGORY[category] : 0;
    const payments = fees.paymentsFor(roll);
    const paid = payments.reduce((s, p) => s + (p.amount || 0), 0);
    const balance = Math.max(0, annual - paid);
    const percent = annual > 0 ? Math.min(100, Math.round((paid / annual) * 100)) : 0;
    const status = !category ? 'none' : (annual > 0 && paid >= annual) ? 'paid' : paid > 0 ? 'partial' : 'pending';
    return { category, annual, paid, balance, percent, status, academicYear: CURRENT_AY, payments };
  },
  recordPayment({ roll, amount, mode = 'Cash', reference = '', recordedBy, academicYear = CURRENT_AY }) {
    const amt = Math.round(+amount || 0);
    if (!(amt > 0)) throw new Error('Enter a valid payment amount');
    if (!users.byRoll(roll)) throw new Error(`Unknown roll number ${roll}`);
    const p = { id: uid('FEE'), roll, academicYear, amount: amt, at: new Date().toISOString(), mode, reference, recordedBy };
    (db.feePayments = db.feePayments || []).push(p);
    notify(roll, `Fee payment of ${fmt.inr(amt)} recorded for ${academicYear}`, { link: '#fees' });
    save();
    return p;
  },
};

export const ERP = {
  INSTITUTION, DEPARTMENTS, LEAVE_TYPES, STATUS, LEAVE_STATE, FEE_BY_CATEGORY,
  util: { iso, today, parseISO, daysBetween, workingDays, isSunday, uid },
  alertsOn, setAlerts, db: () => db, save, ready, isReady, subscribe,
  users, auth, personal, attendance, leaves, announcements, notifications, fees, fmt,
  reviews, documents, regularizations, FORMER_STATUSES,
};

export default ERP;
