'use client';
import { useEffect, useId, useRef, useState } from 'react';
import ERP from '@/lib/erp';
import { YEAR_ROMAN } from '@/lib/students';
import { LEVELS, INACTIVE_AFTER, toCsv } from '@/lib/usage';
import { Icon } from './Icon';
import { Badge, Empty, Stat } from './ui';
import { toast } from './Toast';

/* Active Users report: how often students and teaching staff open the portal. Admin and Principal see everyone;
 * a class coordinator (mine = the names of their classes) sees only their own students, which the server enforces.
 * Every number comes from GET /api/active-users; this page only shows it. */
const TABS = [{ id: 'students', label: 'Students' }, { id: 'faculty', label: 'Faculty' }];
const NO_FILTERS = { dept: '', year: '', section: '', level: '', search: '', page: 1 };
const LEVEL = Object.fromEntries(LEVELS.map((l) => [l.id, l]));
const num = (n) => n.toLocaleString('en-IN');
const dayLabel = (day, opts = { day: 'numeric', month: 'short' }) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...opts });
const longDay = (day) => dayLabel(day, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

async function getReport(who, filters, extra = {}, signal) {
  const q = new URLSearchParams({ who });
  for (const [k, v] of Object.entries({ ...filters, ...extra })) if (v) q.set(k, v);
  const res = await fetch(`/api/active-users?${q}`, { cache: 'no-store', signal });
  const j = await res.json().catch(() => null);
  if (res.ok && j?.ok) return j;
  throw new Error(res.status === 401 ? 'Your session has ended. Please sign in again.' : res.status === 403 ? j?.error || 'You may not open this report.' : 'The report could not be loaded.');
}

export function ActiveUsers({ mine = null }) {
  const [who, setWho] = useState('students');
  const [filters, setFilters] = useState(NO_FILTERS);
  const [typed, setTyped] = useState('');            // the search box; applied after a short pause
  const [got, setGot] = useState(null);              // { who, data }
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [tries, setTries] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const ctl = new AbortController();
    setBusy(true); setError('');
    getReport(who, filters, {}, ctl.signal)
      .then((data) => { setGot({ who, data }); setBusy(false); })
      .catch((e) => { if (!ctl.signal.aborted) { setError(e.message); setBusy(false); } });
    return () => ctl.abort();
  }, [who, filters, tries]);

  useEffect(() => {
    const search = typed.trim();
    if (search === filters.search) return undefined;
    const t = setTimeout(() => setFilters((f) => ({ ...f, search, page: 1 })), 300);
    return () => clearTimeout(t);
  }, [typed, filters.search]);

  const patch = (p) => setFilters((f) => ({ ...f, page: 1, ...p }));
  const clear = () => { setFilters(NO_FILTERS); setTyped(''); };
  const pickTab = (id) => { if (id !== who) { setWho(id); clear(); } };

  const students = who === 'students', people = students ? 'students' : 'teaching staff';
  const groupOf = (r) => (students ? [r.cls, r.section].filter(Boolean).join(' · ') : r.dept ? ERP.fmt.deptName(r.dept) : '') || '—';
  const deptLabel = (d) => (students ? d : ERP.fmt.deptName(d));
  const data = got?.who === who ? got.data : null;   // never show one tab's numbers under the other
  const filtered = Object.entries(filters).some(([k, v]) => k !== 'page' && v);

  const exportCsv = async () => {
    setSaving(true);
    try {
      const all = await getReport(who, { ...filters, page: 1 }, { all: 1 });
      const csv = toCsv([students ? 'Roll number' : 'Employee ID', 'Name', students ? 'Class' : 'Department', ...(students ? ['Section', 'Coordinator'] : []), `Days active (last ${all.days})`, 'Last seen', 'Days this month', 'Usage', 'Account'],
        all.rows.map((r) => [r.id, r.name, students ? r.cls : deptLabel(r.dept), ...(students ? [r.section, r.coordinator] : []), r.active, r.last || 'Not seen', r.month, LEVEL[r.level].label, r.suspended ? 'Suspended' : 'Active']));
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `active_${who}_${all.today}.csv` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(`Downloaded ${num(all.rows.length)} ${all.rows.length === 1 ? 'row' : 'rows'}`);
    } catch (e) { toast(e.message, 'bad'); }
    setSaving(false);
  };

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        {mine ? <h2>{mine.join(', ')}</h2> : <div className="tabs" role="tablist" aria-label="Who to show">
          {TABS.map((t) => <button key={t.id} role="tab" aria-selected={who === t.id} className={who === t.id ? 'active' : ''} onClick={() => pickTab(t.id)}>{t.label}</button>)}
        </div>}
        <span className="muted small">Counts days with at least one visit, not time spent.</span>
      </div>

      {data && (!mine || [data.options.depts, data.options.years, data.options.sections].some((o) => o.length > 1) || filtered) ? (
        <div className="card ld-filterbar">
          <Pick label="Department" all="All departments" value={filters.dept} options={data.options.depts} text={deptLabel} onChange={(dept) => patch({ dept, year: '', section: '' })} />
          {students ? <>
            <Pick label="Year" all="All years" value={filters.year} options={data.options.years} text={(y) => `${YEAR_ROMAN[y] || y} year`} onChange={(year) => patch({ year, section: '' })} />
            <Pick label="Section" all="All sections" value={filters.section} options={data.options.sections} onChange={(section) => patch({ section })} />
          </> : null}
          {filtered ? <button className="btn btn-ghost" onClick={clear}>Clear filters</button> : null}
        </div>
      ) : null}

      {error ? (
        <div className="notice notice-bad au-error" role="alert"><Icon name="alert" size={16} /><div>{error}</div>
          <button className="btn btn-ghost btn-sm" onClick={() => setTries((n) => n + 1)}>Try again</button></div>
      ) : null}
      {!data && !error ? <div className="card" role="status"><Empty iconName="clock" msg="Loading the report…" /></div> : null}

      {data ? (
        <div className={`section${busy ? ' au-busy' : ''}`} aria-busy={busy}>
          <Tiles t={data.totals} />
          <DailyChart key={who} daily={data.daily} people={people} start={data.start} />
          <div className="card">
            <div className="card-head">
              <div><h3>{students ? 'Students' : 'Teaching staff'}</h3>
                <p>{num(data.count)} {data.count === 1 ? 'person' : 'people'} · never seen first, then longest gone</p></div>
              <button className="btn btn-primary btn-sm" disabled={!data.count || saving} onClick={exportCsv}><Icon name="download" size={15} /> {saving ? 'Preparing…' : 'Download CSV'}</button>
            </div>
            <div className="table-tools">
              <label className="search"><Icon name="search" size={16} />
                <input type="search" aria-label="Search by name or number" placeholder={students ? 'Name or roll number' : 'Name or employee ID'} value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
              <div className="tabs ld-tabs" role="group" aria-label="Usage level">
                <button className={filters.level ? '' : 'active'} aria-pressed={!filters.level} onClick={() => patch({ level: '' })}>All</button>
                {LEVELS.map((l) => <button key={l.id} className={filters.level === l.id ? 'active' : ''} aria-pressed={filters.level === l.id} onClick={() => patch({ level: l.id })}>{l.label}<em>{num(data.levels[l.id])}</em></button>)}
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead><tr>
                  <th>{students ? 'Roll number' : 'Employee ID'}</th><th>Name</th><th>{students ? 'Class' : 'Department'}</th>
                  <th className="r">Days active</th><th>Last seen</th><th className="r">Days this month</th><th>Usage</th>
                </tr></thead>
                <tbody>
                  {data.rows.length ? data.rows.map((r) => (
                    <tr key={r.id}>
                      <td><span className="mono">{r.id}</span></td>
                      <td><b>{r.name}</b>{r.suspended ? <> <Badge tone="muted">Suspended</Badge></> : null}</td>
                      <td className="au-nowrap">{groupOf(r)}{r.coordinator && !mine ? <small className="muted au-coord">{r.coordinator}</small> : null}</td>
                      <td className="r au-nowrap">{r.active} <span className="muted">of {data.days}</span></td>
                      <td className="au-nowrap">{r.last ? (r.last === data.today ? 'Today' : longDay(r.last)) : <span className="muted">Not seen</span>}</td>
                      <td className="r">{r.month}</td>
                      <td><Badge tone={LEVEL[r.level].tone}>{LEVEL[r.level].label}</Badge></td>
                    </tr>
                  )) : <tr><td colSpan={7}><Empty msg={filtered ? `No ${people} match these filters` : `No ${people} on the list yet`} /></td></tr>}
                </tbody>
              </table>
            </div>
            <div className="table-foot">
              <span className="muted small">Page {data.page} of {data.pages}</span>
              <div className="pager">
                <button className="btn btn-ghost btn-sm" disabled={busy || data.page <= 1} onClick={() => patch({ page: data.page - 1 })}>Previous</button>
                <button className="btn btn-ghost btn-sm" disabled={busy || data.page >= data.pages} onClick={() => patch({ page: data.page + 1 })}>Next</button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className="card au-help">
        <h3>How to read this</h3>
        <p>Counts days with at least one visit, not time spent. A portal left open on screen counts as a visit. Days follow India time.</p>
        <dl>{LEVELS.map((l) => <div key={l.id}><dt><Badge tone={l.tone}>{l.label}</Badge></dt><dd>{l.rule}</dd></div>)}</dl>
        <p>Usage looks at the last 30 days including today{data?.start ? (data.days < 30 ? `. Tracking began on ${longDay(data.start)}, so for now it divides by ${data.days} ${data.days === 1 ? 'day' : 'days'}` : '') : '. Tracking has not recorded a visit yet'}. Inactive is checked first.</p>
        <p><b>Left out:</b> {students
          ? 'students who have left the college. Suspended students stay on the list with a label.'
          : 'office, shared, demo and developer logins, resigned or suspended staff, and non-teaching staff. Teaching staff means department heads, the Principal, the Dean and doctors. Someone whose job title is only “Staff” is not counted.'}</p>
      </div>
    </>
  );
}

