/* Casual Leave rule: 2 CL are added each month (24 a year). Unused CL carries forward to later months of the
 * same year and starts again at 0 on 1 January. Nobody can use CL that hasn't been added yet.
 * Pure (no imports) so it can be checked with plain node: test/leave.check.mjs. */
export const CL_PER_MONTH = 2;
const COUNTED = ['Approved', 'Pending HOD', 'Pending Principal'];
const monthOf = (isoDate) => Number(String(isoDate).slice(5, 7));

// CL added from 1 January up to and including the month of isoDate (YYYY-MM-DD).
export const clAccruedBy = (isoDate) => CL_PER_MONTH * monthOf(isoDate);

// The date a CL leave is checked against: the month it ends in. A leave across New Year counts in its start
// year (CL usage is counted by start date), so it is checked against December of that year.
export const clCheckDate = (from, to) => (String(to).slice(0, 4) === String(from).slice(0, 4) ? to : `${String(from).slice(0, 4)}-12-31`);

const counted = (leaves, empId, year, exceptId) =>
  leaves.filter((l) => l.empId === empId && l.type === 'CL' && l.id !== exceptId && COUNTED.includes(l.status) && String(l.from).startsWith(year));

// CL days an employee has approved or pending in a calendar year (by the leave's start date).
export const clTaken = (leaves, empId, year, exceptId = null) => counted(leaves, empId, year, exceptId).reduce((s, l) => s + l.days, 0);

// CL free to use for a leave in the month of isoDate. Every month from then to December must stay within what has
// been added by that month, so CL booked for a later month doesn't use up this month's.
export function clAvailable(leaves, empId, isoDate, exceptId = null) {
  const year = String(isoDate).slice(0, 4), start = monthOf(isoDate);
  const byMonth = Array(13).fill(0);
  counted(leaves, empId, year, exceptId).forEach((l) => { byMonth[monthOf(l.from)] += l.days; });
  let upTo = 0, min = Infinity;
  for (let m = 1; m <= 12; m++) {
    upTo += byMonth[m];
    if (m >= start) min = Math.min(min, CL_PER_MONTH * m - upTo);
  }
  return min;
}
