/* Active Users report, server side: who is counted, and the numbers for one request.
 * Input is erp_usage (db/011): one row per account with its visited days. Pure; checked by test/usage.check.mjs. */
import { LEVELS, PAGE_SIZE, WINDOW_DAYS, INACTIVE_AFTER, addDays, daysBetween, windowDays, levelOf } from './usage.js';

/* A second login, or an email someone used before, that is PROVEN (by employee ID or a known old address) to be the
 * same person: { '<old employee ID or old email, lower case>': '<employee ID to count it under>' }.
 * Never add a pair because the names match: the staff list has three different people called Swathi. */
export const KNOWN_OLD_LOGINS = {};

/* Teaching staff. Nothing in the data says who teaches (role 'faculty' is every staff member, housekeeping included),
 * so: HODs, Principal, Dean and doctors, outside the "Other staff" group. HR's leave_category decides when it is filled in. */
const TEACHING_ROLES = ['hod', 'principal', 'dean'];
const TEACHING_TITLE = /\b(doctor|professor|lecturer|tutor|resident|urology)\b/i;
const NOT_A_PERSON = /\b(demo|test|developer|shared|office)\b/i;
const GONE = ['resigned', 'terminated'];
export function isTeaching(u) {
  if (GONE.includes(u.status) || u.status === 'suspended' || NOT_A_PERSON.test(`${u.name} ${u.username}`)) return false;
  if (u.leave_category === 'nonteaching' || u.company === 'AIMS-OTHER STAFF') return false;
  return u.leave_category === 'teaching' || TEACHING_ROLES.includes(u.role) || TEACHING_TITLE.test(u.designation || '');
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];
const COURSE = { NURS: 'Nursing' };

// Accounts -> people. sectionOf(user, sections) names a student's timetable group (lib/store.js).
export function peopleFrom(raw, who, sectionOf = (_u, _sections) => '', old = KNOWN_OLD_LOGINS) {
  const students = who === 'students', people = new Map();
  for (const u of raw.people) {
    if (old[u.emp_id.toLowerCase()]) continue;                                  // counted under the current login
    if (students ? GONE.includes(u.status) : !isTeaching(u)) continue;          // a suspended student stays, labelled
    const id = String((students && u.roll_no) || u.emp_id).trim();
    const same = people.get(id.toUpperCase());                                  // same roll number / employee ID = same person
    if (same) {
      same.days = [...new Set([...same.days, ...u.days])];
      if (u.last && (!same.last || u.last > same.last)) same.last = u.last;
      continue;
    }
    const year = students ? u.study_year || null : null, course = students ? COURSE[u.program_id] || u.program_id || '' : '';
    people.set(id.toUpperCase(), {
      id, name: u.name, days: u.days, last: u.last || null, suspended: u.status === 'suspended',
      dept: students ? course : u.dept_id || '', year, section: students ? sectionOf(u, raw.sections) : '',
      batch: students ? u.batch_id || '' : '',
      cls: students ? [ROMAN[year], course].filter(Boolean).join(' ') : '',
    });
  }
  return [...people.values()];
}

export const className = (b) => [ROMAN[b.study_year], COURSE[b.program_id] || b.program_id].filter(Boolean).join(' ');

/* Class coordinators (db/012). rows: [{ batch_id, section ('' = the whole class), emp_id, name }]. */
// The students one coordinator may see: their whole classes plus their sections.
export const studentsOf = (people, mine) => people.filter((p) => mine.some((c) => c.batch_id === p.batch && (!c.section || c.section === p.section)));
// A student's coordinator: their section's, else the whole class's.
export const coordinatorFor = (rows, batch, section) => {
  const inClass = rows.filter((c) => c.batch_id === batch);
  return (section && inClass.find((c) => c.section === section)) || inClass.find((c) => !c.section) || null;
};

const uniq = (list) => [...new Set(list.filter((x) => x !== '' && x != null))].sort((a, b) => (a > b ? 1 : a < b ? -1 : 0));

// q: { dept, year, section, level, search, page, all }
export function usageReport(people, start, today, q = {}) {
  const days = windowDays(start, today), from = addDays(today, 1 - days), week = addDays(today, -6), month = `${today.slice(0, 7)}-01`;
  const inDept = people.filter((p) => !q.dept || p.dept === q.dept);
  const inYear = inDept.filter((p) => !q.year || String(p.year) === String(q.year));
  const scope = inYear.filter((p) => !q.section || p.section === q.section).map(({ days: visited, ...p }) => {
    const active = visited.filter((d) => d >= from && d <= today).length;
    return { ...p, visited, active, month: visited.filter((d) => d >= month && d <= today).length, level: levelOf({ last: p.last, active }, days, today) };
  });
  const count = (f) => scope.filter(f).length;

  // The last 30 complete days (today is still filling up), from the day tracking began.
  const perDay = new Map();
  if (start) for (let d = addDays(today, -WINDOW_DAYS); d < today; d = addDays(d, 1)) if (d >= start) perDay.set(d, 0);
  for (const p of scope) for (const d of p.visited) if (perDay.has(d)) perDay.set(d, perDay.get(d) + 1);

  const search = String(q.search || '').trim().toLowerCase();
  const rows = scope
    .filter((p) => (!q.level || p.level === q.level) && (!search || `${p.name} ${p.id}`.toLowerCase().includes(search)))
    .sort((a, b) => (a.last || '').localeCompare(b.last || '') || a.id.localeCompare(b.id)) // never seen first, then longest gone
    .map(({ visited, ...p }) => p);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE)), page = Math.min(pages, Math.max(1, Math.floor(Number(q.page)) || 1));
  return {
    today, start, days,
    totals: {
      roll: scope.length,
      today: count((p) => p.last === today),
      week: count((p) => p.last && p.last >= week),
      month: count((p) => p.last && p.last >= addDays(today, 1 - WINDOW_DAYS)),
      inactive: count((p) => !p.last || daysBetween(p.last, today) > INACTIVE_AFTER),
      noneThisMonth: count((p) => !p.last || p.last < month),
    },
    daily: [...perDay].map(([day, n]) => ({ day, n })),
    levels: Object.fromEntries(LEVELS.map((l) => [l.id, count((p) => p.level === l.id)])),
    options: { depts: uniq(people.map((p) => p.dept)), years: uniq(inDept.map((p) => p.year)), sections: uniq(inYear.map((p) => p.section)) },
    count: rows.length, page, pages,
    rows: q.all ? rows : rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
  };
}
