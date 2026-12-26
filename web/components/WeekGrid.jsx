'use client';
import { useRef } from 'react';
import { DAYS, iso, parseISO, fmt12, gridPlace } from '@/lib/timetable';
import { Icon } from './Icon';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthTitle = (d) => `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;

/* Month title, then: calendar (pick any date), previous, Today, next. */
export function DateBar({ date, sub, onPick, onStep, step, children }) {
  const input = useRef(null);
  const open = () => { try { input.current.showPicker(); } catch (e) { input.current.focus(); input.current.click(); } };
  return (
    <div className="wk-bar">
      <div><h2>{monthTitle(date)}</h2>{sub ? <span className="muted">{sub}</span> : null}</div>
      <div className="wk-tools">
        {children}
        <div className="wk-cal">
          <button className="icon-btn" aria-label="Choose a date" title="Choose a date" onClick={open}><Icon name="calendar" /></button>
          <input ref={input} type="date" tabIndex={-1} aria-hidden="true" value={iso(date)} onChange={(e) => e.target.value && onPick(parseISO(e.target.value))} />
        </div>
        <div className="wk-nav">
          <button aria-label={`Previous ${step}`} onClick={() => onStep(-1)}>‹</button>
          <button onClick={() => onStep(0)}>Today</button>
          <button aria-label={`Next ${step}`} onClick={() => onStep(1)}>›</button>
        </div>
      </div>
    </div>
  );
}

/* One row for each day, one column for each period.
 *   cols: [{ start, end, title, brk? }]
 *   days: [{ date, off: 'holiday name' | null, items: [{ key, start, end, color, code, name, tag, foot, cancelled }] }] */
export function WeekGrid({ days, cols, onDay }) {
  const template = `76px ${cols.map((c) => (c.brk ? '56px' : 'minmax(0,1fr)')).join(' ')}`;
  const today = iso(new Date());
  return (
    <div className="wk-wrap">
      <div className="wk" style={{ minWidth: 80 + cols.length * 128 }}>
        <div className="wk-row wk-head" style={{ gridTemplateColumns: template }}>
          <div className="wk-day">Day</div>
          {cols.map((c) => <div key={c.start} className={c.brk ? 'wk-brk' : 'wk-col'}><b>{c.title}</b>{c.brk ? null : <span>{fmt12(c.start)} – {fmt12(c.end)}</span>}</div>)}
        </div>
        {days.map(({ date, off, items }) => {
          const { placed, lanes } = gridPlace(off ? [] : items, cols);
          return (
            <div key={iso(date)} className="wk-row" style={{ gridTemplateColumns: template }}>
              <button className={`wk-day${iso(date) === today ? ' today' : ''}`} style={{ gridRow: `1 / span ${lanes}` }} onClick={() => onDay(date)} title="Open this day">
                <span>{DAYS[date.getDay()].slice(0, 3)}</span><b>{date.getDate()}</b>
              </button>
              {off ? <div className="wk-off"><b>{off}</b> No classes</div> : <>
                {cols.map((c, i) => (c.brk ? <div key={c.start} className="wk-brk" style={{ gridColumn: i + 2, gridRow: `1 / span ${lanes}` }} /> : null))}
                {placed.map((x) => (
                  <div key={x.key} className={`wk-card${x.cancelled ? ' cancel' : ''}`} style={{ '--c': x.color, gridColumn: `${x.from + 2} / ${x.to + 3}`, gridRow: x.lane + 1 }}>
                    <div className="wk-top"><b>{x.code}</b>{x.tag ? <em>{x.tag}</em> : null}</div>
                    <p>{x.name}</p>
                    <small>{fmt12(x.start)} – {fmt12(x.end)}</small>
                    {x.foot ? <small>{x.foot}</small> : null}
                  </div>
                ))}
              </>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
