/* CampusHub AIMS — HR calculations (pure; reads through ERP). Used by the HR portal (app/hr/page.jsx).
 *
 * POLICY — the numbers HR rules depend on. Adjust here to match the college's leave rules.
 */
import ERP from './erp';

export const POLICY = {
  graceMinutes: 10,            // punch-in later than shift start + grace = late; punch-out earlier than shift end − grace = early
  defaultShift: '9.00AM to 4.00PM',
  halfDayLoss: 0.5,            // a Half day (HD) costs this many days
  probationMonths: 3,          // no leave (other than On Duty) in the first N months after joining
  serviceYearTypes: ['AL', 'OD'], // leave types that need 1 completed year of service
  watchShare: 0.8,             // flag "watch" when this share of a quota is used
};

const U = ERP.util, F = ERP.fmt, LS = ERP.LEAVE_STATE;
export const EMP_STATUSES = [
  { id: 'active', label: 'Active', tone: 'ok' },
  { id: 'on-leave', label: 'On leave', tone: 'warn' },
  { id: 'resigned', label: 'Resigned', tone: 'muted' },
  { id: 'terminated', label: 'Terminated', tone: 'bad' },
];
export const EMP_TYPES = ['full-time', 'part-time', 'contract', 'visiting'];
export const CATEGORIES = [
  { id: 'AIMS-COLLEGE', label: 'College (teaching)' },
  { id: 'AIMS-DOCTORS', label: 'Doctors' },
  { id: 'AIMS-HOSPITAL', label: 'Hospital staff' },
  { id: 'AIMS-OTHER STAFF', label: 'Other staff' },
];
export const categoryLabel = (id) => CATEGORIES.find((c) => c.id === id)?.label || id || '—';

// ---------- employees ----------
// Everyone HR manages: all staff accounts (not admin, not students).
export const employees = () => ERP.users.all().filter((u) => u.role !== 'admin' && u.role !== 'student');
export const isFormer = (u) => ERP.FORMER_STATUSES.includes(u.status);
const onApprovedLeave = (empId, date) => ERP.leaves.all().some((l) => l.empId === empId && l.status === LS.APPROVED && l.from <= date && l.to >= date);
// Effective status: a stored resigned/terminated wins; "on leave" also when an approved leave covers the date.
export function empStatus(u, date = U.today()) {
  if (isFormer(u)) return u.status;
  if (u.status === 'on-leave' || onApprovedLeave(u.empId, date)) return 'on-leave';
  return 'active';
}
export const statusMeta = (id) => EMP_STATUSES.find((s) => s.id === id) || EMP_STATUSES[0];

// ---------- shifts, late / early ----------
const toMin = (hhmm) => { const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || ''); return m ? +m[1] * 60 + +m[2] : null; };
export function parseShift(timings) {
  const parts = [...String(timings || '').matchAll(/(\d{1,2})(?:[.:](\d{2}))?\s*(am|pm)/gi)];
  if (parts.length < 2) return timings === POLICY.defaultShift ? { start: 540, end: 960 } : parseShift(POLICY.defaultShift);
  const at = ([, h, m, ap]) => ((+h % 12) + (ap.toLowerCase() === 'pm' ? 12 : 0)) * 60 + (+m || 0);
  return { start: at(parts[0]), end: at(parts[1]) };
}
export const fmtMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export function dayFlags(rec, shift) {
  const worked = rec.status === 'P' || rec.status === 'HD';
  const i = toMin(rec.inTime), o = toMin(rec.outTime);
  return {
    late: worked && i != null && i > shift.start + POLICY.graceMinutes,
    early: worked && o != null && o < shift.end - POLICY.graceMinutes,
  };
}

