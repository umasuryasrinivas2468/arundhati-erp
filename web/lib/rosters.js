/* CampusHub AIMS — accounts the server adds to the live database (app/api/[op]/route.js).
 * 'server-only' makes the build fail if a page ever imports this file: these lists must not reach the browser.
 *
 * Login: username/email is <roll>@aims.ac.in (the bare roll number works too), first password is the roll number,
 * and the server makes the student replace it at the first sign-in.
 */
import 'server-only';
import { PARAMEDICAL_STUDENTS } from './seed/paramedical-students';
import { MBBS_FIRST_YEAR } from './seed/mbbs-first-year';
import { YEAR_ROMAN } from './students';

function studentUser(s) {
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

// The HR office login (HR portal). Change the password after the first sign-in.
const HR_ACCOUNT = { empId: 'HR001', username: 'hr', password: 'aims@123', role: 'hr', name: 'HR Office', designation: 'HR Manager', dept: null, email: '', phone: '', joinDate: '', status: 'active' };

/* One-time account imports applied to the live database by the server. Each adds the accounts whose
 * id and username aren't there yet (existing accounts, passwords included, are never touched) and is
 * then recorded in db.rosterImports, so an account an admin later deletes is not brought back. */
const ROSTER_IMPORTS = [
  { id: 'paramedical-ii-iii-2026-11', users: () => PARAMEDICAL_STUDENTS.map(studentUser) },
  { id: 'hr-office-login-2026-11', users: () => [HR_ACCOUNT] },
  { id: 'mbbs-i-2026-27', users: () => MBBS_FIRST_YEAR.map(studentUser) },
];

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
