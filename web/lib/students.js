/* CampusHub AIMS — student login accounts, shared by the browser seed (lib/erp.js) and the server
 * (app/api/[op]/route.js) so both build identical user records from the rosters in ./seed.
 *
 * Login: username/email is <roll>@aims.ac.in (the bare roll number works too), password is the roll number.
 */
import { ERP_STUDENTS } from './seed/students';
import { PARAMEDICAL_STUDENTS } from './seed/paramedical-students';
import { MBBS_FIRST_YEAR } from './seed/mbbs-first-year';

export const YEAR_ROMAN = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV' };
export const courseOf = (u) => u.course || 'MBBS';

export function studentUser(s) {
  const course = s.course || 'MBBS';
  return {
    empId: s.roll,
    rollNo: s.roll,
    username: `${s.roll}@aims.ac.in`,
    password: String(s.roll),
    email: `${s.roll}@aims.ac.in`,
    role: 'student',
    name: s.name,
    course,
    year: s.year,
    batch: s.batch,
    // Fee category (A/B/C) drives the MBBS fee module; paramedical admissions only carry a quota.
    category: s.category || null,
    ...(s.quota ? { quota: s.quota } : {}),
    designation: `${YEAR_ROMAN[s.year] || s.year} ${course} Student`,
    dept: null, phone: '', joinDate: '',
  };
}

export const seedStudentUsers = () => [...(ERP_STUDENTS || []), ...MBBS_FIRST_YEAR, ...PARAMEDICAL_STUDENTS].map(studentUser);

// The HR office login (HR portal). Change the password after the first sign-in.
const HR_ACCOUNT = { empId: 'HR001', username: 'hr', password: 'aims@123', role: 'hr', name: 'HR Office', designation: 'HR Manager', dept: null, email: '', phone: '', joinDate: '', status: 'active' };

/* One-time account imports applied to the live database by the server. Each adds the accounts whose
 * id and username aren't there yet (existing accounts, passwords included, are never touched) and is
 * then recorded in db.rosterImports, so an account an admin later deletes is not brought back. */
export const ROSTER_IMPORTS = [
  { id: 'paramedical-ii-iii-2026-11', users: () => PARAMEDICAL_STUDENTS.map(studentUser) },
  { id: 'hr-office-login-2026-11', users: () => [HR_ACCOUNT] },
  { id: 'mbbs-i-2026-27', users: () => MBBS_FIRST_YEAR.map(studentUser) },
];
export const seedImportedStaff = () => [HR_ACCOUNT];

export function applyRosterImports(db) {
  const done = new Set(db.rosterImports || []);
  const todo = ROSTER_IMPORTS.filter((r) => !done.has(r.id));
  if (!todo.length) return null;
  const ids = new Set((db.users || []).map((u) => String(u.empId).toLowerCase()));
  const names = new Set((db.users || []).map((u) => String(u.username).toLowerCase()));
  const added = [];
  for (const r of todo) for (const u of r.users()) {
    const id = String(u.empId).toLowerCase(), name = String(u.username).toLowerCase();
    if (ids.has(id) || names.has(name)) continue;
    ids.add(id); names.add(name); added.push(u);
  }
  return { ...db, users: [...(db.users || []), ...added], rosterImports: [...done, ...todo.map((r) => r.id)] };
}
