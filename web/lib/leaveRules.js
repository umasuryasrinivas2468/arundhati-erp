/* Casual Leave rule: 24 CL a year (shown as "24 of 24 available", one less for each day used), and no more than
 * 2 CL in any calendar month. A leave counts in the month it starts. Approved and pending leaves count.
 * Pure (no imports) so it can be checked with plain node (test/leave.check.mjs) and used by the API route. */
export const CL_PER_MONTH = 2;
const COUNTED = ['Approved', 'Pending HOD', 'Pending Principal'];
const ym = (isoDate) => String(isoDate).slice(0, 7);

// CL days an employee has approved or pending that start in the month of isoDate (YYYY-MM-DD).
export const clInMonth = (leaves, empId, isoDate, exceptId = null) =>
  leaves.filter((l) => l.empId === empId && l.type === 'CL' && l.id !== exceptId && COUNTED.includes(l.status) && ym(l.from) === ym(isoDate))
    .reduce((s, l) => s + l.days, 0);

// CL still allowed in the month of isoDate.
export const clMonthLeft = (leaves, empId, isoDate, exceptId = null) => Math.max(0, CL_PER_MONTH - clInMonth(leaves, empId, isoDate, exceptId));
