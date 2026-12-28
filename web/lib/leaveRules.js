/* Casual Leave rule: doctors get 2 CL a month (24 a year), all other staff 1 a month (12 a year). No more than the
 * monthly number can start in one calendar month, and unused CL does not carry into the next year. Approved and
 * pending leaves count. Pure (no imports) so it can be checked with plain node (test/leave.check.mjs). */
// Who is a doctor: anyone in a doctors company group (AIMS-DOCTORS, DOCTORS-2), the Principal, the Dean, HODs,
// or a medical job title elsewhere.
const DOCTOR_TITLE = /\b(doctor|professor|prof|tutor|resident|principal|dean|medical superintendent|urology)\b/i;
export const isDoctor = (u) => /DOCTORS/i.test(u?.company || '') || ['principal', 'dean', 'hod'].includes(u?.role) || DOCTOR_TITLE.test(u?.designation || '');
export const clPerMonth = (u) => (isDoctor(u) ? 2 : 1);
export const clPerYear = (u) => clPerMonth(u) * 12;
// Emergency leave: applied on the day it starts, or after it.
const localDay = (at) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const isEmergency = (l) => !!l.appliedAt && localDay(l.appliedAt) >= l.from;
const COUNTED = ['Approved', 'Pending HOD', 'Pending Principal'];
const ym = (isoDate) => String(isoDate).slice(0, 7);

// CL days an employee has approved or pending that start in the month of isoDate (YYYY-MM-DD).
export const clInMonth = (leaves, empId, isoDate, exceptId = null) =>
  leaves.filter((l) => l.empId === empId && l.type === 'CL' && l.id !== exceptId && COUNTED.includes(l.status) && ym(l.from) === ym(isoDate))
    .reduce((s, l) => s + l.days, 0);

// CL still allowed for this staff member in the month of isoDate.
export const clMonthLeft = (leaves, user, isoDate, exceptId = null) => Math.max(0, clPerMonth(user) - clInMonth(leaves, user.empId, isoDate, exceptId));