function Pick({ label, all, value, options, text = (x) => x, onChange }) {
  return (
    <label className="ld-in"><span>{label}</span>
      <select value={value} disabled={!options.length} onChange={(e) => onChange(e.target.value)}>
        <option value="">{options.length ? all : 'None'}</option>
        {options.map((o) => <option key={o} value={o}>{text(o)}</option>)}
      </select>
    </label>
  );
}

function Tiles({ t }) {
  const pct = (n) => (t.roll ? `${Math.round((n / t.roll) * 100)}% of total` : '—');
  return (
    <div className="cards au-tiles">
      <Stat label="On the roll" value={num(t.roll)} sub={pct(t.roll)} iconName="users" />
      <Stat label="Active today" value={num(t.today)} sub={pct(t.today)} iconName="check" tone="ok" />
      <Stat label="Active in 7 days" value={num(t.week)} sub={pct(t.week)} iconName="calendar" tone="ok" />
      <Stat label="Active in 30 days" value={num(t.month)} sub={pct(t.month)} iconName="calendar" tone="info" />
      <Stat label={`Inactive over ${INACTIVE_AFTER} days`} value={num(t.inactive)} sub={pct(t.inactive)} iconName="alert" tone="bad" />
      <Stat label="No login this month" value={num(t.noneThisMonth)} sub={pct(t.noneThisMonth)} iconName="x" tone="warn" />
    </div>
  );
}