// Per-employee attendance summary for [from, to].
export function attendanceRows(list, from, to) {
  const ids = new Set(list.map((u) => u.empId));
  const by = new Map(list.map((u) => [u.empId, []]));
  ERP.attendance.all().forEach((r) => { if (ids.has(r.empId) && r.date >= from && r.date <= to) by.get(r.empId).push(r); });
  return list.map((u) => {
    const recs = by.get(u.empId);
    const shift = parseShift(u.timings);
    const s = { present: 0, onLeave: 0, absent: 0, halfDay: 0, late: 0, early: 0, total: recs.length };
    recs.forEach((r) => {
      if (r.status === 'P' || r.status === 'OD') s.present++;
      else if (r.status === 'L') s.onLeave++;
      else if (r.status === 'A') s.absent++;
      else if (r.status === 'HD') s.halfDay++;
      const f = dayFlags(r, shift); if (f.late) s.late++; if (f.early) s.early++;
    });
    s.daysLost = s.absent + s.halfDay * POLICY.halfDayLoss;
    return { u, s, shift };
  });
}
export function totals(rows) {
  const t = { present: 0, onLeave: 0, absent: 0, halfDay: 0, late: 0, early: 0, daysLost: 0, total: 0 };
  rows.forEach(({ s }) => Object.keys(t).forEach((k) => { t[k] += s[k]; }));
  return t;
}

// ---------- months ----------
export const ym = (date) => date.slice(0, 7);
export function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  return { from: `${month}-01`, to: U.iso(new Date(y, m, 0)) };
}
export const monthLabel = (month) => { const [y, m] = month.split('-').map(Number); return `${F.MONTHS[m - 1]} ${y}`; };
// The month HR most likely wants: the latest month with uploaded attendance, else the current one.
export const defaultMonth = () => ym(ERP.attendance.latestDate() || U.today());

// ---------- leaves ----------
const maxS = (a, b) => (a > b ? a : b), minS = (a, b) => (a < b ? a : b);
// Days of leave l that fall inside [from, to] (working days; a half day counts 0.5).
export function leaveDaysIn(l, from, to) {
  const a = maxS(l.from, from), b = minS(l.to, to);
  if (a > b) return 0;
  if (l.halfDay) return 0.5;
  return U.workingDays(a, b).length;
}
const approvedIn = (from, to) => ERP.leaves.all().filter((l) => l.status === LS.APPROVED && l.from <= to && l.to >= from);

export function balances(year) {
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const used = new Map();
  approvedIn(from, to).forEach((l) => { const k = `${l.empId}|${l.type}`; used.set(k, (used.get(k) || 0) + leaveDaysIn(l, from, to)); });
  return employees().filter((u) => !isFormer(u)).map((u) => ({
    u,
    types: ERP.LEAVE_TYPES.map((t) => {
      const n = used.get(`${u.empId}|${t.code}`) || 0;
      return { code: t.code, alloc: t.quota, used: n, bal: t.quota == null ? null : t.quota - n };
    }),
  }));
}

export function monthlyLeave(month) {
  const { from, to } = monthRange(month);
  const by = new Map();
  approvedIn(from, to).forEach((l) => {
    const d = leaveDaysIn(l, from, to); if (!d) return;
    const row = by.get(l.empId) || by.set(l.empId, { empId: l.empId, days: {}, total: 0 }).get(l.empId);
    row.days[l.type] = (row.days[l.type] || 0) + d; row.total += d;
  });
  return [...by.values()].map((r) => ({ ...r, u: ERP.users.byEmp(r.empId) || { empId: r.empId, name: r.empId, dept: null } }));
}

// One approved leave with who took it and the final (Principal's) approval from its history.
function approvedRow(l) {
  const fin = [...(l.history || [])].reverse().find((h) => h.action === 'Approved');
  return {
    l, empId: l.empId,
    u: ERP.users.byEmp(l.empId) || { empId: l.empId, name: l.empId, dept: null },
    approvedAt: fin?.at || null,
    approvedBy: fin ? (ERP.users.byEmp(fin.by)?.name || fin.by) : null,
    recommendedBy: (() => { const r = (l.history || []).find((h) => h.action === 'Recommended'); return r ? (ERP.users.byEmp(r.by)?.name || r.by) : null; })(),
    cover: l.substitute ? (ERP.users.byEmp(l.substitute)?.name || l.substitute) : null,
  };
}

// Daily leave report: everyone on approved leave on `date`.
export const dailyLeave = (date) => approvedIn(date, date).map(approvedRow);

// Approved leaves (final approval done), newest approval first; with `month` (YYYY-MM) only leaves touching that month.
export function approvedLeaves(month = '') {
  const list = month ? approvedIn(monthRange(month).from, monthRange(month).to) : approvedIn('0000-01-01', '9999-12-31');
  return list.map(approvedRow).sort((a, b) => String(b.approvedAt || b.l.appliedAt || '').localeCompare(String(a.approvedAt || a.l.appliedAt || '')));
}

