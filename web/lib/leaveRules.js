/* Casual Leave rule: 2 CL are added each month (24 a year). Unused CL carries forward to later months of the
 * same year and starts again at 0 on 1 January. Nobody can use CL that hasn't been added yet.
 * Pure (no imports) so it can be checked with plain node: test/leave.check.mjs. */
export const CL_PER_MONTH = 2;
const COUNTED = ['Approved', 'Pending HOD', 'Pending Principal'];

// CL added from 1 January up to and including the month of isoDate (YYYY-MM-DD).
export const clAccruedBy = (isoDate) => CL_PER_MONTH * Number(isoDate.slice(5, 7));

// CL days an employee has approved or pending in a calendar year (by the leave's start date).
export function clTaken(leaves, empId, year, exceptId = null) {
  return leaves
    .filter((l) => l.empId === empId && l.type === 'CL' && l.id !== exceptId && COUNTED.includes(l.status) && String(l.from).startsWith(year))
    .reduce((s, l) => s + l.days, 0);
}

// CL still free to use for a leave in the month of isoDate.
export const clAvailable = (leaves, empId, isoDate) => clAccruedBy(isoDate) - clTaken(leaves, empId, isoDate.slice(0, 4));
