'use client';
import { useEffect, useMemo, useState } from 'react';
import { KIND, DAYS, iso, parseISO, fmt12, toMin, dayInfo, teachingDay, status, weekStart, addDays } from '@/lib/timetable';
import { short } from './Timetable';
import { DateBar, WeekGrid } from './WeekGrid';
import { Empty } from './ui';

/* Staff timetable (GET /api/teaching). My classes: the dated classes given to this person in the department's schedule.
 * Department: everyone's, with the yearly weekly timetable filling in whatever the schedule does not cover. */

// null until loaded, and for staff with nothing to show (no classes and no teaching department), so their menu stays as it was.
export function useTeaching() {
  const [data, setData] = useState(null);
  useEffect(() => {
    let on = true;
    const load = () => fetch('/api/teaching', { cache: 'no-store' }).then((r) => r.json()).then((j) => { if (on && j.ok) setData(j.classes.length || j.batches.length ? j : null); }).catch(() => {});
    load();
    window.addEventListener('focus', load);
    return () => { on = false; window.removeEventListener('focus', load); };
  }, []);
  return data;
}

export function TeachingTimetable({ data }) {
  const mineAll = useMemo(() => data.classes.filter((c) => c.mine), [data]);
  const [now, setNow] = useState(() => new Date());
  const [sel, setSel] = useState(() => new Date());
  const [who, setWho] = useState(mineAll.length ? 'mine' : 'dept');
  const [view, setView] = useState('week'); // 'day' opens from the calendar button or a day in the grid
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);

  const subj = useMemo(() => new Map(data.subjects.map((s) => [s.code, s])), [data]);
  const rowsOf = (d) => (dayInfo(d, data.calendar)?.off ? [] : teachingDay(d, data).filter((r) => who === 'dept' || r.mine));
  const ws = weekStart(sel), week = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  const today = iso(now), minutes = now.getHours() * 60 + now.getMinutes();
  const next = mineAll.find((c) => c.date > today || (c.date === today && toMin(c.end_t) > minutes));
  const last = mineAll.at(-1);
  const color = (code) => `var(--${subj.get(code)?.color || 'primary'})`;
  const props = { rowsOf, now, color, cal: data.calendar, who, subj };
  const gridDays = week.slice(0, 6).map((d) => ({ // Mon-Sat
    date: d, off: dayInfo(d, data.calendar)?.off ? dayInfo(d, data.calendar).name : null,
    items: rowsOf(d).map((r) => ({ key: r.key, start: r.start, end: r.end, color: color(r.subject), code: r.batch.split(' (')[0], name: r.topic || subj.get(r.subject)?.name || r.subject,
      tag: r.section ? `Batch ${r.section}` : KIND[r.kind], foot: r.teachers?.replaceAll('; ', ', '), cancelled: r.cancelled })),
  }));
  // hour columns from 9 to the last class of the week, with the 1 o'clock lunch hour
  const lastHour = Math.max(16, ...gridDays.flatMap((d) => d.items.map((x) => Math.ceil(toMin(x.end) / 60))));
  const hh = (h) => `${String(h).padStart(2, '0')}:00`;
  const cols = Array.from({ length: lastHour - 9 }, (_, i) => ({ start: hh(9 + i), end: hh(10 + i), brk: 9 + i === 13, title: 9 + i === 13 ? 'Lunch' : `Period ${i + (9 + i > 13 ? 0 : 1)}` }));

  return (
    <div className="section" style={{ gap: 16 }}>
      <DateBar date={sel} step={view === 'day' ? 'day' : 'week'} onPick={(d) => { setSel(d); setView('day'); }}
        onStep={(n) => setSel(n ? addDays(sel, n * (view === 'day' ? 1 : 7)) : new Date())} sub={`${short(week[0])} – ${short(week[5])}`}>
        <div className="tt-seg" role="group" aria-label="Whose classes">
          <button className={who === 'mine' ? 'on' : ''} aria-pressed={who === 'mine'} onClick={() => setWho('mine')}>My classes</button>
          <button className={who === 'dept' ? 'on' : ''} aria-pressed={who === 'dept'} onClick={() => setWho('dept')}>Department classes</button>
        </div>
        {view === 'day' ? <button className="btn btn-ghost btn-sm" onClick={() => setView('week')}>Back to week</button> : null}
      </DateBar>

      {who === 'mine' ? (
        <div className="card">
          {next ? <>
            <span className="tt-live idle">{next.date === today && toMin(next.start_t) <= minutes ? 'Now' : 'Next class'}</span>
            <div className="tt-big">{next.topic}</div>
            <div className="muted">{next.date === today ? 'Today' : `${DAYS[parseISO(next.date).getDay()]}, ${short(parseISO(next.date))}`} · {fmt12(next.start_t)} – {fmt12(next.end_t)} · {next.batch}{next.section ? ` · Batch ${next.section}` : ''}</div>
          </> : <p className="muted" style={{ margin: 0 }}>{last ? `No more classes in your name: the department's schedule ends for you on ${short(parseISO(last.date))}. The next month appears here once it is added.` : 'No classes are listed in your name yet. The department view shows the weekly timetable.'}</p>}
        </div>
      ) : null}

      {view === 'day' ? (
        <>
          <div className="card tt-weekcard">
            <div className="tt-strip">
              {week.map((d) => {
                const inf = dayInfo(d, data.calendar);
                return (
                  <button key={iso(d)} className={['tt-day', iso(d) === today ? 'today' : '', iso(d) === iso(sel) ? 'sel' : '', inf?.off ? 'off' : ''].join(' ')} onClick={() => setSel(d)}>
                    <small>{DAYS[d.getDay()].slice(0, 3)}</small><b>{d.getDate()}</b>
                  </button>
                );
              })}
            </div>
          </div>
          <Day date={sel} {...props} />
        </>
      ) : <WeekGrid days={gridDays} cols={cols} onDay={(d) => { setSel(d); setView('day'); }} />}

      {who === 'dept' ? <p className="muted small" style={{ margin: 0 }}>Classes marked “Weekly timetable” come from the yearly timetable; the department&apos;s dated schedule does not say who takes them.</p> : null}
    </div>
  );
}

