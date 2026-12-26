// node test/timetable.check.mjs — the timetable rules against the real I MBBS 2026-27 pattern (no database).
import assert from 'node:assert/strict';
import { dayRows, dayInfo, nowNext, weekOfMonth, parseISO } from '../lib/timetable.js';

const P = (id, seq, s, e, brk) => ({ id, seq, start_t: `${s}:00`, end_t: `${e}:00`, is_break: !!brk, label: brk || null });
const periods = [P('P1', 1, '09:00', '10:00'), P('P2', 2, '10:00', '11:00'), P('P3', 3, '11:00', '12:00'), P('P4', 4, '12:00', '13:00'), P('LU', 5, '13:00', '14:00', 'Lunch'), P('P5', 6, '14:00', '15:00'), P('P6', 7, '15:00', '16:00')];
const S = (weekday, period_id, subject, kind, span = 1, weeks = null, title = null) => ({ weekday, period_id, subject, kind, span, weeks, title, valid_from: '2026-11-03', valid_to: null });
const tt = {
  periods,
  slots: [
    S(1, 'P1', 'ANA', 'L'), S(1, 'P3', 'ANA', 'P', 2, null, 'Dissection'), S(1, 'P5', 'ANA', 'P', 2), // Monday, batch A
    S(6, 'P1', 'ANA', 'F', 1, [1]), S(6, 'P1', 'PHY', 'F', 1, [2]),
    S(6, 'P2', 'COM', 'A', 3, [1], 'Family adoption programme'), S(6, 'P2', 'PHY', 'L', 1, [2, 3, 4]), S(6, 'P3', 'BIO', 'L', 1, [2, 3, 4]), S(6, 'P4', 'ANA', 'L', 1, [2, 3, 4]),
  ],
  calendar: [{ from_date: '2026-12-25', to_date: '2026-12-25', kind: 'holiday', name: 'Christmas' }, { from_date: '2026-12-14', to_date: '2026-12-18', kind: 'exam', name: 'Internal assessment' }],
  overrides: [{ date: '2026-12-07', period_id: 'P1', action: 'cancel', note: 'Faculty on leave' }],
};
const shown = (rows) => rows.filter((r) => !r.covered).map((r) => (r.brk ? 'LUNCH' : r.slot ? `${r.slot.subject}${r.slot.cancelled ? '(x)' : ''}@${r.start.slice(0, 5)}-${r.end.slice(0, 5)}` : `free@${r.start.slice(0, 5)}`));

// Monday 30 Nov 2026: dissection is one 11:00-13:00 block, practical one 14:00-16:00 block
assert.deepEqual(shown(dayRows(parseISO('2026-11-30'), tt)), ['ANA@09:00-10:00', 'free@10:00', 'ANA@11:00-13:00', 'LUNCH', 'ANA@14:00-16:00']);
// 1st Saturday (5 Dec): Anatomy assessment, then family adoption 10:00-13:00 covering three periods
assert.equal(weekOfMonth(parseISO('2026-12-05')), 1);
assert.deepEqual(shown(dayRows(parseISO('2026-12-05'), tt)).slice(0, 3), ['ANA@09:00-10:00', 'COM@10:00-13:00', 'LUNCH']);
// 2nd Saturday (12 Dec): Physiology assessment, then the regular Physiology / Biochemistry / Anatomy theory
assert.deepEqual(shown(dayRows(parseISO('2026-12-12'), tt)).slice(0, 4), ['PHY@09:00-10:00', 'PHY@10:00-11:00', 'BIO@11:00-12:00', 'ANA@12:00-13:00']);
// override: Monday 7 Dec first period cancelled
assert.equal(dayRows(parseISO('2026-12-07'), tt)[0].slot.cancelled, true);
// calendar: Christmas is off, Sundays are off, exam week is a working day with a note
assert.deepEqual(dayInfo(parseISO('2026-12-25'), tt.calendar), { off: true, kind: 'holiday', name: 'Christmas' });
assert.equal(dayInfo(parseISO('2026-12-06'), tt.calendar).kind, 'sunday');
assert.deepEqual(dayInfo(parseISO('2026-12-15'), tt.calendar), { off: false, kind: 'exam', name: 'Internal assessment' });
// live: 11:30 on a Monday is inside the dissection block; next is the practical
const mon = dayRows(parseISO('2026-11-30'), tt), at = (h, m) => new Date(2026, 10, 30, h, m);
assert.equal(nowNext(mon, at(11, 30)).current.start, '11:00:00');
assert.equal(nowNext(mon, at(11, 30)).next.start, '14:00:00');
assert.equal(nowNext(mon, at(13, 20)).current.brk, 'Lunch');
assert.equal(nowNext(mon, at(16, 5)).over, true);
// clinical posting: the slot takes the department of the group's rotation on that date
const cl = { periods, slots: [S(4, 'P2', 'CLI', 'C', 3)], postings: [{ from_date: '2026-12-01', to_date: '2026-12-15', posting: 'General Medicine' }, { from_date: '2026-12-16', to_date: '2026-12-31', posting: 'OBGY' }] };
assert.equal(dayRows(parseISO('2026-12-03'), cl)[1].slot.title, 'General Medicine');
assert.equal(dayRows(parseISO('2026-12-17'), cl)[1].slot.title, 'OBGY');
assert.equal(dayRows(parseISO('2026-12-17'), cl)[1].end, '13:00:00');
console.log('timetable rules OK');

// week grid placement
{
  const { gridPlace } = await import('../lib/timetable.js'), assert = (await import('node:assert/strict')).default;
  const cols = [['09:00', '10:00'], ['10:00', '11:00'], ['11:00', '12:00'], ['12:00', '13:00'], ['13:00', '14:00', true], ['14:00', '15:00']].map(([start, end, brk]) => ({ start, end, brk }));
  const at = (l) => gridPlace(l.map(([start, end]) => ({ start, end })), cols).placed.map((x) => [x.from, x.to, x.lane]);
  assert.deepEqual(at([['09:15', '10:15'], ['10:15', '13:15'], ['10:15', '11:15'], ['14:00', '16:00']]), [[0, 0, 0], [1, 3, 0], [1, 1, 1], [5, 5, 0]]);
  console.log('week grid OK');
}
