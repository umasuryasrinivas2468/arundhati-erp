'use client';
/* Student timetable: live "now" card, week strip, day list / week grid, holidays. Data: GET /api/timetable;
 * every date is resolved with lib/timetable.js (weekly pattern + "which Saturday" rules + calendar + one-off changes). */
import { useEffect, useMemo, useState } from 'react';
import ERP from '@/lib/erp';
import { Icon } from './Icon';
import { Empty } from './ui';
import { KIND, DAYS, iso, parseISO, toMin, fmt12, dayInfo, dayRows, nowNext, status, weekStart, addDays } from '@/lib/timetable';

const ABBR = { L: 'Lecture', SGL: 'Small-group learning', SGD: 'Small-group discussion', SDL: 'Self-directed learning', FA: 'Formative assessment',
  AETCOM: 'Attitude, Ethics & Communication', DVL: 'Dermatology, Venereology & Leprosy' };

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const short = (d) => `${d.getDate()} ${MON[d.getMonth()]}`;
const ORD = ['', '1st', '2nd', '3rd', '4th', '5th'];

// The last /api/timetable answer, shared by the Timetable and Courses pages: switching between them is instant.
// Kept per signed-in user, for 5 minutes; a failed answer is not kept.
let cached = null; // { who, at, p }
export function fetchTimetable(fresh = false) {
  const who = ERP.auth.current()?.empId;
  if (!fresh && cached && cached.who === who && Date.now() - cached.at < 5 * 60e3) return cached.p;
  const p = fetch('/api/timetable', { cache: 'no-store' }).then((r) => r.json());
  const mine = (cached = { who, at: Date.now(), p });
  p.then((j) => { if (!j.ok && cached === mine) cached = null; }, () => { if (cached === mine) cached = null; });
  return p;
}