// A round axis top with whole-number steps (people are never fractional).
function axis(max) {
  const raw = Math.max(1, max) / 4, pow = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw && Number.isInteger(s)) || Math.ceil(raw));
  return Array.from({ length: Math.ceil(Math.max(1, max) / step) + 1 }, (_, i) => i * step);
}

function DailyChart({ daily, people, start }) {
  const box = useRef(null), titleId = useId();
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState(null);
  const [table, setTable] = useState(false);
  const shown = !table && daily.length > 0;
  useEffect(() => {
    if (!shown || !box.current) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, [shown]);

  const H = 230, L = 40, R = 14, T = 14, B = 28, last = daily.length - 1;
  const ticks = axis(Math.max(0, ...daily.map((d) => d.n))), top = ticks.at(-1);
  const x = (i) => (last ? L + (i / last) * (width - L - R) : (L + width - R) / 2), y = (n) => T + (1 - n / top) * (H - T - B);
  const every = Math.max(1, Math.ceil(daily.length / Math.max(2, Math.floor((width - L - R) / 70))));
  const i = at == null ? null : Math.min(at, last), hit = i == null ? null : daily[i];
  const move = (e) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setAt(Math.max(0, Math.min(last, Math.round(((px - L) / (width - L - R)) * last))));
  };
  const key = (e) => {
    const to = { ArrowLeft: (i ?? last + 1) - 1, ArrowRight: (i ?? -1) + 1, Home: 0, End: last }[e.key];
    if (to == null) return;
    e.preventDefault(); setAt(Math.max(0, Math.min(last, to)));
  };

  return (
    <div className="card">
      <div className="card-head">
        <div><h3 id={titleId}>People per day</h3><p>{people[0].toUpperCase() + people.slice(1)} who opened the portal, last 30 complete days. Today is not included.</p></div>
        {daily.length ? <button className="btn btn-ghost btn-sm" aria-pressed={table} onClick={() => setTable((v) => !v)}>{table ? 'Show as chart' : 'Show as table'}</button> : null}
      </div>
      {!daily.length ? <Empty iconName="chart" msg={start ? 'Tracking began today. The first full day appears tomorrow.' : 'No visits recorded yet'} />
        : table ? (
          <div className="table-scroll au-days"><table aria-labelledby={titleId}>
            <thead><tr><th>Day</th><th className="r">People</th></tr></thead>
            <tbody>{[...daily].reverse().map((d) => <tr key={d.day}><td>{longDay(d.day)}</td><td className="r">{num(d.n)}</td></tr>)}</tbody>
          </table></div>
        ) : (
          <div className="au-chart" ref={box} style={{ height: H }}>
            {width > 0 ? (
              <svg width={width} height={H} role="img" tabIndex={0} aria-label={`Line chart, ${daily.length} days. ${hit ? `${longDay(hit.day)}: ${hit.n} people.` : 'Use the arrow keys to read each day.'}`}
                onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}>
                {ticks.map((n) => <g key={n}><line className="au-grid" x1={L} x2={width - R} y1={y(n)} y2={y(n)} /><text x={L - 8} y={y(n) + 4} textAnchor="end">{num(n)}</text></g>)}
                {daily.map((d, k) => ((last - k) % every === 0 ? <text key={d.day} x={x(k)} y={H - 8} textAnchor={k === last && last ? 'end' : 'middle'}>{dayLabel(d.day)}</text> : null))}
                {hit ? <line className="au-cross" x1={x(i)} x2={x(i)} y1={T} y2={H - B} /> : null}
                <path className="au-line" d={daily.map((d, k) => `${k ? 'L' : 'M'}${x(k)},${y(d.n)}`).join('')} />
                {hit || !last ? <circle className="au-dot" r="5" cx={x(i ?? 0)} cy={y((hit || daily[0]).n)} /> : null}
              </svg>
            ) : null}
            {hit ? <div className="au-tip" style={{ left: Math.max(70, Math.min(width - 70, x(i))), top: y(hit.n) < 70 ? y(hit.n) + 14 : y(hit.n) - 62 }}><b>{num(hit.n)} {hit.n === 1 ? 'person' : 'people'}</b><small>{longDay(hit.day)}</small></div> : null}
          </div>
        )}
    </div>
  );
}
