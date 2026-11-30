/* CampusHub AIMS — student login accounts, shared by the browser seed (lib/erp.js) and the server
 * (app/api/[op]/route.js) so both build identical user records from the rosters in ./seed.
 *
 * Login: username/email is <roll>@aims.ac.in (the bare roll number works too), password is the roll number.
 */
import { ERP_STUDENTS } from './seed/students';
import { PARAMEDICAL_STUDENTS } from './seed/paramedical-students';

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

export const seedStudentUsers = () => [...(ERP_STUDENTS || []), ...PARAMEDICAL_STUDENTS].map(studentUser);

/* One-time roster imports applied to the live database by the server. Each adds the students whose
 * roll number isn't there yet (existing accounts, passwords included, are never touched) and is then
 * recorded in db.rosterImports, so an account an admin later deletes is not brought back. */
export const ROSTER_IMPORTS = [
  { id: 'paramedical-ii-iii-2026-11', students: PARAMEDICAL_STUDENTS },
];

export function applyRosterImports(db) {
  const done = new Set(db.rosterImports || []);
  const todo = ROSTER_IMPORTS.filter((r) => !done.has(r.id));
  if (!todo.length) return null;
  const have = new Set((db.users || []).map((u) => String(u.empId)));
  const added = [];
  for (const r of todo) for (const s of r.students) if (!have.has(s.roll)) { have.add(s.roll); added.push(studentUser(s)); }
  return { ...db, users: [...(db.users || []), ...added], rosterImports: [...done, ...todo.map((r) => r.id)] };
}
