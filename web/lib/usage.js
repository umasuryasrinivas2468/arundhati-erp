/* Active Users report: the rules, shared by the server (lib/usageReport.js) and the page (components/ActiveUsers.jsx).
 * Pure, no imports. Every "day" is an Asia/Kolkata calendar date, 'YYYY-MM-DD'. Checked by test/usage.check.mjs. */
export const TZ = 'Asia/Kolkata';
export const WINDOW_DAYS = 30;        // "days active" looks at the last 30 days, today included
export const INACTIVE_AFTER = 5;      // last seen more than this many days ago = Inactive
export const DAILY_FROM = 0.66, SOMETIMES_FROM = 0.2;
export const PAGE_SIZE = 50;

export const LEVELS = [
  { id: 'daily', label: 'Daily', tone: 'ok', rule: '66% or more of days' },
  { id: 'sometimes', label: 'Sometimes', tone: 'info', rule: '20% to 65% of days' },
  { id: 'rare', label: 'Rare', tone: 'warn', rule: 'under 20% of days' },
  { id: 'inactive', label: 'Inactive', tone: 'bad', rule: `never seen, or last seen more than ${INACTIVE_AFTER} days ago` },
];

export const istDay = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

// Days to divide by: 30, or the days since tracking began when that is fewer.
export const windowDays = (start, today) => (start ? Math.min(WINDOW_DAYS, Math.max(1, daysBetween(start, today) + 1)) : 1);

// Inactive is checked first: someone who came daily and then stopped is Inactive, not Daily.
export function levelOf({ last, active }, days, today) {
  if (!last || daysBetween(last, today) > INACTIVE_AFTER) return 'inactive';
  const share = active / days;
  return share >= DAILY_FROM ? 'daily' : share >= SOMETIMES_FROM ? 'sometimes' : 'rare';
}

// Text a spreadsheet would run as a formula gets a leading ' ; then normal CSV quoting. Starts with a BOM so Excel reads UTF-8.
const cell = (v) => {
  let s = v == null ? '' : String(v);
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (headers, rows) => `\uFEFF${[headers, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