// ---------- leave rules audit ----------
export const RULES = {
  noJoinDate: { level: 'data', label: 'No joining date on record' },
  noEmployee: { level: 'data', label: 'Leave record with no HR employee' },
  beforeJoin: { level: 'data', label: 'Leave dated before the joining date' },
  overQuota: { level: 'breach', label: 'Leave over the yearly entitlement' },
  probation: { level: 'breach', label: `Leave inside the first ${POLICY.probationMonths} months` },
  serviceYear: { level: 'breach', label: `${POLICY.serviceYearTypes.join('/')} before 1 year of service` },
  nearQuota: { level: 'watch', label: `${Math.round(POLICY.watchShare * 100)}%+ of an entitlement used` },
};
const addMonths = (s, n) => { const d = U.parseISO(s); d.setMonth(d.getMonth() + n); return U.iso(d); };
const monthsBetween = (a, b) => { const x = U.parseISO(a), y = U.parseISO(b); return (y.getFullYear() - x.getFullYear()) * 12 + y.getMonth() - x.getMonth() - (y.getDate() < x.getDate() ? 1 : 0); };

// Audits approved leave in a calendar year against POLICY + LEAVE_TYPES quotas. Read-only.
export function audit(year) {
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const list = approvedIn(from, to);
  const byEmp = new Map();
  list.forEach((l) => (byEmp.get(l.empId) || byEmp.set(l.empId, []).get(l.empId)).push(l));
  const out = [];
  for (let [empId, ls] of byEmp) {
    const u = ERP.users.byEmp(empId);
    const findings = [];
    const add = (rule, text) => findings.push({ rule, level: RULES[rule].level, text });
    if (!u) { add('noEmployee', `${ls.length} approved leave record${ls.length === 1 ? '' : 's'} for code ${empId}, which is not an employee.`); out.push({ u: { empId, name: empId, dept: null }, findings, used: {} }); continue; }
    const used = {};
    ls.forEach((l) => { used[l.type] = (used[l.type] || 0) + leaveDaysIn(l, from, to); });
    ERP.LEAVE_TYPES.forEach((t) => {
      const n = used[t.code] || 0;
      if (t.quota == null || !n) return;
      if (n > t.quota) add('overQuota', `${t.name}: ${n} days taken against an entitlement of ${t.quota}.`);
      else if (n >= t.quota * POLICY.watchShare) add('nearQuota', `${t.name}: ${n} of ${t.quota} days used.`);
    });
    if (!u.joinDate) add('noJoinDate', 'Service-based rules could not be checked: add the joining date on the employee record.');
    else {
      const probEnd = addMonths(u.joinDate, POLICY.probationMonths), yearEnd = addMonths(u.joinDate, 12);
      const before = ls.filter((l) => l.from < u.joinDate);
      if (before.length) add('beforeJoin', `${before.map((l) => `${l.type} on ${F.date(l.from)}`).join(', ')}, before the joining date (${F.date(u.joinDate)}): check the joining date or the leave record.`);
      ls = ls.filter((l) => l.from >= u.joinDate);
      const early = ls.filter((l) => l.type !== 'OD' && l.from < probEnd);
      if (early.length) add('probation', `${early.map((l) => `${l.type} on ${F.date(l.from)}`).join(', ')}, within ${POLICY.probationMonths} months of joining (${F.date(u.joinDate)}).`);
      const svc = ls.filter((l) => POLICY.serviceYearTypes.includes(l.type) && l.from < yearEnd);
      if (svc.length) add('serviceYear', `${svc.map((l) => `${l.type} on ${F.date(l.from)}`).join(', ')} with ${monthsBetween(u.joinDate, svc[0].from)} months of service; 1 completed year is required.`);
    }
    out.push({ u, findings, used });
  }
  return out;
}
export const levelOf = (row) => (row.findings.some((f) => f.level === 'breach') ? 'breach' : row.findings.some((f) => f.level === 'watch') ? 'watch' : row.findings.some((f) => f.level === 'data') ? 'data' : 'clean');