function Day({ date, rowsOf, now, color, cal, who, subj }) {
  const inf = dayInfo(date, cal), rows = rowsOf(date);
  return (
    <div className="card">
      <div className="card-head"><div><h3>{DAYS[date.getDay()]}, {short(date)}</h3><p>{inf?.off ? inf.name : `${rows.length} ${rows.length === 1 ? 'class' : 'classes'}`}</p></div></div>
      {!rows.length ? <Empty msg={inf?.off ? 'No classes' : who === 'mine' ? 'No class in your name on this day' : 'No classes for the department on this day'} iconName="calendar" /> : (
        <div className="tt-list">
          {rows.map((r) => {
            const st = r.cancelled ? 'cancel' : status(r, date, now);
            const others = r.dated && who === 'mine' ? r.teachers?.includes(';') : r.teachers;
            return (
              <div key={r.key} className="tt-row"><div className="tt-time"><b>{fmt12(r.start)}</b>{fmt12(r.end)}</div>
                <div className={`tt-slot ${st}`} style={{ '--c': color(r.subject) }}>
                  <h4>{r.topic || subj.get(r.subject)?.name || r.subject}</h4>
                  {st === 'now' ? <span className="tt-flag">● Now</span> : null}
                  {r.cancelled ? <span className="tt-tag bad">Cancelled</span> : null}
                  {who === 'dept' && r.mine ? <span className="tt-tag">You</span> : null}
                  <span className="tt-tag">{KIND[r.kind]}</span>
                  {r.dated ? null : <span className="tt-tag">Weekly timetable</span>}
                  <p><b>{r.batch}</b>{r.section ? ` · Batch ${r.section}` : ''}{r.method ? ` · ${r.method}` : ''}{r.competency ? ` · ${r.competency}` : ''}</p>
                  {others ? <p>{r.teachers.replaceAll('; ', ', ')}</p> : null}
                  {r.note ? <p>{r.note}</p> : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