export function Timetable() {
  const [tt, setTt] = useState(null);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(() => new Date());
  const [sel, setSel] = useState(() => new Date());
  const [view, setView] = useState('day');

  useEffect(() => {
    let live = true;
    const load = (fresh) => fetchTimetable(fresh === true)
      .then((j) => { if (!live) return; if (j.ok) { setTt(j); setErr(''); } else setErr(j.error || 'Could not load the timetable'); })
      .catch(() => live && setErr('Could not load the timetable'));
    load();
    const refresh = () => load(true); // back to the tab: pick up changes in the background
    window.addEventListener('focus', refresh);
    const tick = setInterval(() => setNow(new Date()), 30000); // the "now" highlight moves on its own
    return () => { live = false; window.removeEventListener('focus', refresh); clearInterval(tick); };
  }, []);

  const subj = useMemo(() => new Map((tt?.subjects || []).map((s) => [s.code, s])), [tt]);
  if (err) return <div className="card"><Empty msg={err} iconName="calendar" /></div>;
  if (!tt) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading your timetable…</p></div>;
  if (!tt.batch || !tt.slots.length) return <div className="card"><Empty msg="Your class timetable has not been published yet. It will appear here as soon as the college adds it." iconName="calendar" /></div>;

  const name = (code) => subj.get(code)?.name || code;
  const color = (code) => `var(--${subj.get(code)?.color || 'primary'})`;
  const label = (s) => (s.kind === 'A' ? s.title : s.kind === 'F' ? `${s.title || 'Assessment'} · ${name(s.subject)}` : s.title ? `${name(s.subject)} · ${s.title}` : name(s.subject));
  const cal = tt.calendar;

  const ws = weekStart(sel);
  const week = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  const go = (d) => { setSel(d); };

  return (
    <div className="section" style={{ gap: 16 }}>
      <div className="tt-head">
        <div>
          <b>{tt.batch.label}</b>
          <span className="muted">{tt.batch.phase ? ` · ${tt.batch.phase}` : ''}{tt.section ? ` · Practical batch ${tt.section.name} (roll ${tt.section.from}–${tt.section.to})` : ''}{(tt.groups || (tt.group ? [tt.group] : [])).map((g) => ` · Clinical group ${g.name} (roll ${g.from}–${g.to})`).join('')}</span>
        </div>
        <div className="tt-seg">
          <button className={view === 'day' ? 'on' : ''} onClick={() => setView('day')}>Day</button>
          <button className={view === 'week' ? 'on' : ''} onClick={() => setView('week')}>Week</button>
        </div>
      </div>

      <NowCard tt={tt} now={now} label={label} name={name} cal={cal} />

      <div className="card tt-weekcard">
        <div className="tt-nav">
          <button className="icon-btn" aria-label="Previous week" onClick={() => go(addDays(sel, -7))}>‹</button>
          <b>{short(week[0])} – {short(week[6])} {week[6].getFullYear()}</b>
          <button className="icon-btn" aria-label="Next week" onClick={() => go(addDays(sel, 7))}>›</button>
          {iso(weekStart(now)) !== iso(ws) || iso(sel) !== iso(now) ? <button className="btn btn-ghost btn-sm" onClick={() => go(new Date())}>Today</button> : null}
        </div>
        <div className="tt-strip">
          {week.map((d) => {
            const inf = dayInfo(d, cal);
            const cls = ['tt-day', iso(d) === iso(now) ? 'today' : '', iso(d) === iso(sel) ? 'sel' : '', inf?.off ? 'off' : ''].join(' ');
            return (
              <button key={iso(d)} className={cls} onClick={() => { setSel(d); setView('day'); }} title={inf?.name || ''}>
                {inf && !inf.off ? <i className="dot ev" /> : inf?.off && inf.kind !== 'sunday' ? <i className="dot" /> : null}
                <small>{DAYS[d.getDay()].slice(0, 3)}</small><b>{d.getDate()}</b>
              </button>
            );
          })}
        </div>
      </div>

      {view === 'day' ? <DayView date={sel} tt={tt} now={now} label={label} color={color} cal={cal} /> : <WeekView week={week} tt={tt} now={now} label={label} color={color} name={name} cal={cal} />}

      <div className="tt-two">
        <Calendar cal={cal} now={now} />
        <div className="card">
          <div className="card-head"><div><h3>Subjects</h3><p>Colour key</p></div></div>
          <div className="tt-legend">
            {[...new Set(tt.slots.map((s) => s.subject))].map((c) => <span key={c}><i style={{ background: color(c) }} />{name(c)}</span>)}
          </div>
          <p className="muted small" style={{ margin: '12px 0 0' }}>Saturdays and some afternoons change with the week of the month; pick a date above to see that day.</p>
          {(() => { // the sheets' teaching-mode abbreviations, only those this timetable uses
            const used = Object.entries(ABBR).filter(([k]) => tt.slots.some((s) => new RegExp(`\\b${k}\\b`).test(s.title || '')));
            return used.length ? <p className="muted small" style={{ margin: '8px 0 0' }}>{used.map(([k, v]) => <span key={k} style={{ marginRight: 12 }}><b>{k}</b> {v}</span>)}</p> : null;
          })()}
        </div>
      </div>
      {tt.postings?.length ? <Postings list={tt.postings} now={now} groups={tt.groups || [tt.group]} /> : null}
    </div>
  );
}

