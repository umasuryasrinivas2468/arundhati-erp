'use client';
import { useEffect, useState } from 'react';
import ERP from '@/lib/erp';
import { Icon } from './Icon';
import { Badge, Empty } from './ui';

/* The biometric machines and every punch from the eSSL server, newest first (HR and Admin). Everything comes from
 * GET /api/punches, which also says when the sync last reported in. Refreshes every minute. */
const STALE_MIN = 15;                                 // the script reports every 5 minutes
const num = (n) => n.toLocaleString('en-IN');
const NO_FILTERS = () => ({ from: ERP.util.today(), to: ERP.util.today(), q: '', unmatched: '', page: 1 });

async function load(filters, signal) {
  const res = await fetch(`/api/punches?${new URLSearchParams(filters)}`, { cache: 'no-store', signal });
  const j = await res.json().catch(() => null);
  if (res.ok && j?.ok) return j;
  throw new Error(res.status === 401 ? 'Your session has ended. Please sign in again.' : res.status < 500 && j?.error ? j.error : 'The punches could not be loaded.');
}

function Devices({ data, stale, onPick }) {
  const list = data.devices, known = data.sync?.devicesAt, on = list.filter((d) => d.online).length;
  const status = (d) => (stale ? <Badge tone="muted" title="The eSSL server has stopped reporting, so the machine's state is not known">Unknown</Badge>
    : d.online ? <Badge tone="ok">Online</Badge> : <Badge tone="bad">Offline</Badge>);
  return (
    <div className="card">
      <div className="card-head"><div><h3>Devices</h3>
        <p>{!known ? 'Not reported yet' : stale ? `${num(list.length)} registered` : `${num(on)} of ${num(list.length)} online`}</p></div></div>
      <div className="table-scroll">
        <table>
          <thead><tr><th>Device</th><th>Status</th><th>Serial number</th><th>Location</th><th>Last contact</th><th>Last punch</th><th>Punches in these dates</th><th /></tr></thead>
          <tbody>
            {list.length ? list.map((d) => (
              <tr key={d.serial}>
                <td><b>{d.name}</b></td><td>{status(d)}</td>
                <td><span className="mono">{d.serial}</span></td><td>{d.location || '—'}</td>
                <td className="au-nowrap">{d.last_ping ? ERP.fmt.ago(d.last_ping) : 'Never'}</td>
                <td className="au-nowrap">{d.last_punch ? `${ERP.fmt.date(d.last_punch)}, ${d.last_punch.slice(11, 16)}` : '—'}</td>
                <td className="mono">{num(d.punches)}</td>
                <td><button className="btn btn-ghost btn-sm" aria-label={`Show punches from ${d.name}`} onClick={() => onPick(d.serial)}>Show logs</button></td>
              </tr>
            )) : <tr><td colSpan={8}><Empty iconName="clock" msg={known ? 'No devices are registered in eSSL. Add them there under Device Management, Device List.' : 'The eSSL server has not sent its device list yet'} /></td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function Punches() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [typed, setTyped] = useState('');             // the search box; applied after a short pause
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    setBusy(true);
    load(filters, ctl.signal)
      .then((d) => { setData(d); setError(''); setBusy(false); })
      .catch((e) => { if (!ctl.signal.aborted) { setError(e.message); setBusy(false); } });
    return () => ctl.abort();
  }, [filters, tick]);
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 60e3); return () => clearInterval(t); }, []);
  useEffect(() => {
    const q = typed.trim();
    if (q === filters.q) return undefined;
    const t = setTimeout(() => setFilters((f) => ({ ...f, q, page: 1 })), 300);
    return () => clearTimeout(t);
  }, [typed, filters.q]);

  const patch = (p) => setFilters((f) => ({ ...f, page: 1, ...p }));
  const at = data?.sync?.at, stale = at && Date.now() - new Date(at) > STALE_MIN * 60e3;

  return (
    <div className="section">
      {error ? (
        <div className="notice notice-bad au-error" role="alert"><Icon name="alert" size={16} /><div>{error}</div>
          <button className="btn btn-ghost btn-sm" onClick={() => setTick((n) => n + 1)}>Try again</button></div>
      ) : null}
      {data && !at ? <div className="notice notice-warn" role="status"><Icon name="alert" size={16} /><div>The eSSL server has not sent anything yet. Punches appear here once the sync is installed on it.</div></div> : null}
      {stale ? <div className="notice notice-bad" role="alert"><Icon name="alert" size={16} /><div>The eSSL server last reported {ERP.fmt.ago(at)}. Check that it is switched on and has internet; missed punches are sent when it is back.</div></div> : null}

      {data ? <Devices data={data} stale={stale || !at} onPick={setTyped} /> : null}

      <div className="card ld-filterbar">
        <label className="ld-in"><span>From</span><input type="date" value={filters.from} max={filters.to} onChange={(e) => e.target.value && patch({ from: e.target.value })} /></label>
        <label className="ld-in"><span>To</span><input type="date" value={filters.to} min={filters.from} onChange={(e) => e.target.value && patch({ to: e.target.value })} /></label>
        <label className="ld-in"><span>Show</span>
          <select value={filters.unmatched} onChange={(e) => patch({ unmatched: e.target.value })}>
            <option value="">All punches</option><option value="1">Codes not in CampusHub</option>
          </select></label>
      </div>

      <div className={`card${busy && data ? ' au-busy' : ''}`} aria-busy={busy}>
        <div className="card-head"><div><h3>Logs</h3>
          <p>{data ? `${num(data.total)} ${data.total === 1 ? 'punch' : 'punches'} from ${num(data.people)} ${data.people === 1 ? 'person' : 'people'}${at ? ` · last sync ${ERP.fmt.ago(at)}` : ''}` : 'Loading…'}</p></div>
          {data?.unmatched ? <Badge tone="warn" title="These eSSL codes match no employee, so their attendance is not filled">{num(data.unmatched)} {data.unmatched === 1 ? 'code' : 'codes'} not in CampusHub</Badge> : null}
        </div>
        <div className="table-tools">
          <label className="search"><Icon name="search" size={16} />
            <input type="search" aria-label="Search punches" placeholder="Name, code, department or device" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
        </div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Date</th><th>Time</th><th>Employee code</th><th>Name</th><th>Department</th><th>Device</th><th>In / out</th></tr></thead>
            <tbody>
              {data?.rows.length ? data.rows.map((r) => (
                <tr key={`${r.emp_code}|${r.punched_at}|${r.device}`}>
                  <td className="au-nowrap">{ERP.fmt.date(r.punched_at)}</td>
                  <td className="mono">{r.punched_at.slice(11, 19)}</td>
                  <td><span className="mono">{r.emp_code}</span></td>
                  <td>{r.emp_id ? <b>{r.name}</b> : <Badge tone="warn">Not in CampusHub</Badge>}{r.night ? <> <Badge tone="info" title="The shift crosses midnight, so attendance is not filled automatically">Night shift</Badge></> : null}</td>
                  <td>{r.dept_id || '—'}</td><td title={r.device}>{r.device_name || '—'}</td><td>{r.direction || '—'}</td>
                </tr>
              )) : <tr><td colSpan={7}><Empty iconName="clock" msg={data ? 'No punches for these dates' : error ? 'Nothing to show' : 'Loading…'} /></td></tr>}
            </tbody>
          </table>
        </div>
        {data ? <div className="table-foot">
          <span className="muted small">Page {data.page} of {data.pages}</span>
          <div className="pager">
            <button className="btn btn-ghost btn-sm" disabled={busy || data.page <= 1} onClick={() => patch({ page: data.page - 1 })}>Previous</button>
            <button className="btn btn-ghost btn-sm" disabled={busy || data.page >= data.pages} onClick={() => patch({ page: data.page + 1 })}>Next</button>
          </div>
        </div> : null}
      </div>
      <p className="muted small">Attendance is filled from these punches: first punch is in, last is out, under 4 hours is a half day. Excel uploads, regularized days and approved leave always win. Absences are not marked from punches unless that has been switched on.</p>
    </div>
  );
}
