/* CampusHub AIMS — timetable rules (pure; used by the student Timetable page and test/timetable.check.mjs).
 *
 * Input `tt` is what GET /api/timetable returns: { periods, subjects, slots, calendar, overrides }.
 *   periods:   [{ id, seq, start_t 'HH:MM:SS', end_t, is_break, label }]
 *   slots:     [{ weekday 1=Mon..6=Sat, period_id, subject, kind, span, weeks:[1..5]|null, title, room, valid_from, valid_to }]
 *   calendar:  [{ from_date, to_date, kind: holiday|exam|event|vacation, name }]
 *   overrides: [{ date, period_id, action: cancel|replace|add, subject, kind?, title?, room, note }]
 *   postings:  [{ from_date, to_date, posting }]   the student's clinical-posting rotation (II MBBS onwards)
 */
export const KIND = { L: 'Theory', P: 'Practical', T: 'SGT / Tutorial', C: 'Clinical', S: 'Self-study', F: 'Assessment', A: 'Family adoption', X: 'Activity' };
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
export const fmt12 = (t) => { let [h, m] = String(t).split(':').map(Number); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return `${h}:${String(m).padStart(2, '0')} ${ap}`; };
export const weekOfMonth = (d) => Math.ceil(d.getDate() / 7); // 1st Saturday = 1 ... 5th = 5
export const weekStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }; // Monday
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

// Holiday / exam / event covering this date. Sundays are always off. A holiday wins over other kinds.
export function dayInfo(date, calendar = []) {
  const s = iso(date);
  const hits = calendar.filter((c) => c.from_date <= s && s <= c.to_date);
  const off = hits.find((c) => c.kind === 'holiday' || c.kind === 'vacation');
  if (off) return { off: true, kind: off.kind, name: off.name };
  if (date.getDay() === 0) return { off: true, kind: 'sunday', name: 'Sunday' };
  return hits.length ? { off: false, kind: hits[0].kind, name: hits[0].name } : null;
}

// The day's timetable as rows in bell order: { period, start, end, brk?, slot?, span, covered? , override? }.
// A slot spanning several periods (dissection 11-1) appears once; the periods it covers are marked `covered`.
export function dayRows(date, tt) {
  const s = iso(date), dow = date.getDay(), nth = weekOfMonth(date);
  const periods = [...tt.periods].sort((a, b) => a.seq - b.seq);
  const live = (x) => x.weekday === dow && x.valid_from <= s && (!x.valid_to || x.valid_to >= s) && (!x.weeks || x.weeks.includes(nth));
  const ovr = (tt.overrides || []).filter((o) => o.date === s);
  const rows = [];
  let skip = 0;
  periods.forEach((p, i) => {
    if (skip > 0 && !p.is_break) { skip--; rows.push({ period: p, covered: true }); return; }
    if (p.is_break) { rows.push({ period: p, brk: p.label || 'Break', start: p.start_t, end: p.end_t }); return; }
    let slot = (tt.slots || []).filter((x) => x.period_id === p.id && live(x)).at(-1) || null;
    // clinical posting: the department for this date comes from the group's rotation
    const post = slot?.kind === 'C' && (tt.postings || []).find((x) => x.from_date <= s && s <= x.to_date);
    if (post) slot = { ...slot, title: post.posting };
    const o = ovr.find((x) => x.period_id === p.id);
    if (o?.action === 'cancel') slot = slot && { ...slot, cancelled: true, note: o.note };
    else if (o && (o.action === 'replace' || o.action === 'add')) slot = { ...(slot || {}), subject: o.subject, kind: o.kind || slot?.kind || 'L', title: o.title || null, room: o.room ?? slot?.room, span: 1, changed: true, note: o.note };
    const span = Math.max(1, slot?.span || 1);
    // the slot ends at the end of the last (non-break) period it covers
    let end = p.end_t, n = span - 1;
    for (let j = i + 1; n > 0 && j < periods.length; j++) if (!periods[j].is_break) { end = periods[j].end_t; n--; }
    skip = span - 1;
    rows.push({ period: p, slot, span, start: p.start_t, end });
  });
  return rows;
}

// Where `now` sits in a day: { current, next } rows (current may be a break), for the live card.
export function nowNext(rows, now) {
  const m = now.getHours() * 60 + now.getMinutes();
  const visible = rows.filter((r) => !r.covered && (r.brk || (r.slot && !r.slot.cancelled)));
  const current = visible.find((r) => m >= toMin(r.start) && m < toMin(r.end)) || null;
  const next = visible.find((r) => r.slot && toMin(r.start) > m) || null;
  return { current, next, before: visible.length > 0 && m < toMin(visible[0].start), over: visible.length > 0 && m >= toMin(visible.at(-1).end) };
}
export const status = (row, date, now) => {
  const a = iso(date), b = iso(now);
  if (a !== b) return a < b ? 'done' : 'future';
  const m = now.getHours() * 60 + now.getMinutes();
  return m >= toMin(row.end) ? 'done' : m >= toMin(row.start) ? 'now' : 'future';
};