function Postings({ list, now, groups }) {
  const today = iso(now), many = groups.filter(Boolean).length > 1;
  // the sheet splits each month in two halves; join neighbouring halves with the same department (and group)
  const rows = list.reduce((a, p) => {
    const last = a.at(-1);
    if (last && last.posting === p.posting && last.group === p.group && iso(addDays(parseISO(last.to_date), 1)) === p.from_date) last.to_date = p.to_date;
    else a.push({ ...p });
    return a;
  }, []);
  return (
    <div className="card">
      <div className="card-head"><div><h3>Clinical postings</h3><p>Group {groups.filter(Boolean).map((g) => g.name).join(' and ')}</p></div></div>
      <ul className="tt-hl">
        {rows.map((p) => (
          <li key={`${p.from_date}-${p.group}`} className={p.to_date < today ? 'past' : ''}>
            <span className="d">{short(parseISO(p.from_date))} – {short(parseISO(p.to_date))}</span>
            <span className="n">{p.posting}{many && p.group ? <span className="muted"> · group {p.group}</span> : null}</span>
            {p.from_date <= today && today <= p.to_date ? <span className="k event">Now</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function NowCard({ tt, now, label, name, cal }) {
  const inf = dayInfo(now, cal);
  let left;
  if (inf?.off) {
    left = <><span className="tt-live off">{inf.kind === 'sunday' ? 'Weekly off' : 'Holiday'}</span><div className="tt-big">{inf.name}</div><div className="muted">No classes today.</div></>;
  } else {
    const rows = dayRows(now, tt), { current, next, before, over } = nowNext(rows, now);
    const m = now.getHours() * 60 + now.getMinutes();
    if (current?.slot) {
      const a = toMin(current.start), b = toMin(current.end), pct = Math.round(((m - a) / (b - a)) * 100);
      left = (
        <>
          <span className="tt-live"><i />Live now</span>
          <div className="tt-big">{label(current.slot)}</div>
          <div className="muted">{KIND[current.slot.kind]}{current.slot.room ? ` · ${current.slot.room}` : ''}{current.slot.faculty ? ` · ${current.slot.faculty}` : ''}</div>
          <div className="tt-bar"><b style={{ width: `${pct}%` }} /></div>
          <div className="muted small">{fmt12(current.start)} – {fmt12(current.end)} · {b - m} min left{next ? ` · next: ${name(next.slot.subject)} at ${fmt12(next.start)}` : ''}</div>
        </>
      );
    } else if (current?.brk) {
      left = <><span className="tt-live idle">{current.brk}</span><div className="tt-big">{current.brk} break</div><div className="muted">Ends {fmt12(current.end)}{next ? ` · next: ${label(next.slot)}` : ''}</div></>;
    } else if (next) {
      left = <><span className="tt-live idle">{before ? 'Before classes' : 'Free period'}</span><div className="tt-big">Next: {label(next.slot)}</div><div className="muted">{fmt12(next.start)} · in {toMin(next.start) - m} min</div></>;
    } else {
      left = <><span className="tt-live idle">{over ? 'Done for today' : 'No classes'}</span><div className="tt-big">{over ? 'Classes are over for today' : 'No classes scheduled today'}</div></>;
    }
    if (inf && !inf.off) left = <>{left}<div className="tt-note"><Icon name="alert" size={14} /> {inf.name}</div></>;
  }
  let nd = addDays(now, 1);
  for (let i = 0; i < 30 && dayInfo(nd, cal)?.off; i++) nd = addDays(nd, 1);
  const nh = cal.find((c) => (c.kind === 'holiday' || c.kind === 'vacation') && c.to_date > iso(now));
  return (
    <div className="card tt-now">
      <div>{left}</div>
      <div className="tt-clockcol">
        <div className="tt-clock">{now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}</div>
        <div className="muted">{DAYS[now.getDay()]}, {short(now)} {now.getFullYear()} · {ORD[Math.ceil(now.getDate() / 7)]} {DAYS[now.getDay()].slice(0, 3)} of the month</div>
        <div className="muted small" style={{ marginTop: 10 }}>Next working day: <b>{DAYS[nd.getDay()].slice(0, 3)} {short(nd)}</b></div>
        {nh ? <div className="muted small">Next holiday: <b>{nh.name}</b> · {short(parseISO(nh.from_date))}</div> : null}
      </div>
    </div>
  );
}

function DayView({ date, tt, now, label, color, cal }) {
  const inf = dayInfo(date, cal);
  if (inf?.off) {
    return (
      <div className="tt-banner off"><span className="ic"><Icon name="calendar" size={26} /></span>
        <div><h3>{inf.name}</h3><p>{DAYS[date.getDay()]}, {short(date)} — no classes.{inf.kind === 'sunday' ? ' Weekly off.' : ' Holiday as per the academic calendar.'}</p></div></div>
    );
  }
  const rows = dayRows(date, tt).filter((r) => !r.covered);
  const n = rows.filter((r) => r.slot && !r.slot.cancelled).length;
  return (
    <>
      {inf ? <div className="tt-banner ev"><span className="ic"><Icon name="alert" size={22} /></span><div><h3>{inf.name}</h3><p>{inf.kind === 'exam' ? 'Exam period: the regular timetable may change; watch the announcements.' : 'College event.'}</p></div></div> : null}
      <div className="card">
        <div className="card-head"><div><h3>{DAYS[date.getDay()]}, {short(date)}</h3><p>{n} session{n === 1 ? '' : 's'}{date.getDay() === 6 ? ` · ${ORD[Math.ceil(date.getDate() / 7)]} Saturday of the month` : ''}</p></div></div>
        <div className="tt-list">
          {rows.map((r) => {
            const time = <div className="tt-time"><b>{fmt12(r.start)}</b>{fmt12(r.end)}</div>;
            if (r.brk) return <div key={r.period.id} className="tt-row">{time}<div className={`tt-slot brk ${status(r, date, now) === 'now' ? 'now' : ''}`}><h4>{r.brk}</h4></div></div>;
            if (!r.slot) return <div key={r.period.id} className="tt-row">{time}<div className="tt-slot free"><h4>Free</h4></div></div>;
            const st = status(r, date, now), s = r.slot;
            return (
              <div key={r.period.id} className="tt-row">{time}
                <div className={`tt-slot ${s.cancelled ? 'cancel' : st}`} style={{ '--c': color(s.subject) }}>
                  <h4>{label(s)}</h4>
                  {st === 'now' && !s.cancelled ? <span className="tt-flag">● Now</span> : null}
                  {s.cancelled ? <span className="tt-tag bad">Cancelled</span> : null}
                  {s.changed ? <span className="tt-tag">Changed</span> : null}
                  <span className="tt-tag">{KIND[s.kind]}</span>
                  {s.room ? <span className="tt-tag">{s.room}</span> : null}
                  {s.faculty ? <p>{s.faculty}</p> : null}
                  {s.note ? <p>{s.note}</p> : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

function WeekView({ week, tt, now, label, color, cal }) {
  const days = week.slice(0, 6); // Mon-Sat
  const per = days.map((d) => ({ d, inf: dayInfo(d, cal), rows: dayRows(d, tt) }));
  const periods = [...tt.periods].sort((a, b) => a.seq - b.seq);
  return (
    <div className="card">
      <div className="card-head"><div><h3>Week view</h3><p>{short(week[0])} – {short(week[5])}</p></div></div>
      <div className="tt-gridwrap">
        <table className="tt-grid">
          <thead><tr><th />{days.map((d) => <th key={iso(d)} className={iso(d) === iso(now) ? 'today' : ''}>{DAYS[d.getDay()].slice(0, 3)}<small>{short(d)}</small></th>)}</tr></thead>
          <tbody>
            {periods.map((p, i) => {
              const head = <td className="rowh"><b>{fmt12(p.start_t)}</b>{fmt12(p.end_t)}</td>;
              if (p.is_break) return <tr key={p.id}>{head}<td className="brk" colSpan={6}>{p.label || 'Break'}</td></tr>;
              return (
                <tr key={p.id}>{head}
                  {per.map(({ d, inf, rows }) => {
                    if (inf?.off) return <td key={iso(d)} className="off">{i === 0 ? inf.name : ''}</td>;
                    const r = rows[i];
                    if (r.covered) return null;
                    if (!r.slot) return <td key={iso(d)} className="empty" rowSpan={r.span} />;
                    const live = status(r, d, now) === 'now';
                    return (
                      <td key={iso(d)} rowSpan={r.span} className={`${live ? 'now' : ''}${r.slot.cancelled ? ' cancel' : ''}`} style={{ '--c': color(r.slot.subject) }}>
                        <b>{label(r.slot)}</b><small>{KIND[r.slot.kind]}{r.span > 1 ? ` · ${fmt12(r.start)}–${fmt12(r.end)}` : ''}</small>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Calendar({ cal, now }) {
  const today = iso(now);
  const list = cal.filter((c) => c.to_date >= today);
  return (
    <div className="card">
      <div className="card-head"><div><h3>Holidays &amp; academic calendar</h3><p>Upcoming</p></div></div>
      {list.length ? (
        <ul className="tt-hl">
          {list.map((c) => (
            <li key={c.from_date + c.name}>
              <span className="d">{short(parseISO(c.from_date))}{c.to_date !== c.from_date ? ` – ${short(parseISO(c.to_date))}` : ''}</span>
              <span className="n">{c.name}</span><span className={`k ${c.kind}`}>{c.kind}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted small" style={{ margin: 0 }}>No holidays have been added yet. Sundays are off; the college&apos;s academic calendar will appear here once it is published.</p>}
    </div>
  );
}

export default Timetable;
