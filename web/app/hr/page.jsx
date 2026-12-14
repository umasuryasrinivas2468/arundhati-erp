'use client';
/* CampusHub AIMS — HR portal: employees, performance, documents, attendance, regularizations and leave
 * reports. Calculations live in lib/hr.js; the server limits what the HR role may read and change. */
import { useReducer, useState } from 'react';
import ERP from '@/lib/erp';
import { useErp, useRequireRole } from '@/lib/ErpProvider';
import { Shell, goSection } from '@/components/Shell';
import { Icon } from '@/components/Icon';
import { Stat, Empty, Avatar } from '@/components/ui';
import { DataTable } from '@/components/DataTable';
import { Announcements } from '@/components/leaders';
import { openModal, confirmBox } from '@/components/Modal';
import { toast } from '@/components/Toast';
import { downloadXlsx } from '@/lib/xlsx';
import { FileLink, FilePick, RegBadge } from '@/components/hr';
import * as H from '@/lib/hr';

const U = ERP.util, F = ERP.fmt;

// ---------- small helpers ----------
// Filter state that survives switching sections (module scope, per screen).
const mem = {};
function useKept(key, init) {
  const [, bump] = useReducer((x) => x + 1, 0);
  // Defaults first, then anything set earlier (including patches from dashboard links via go()).
  if (!mem[key]?.__init) mem[key] = { ...init(), ...(mem[key] || {}), __init: true };
  const st = mem[key];
  return [st, (patch) => { Object.assign(st, patch); bump(); }];
}
const go = (section, key, patch) => { if (key) mem[key] = { ...(mem[key] || {}), ...patch }; goSection(section); };

const deptCode = (u) => u?.dept || '—';
const typeLabel = (t) => t || 'full-time';
const StatusPill = ({ u }) => { const m = H.statusMeta(H.empStatus(u)); return <span className={`badge badge-${m.tone}`}>{m.id}</span>; };
const Stars = ({ n }) => <span className="stars" title={`${n} of 5`}>{'★'.repeat(n)}{'☆'.repeat(5 - n)}</span>;
const nz = (n, cls) => (n ? <span className={cls}>{n}</span> : <span className="muted">0</span>);
const Person = ({ u, sub }) => (
  <button type="button" className="person-cell link-reset" onClick={() => openEmployee(u.empId)}>
    <Avatar name={u.name} size={30} /><div><b className="link">{u.name}</b><small>{sub ?? u.empId}</small></div>
  </button>
);
function downloadCsv(filename, headers, rows) {
  const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const blob = new Blob([[headers, ...rows].map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const yearsWithLeave = () => {
  const ys = new Set([String(new Date().getFullYear())]);
  ERP.leaves.all().forEach((l) => ys.add(l.from.slice(0, 4)));
  return [...ys].sort().reverse();
};
const deptsOf = (list) => [...new Set(list.map((u) => u.dept).filter(Boolean))].sort();
function DeptSelect({ value, onChange, list }) {
  return (
    <label className="field"><span>Department</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All departments ({list.length})</option>
        {deptsOf(list).map((d) => <option key={d} value={d}>{F.deptName(d)} ({list.filter((u) => u.dept === d).length})</option>)}
      </select>
    </label>
  );
}
const SearchBox = ({ value, onChange, placeholder = 'Name or employee code' }) => (
  <label className="search"><Icon name="search" size={16} /><input type="search" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /></label>
);
const matches = (u, q) => !q || `${u.name} ${u.empId} ${u.email || ''} ${u.dept || ''} ${u.designation || ''}`.toLowerCase().includes(q.trim().toLowerCase());

// ---------- regularization approve / reject ----------
function decide(r, me, action) {
  const u = ERP.users.byEmp(r.empId);
  if (action === 'approve') {
    try { ERP.regularizations.act(r.id, me, 'approve'); toast(`Approved — ${F.date(r.date)} marked present for ${u?.name || r.empId}`); } catch (ex) { toast(ex.message, 'bad'); }
    return;
  }
  confirmBox('Reject request', `Reject ${u?.name || r.empId}'s regularization for ${F.date(r.date)}?`, { okLabel: 'Reject', tone: 'danger', withRemark: true }).then((res) => {
    if (!res) return;
    try { ERP.regularizations.act(r.id, me, 'reject', res.remark); toast('Request rejected'); } catch (ex) { toast(ex.message, 'bad'); }
  });
}
function RegItem({ r, me, compact = false }) {
  const u = ERP.users.byEmp(r.empId) || { name: r.empId, empId: r.empId };
  const pending = r.status === ERP.regularizations.STATE.PENDING;
  return (
    <div className="req">
      <div style={{ minWidth: 0 }}>
        <h4><button type="button" className="link-reset" onClick={() => openEmployee(u.empId)}>{u.name}</button></h4>
        <div className="meta">{u.empId} · {deptCode(u)} · {F.date(r.date)}</div>
        <p className={compact ? 'clamp-2' : ''}>{r.reason}</p>
        <div className="row" style={{ gap: 10 }}>
          <FileLink file={r.proof} label="View proof" />
          {!compact || !pending ? <RegBadge status={r.status} /> : null}
          {r.actedBy ? <small className="muted">by {ERP.users.byEmp(r.actedBy)?.name || r.actedBy} · {F.dateTime(r.actedAt)}{r.remark ? ` — ${r.remark}` : ''}</small> : null}
        </div>
      </div>
      {pending ? (
        <div className="req-actions">
          <button className="btn btn-primary btn-sm" onClick={() => decide(r, me, 'approve')}>Approve</button>
          <button className="btn btn-outline-bad btn-sm" onClick={() => decide(r, me, 'reject')}>Reject</button>
        </div>
      ) : null}
    </div>
  );
}

// ======================================================================
// DASHBOARD
// ======================================================================
function Dashboard({ me }) {
  useErp();
  const all = H.employees();
  const current = all.filter((u) => !H.isFormer(u));
  const onLeave = current.filter((u) => H.empStatus(u) === 'on-leave').length;
  const month = H.defaultMonth();
  const r = H.monthRange(month);
  const watch = H.attendanceRows(current, r.from, r.to)
    .filter((x) => x.s.late || x.s.early || x.s.daysLost)
    .sort((a, b) => b.s.daysLost - a.s.daysLost || b.s.late - a.s.late)
    .slice(0, 10);
  const pend = ERP.regularizations.pending();
  const card = (label, value, icon, tone, sub, onClick) => (
    <a className="stat-link" href="#" onClick={(e) => { e.preventDefault(); onClick(); }}><Stat label={label} value={value} iconName={icon} tone={tone} sub={sub} /></a>
  );
  return (
    <>
      <div className="cards">
        {card('Total employees', current.length, 'users', 'accent', 'Current staff', () => go('employees', 'emp', { status: 'current', dept: '' }))}
        {card('On leave', onLeave, 'leave', onLeave ? 'warn' : 'ok', 'Today', () => go('employees', 'emp', { status: 'on-leave', dept: '' }))}
        {card('Former staff', all.length - current.length, 'user', 'info', 'Resigned or terminated', () => go('employees', 'emp', { status: 'former', dept: '' }))}
        {card('Performance reviews', ERP.reviews.all().length, 'star', 'info', 'All time', () => goSection('performance'))}
        {card('Documents', ERP.documents.all().length, 'file', 'info', 'On record', () => goSection('documents'))}
      </div>
      <div className="cols" style={{ gridTemplateColumns: '1.25fr 1fr' }}>
        <div className="card">
          <div className="card-head">
            <div><h3><Icon name="clock" size={18} /> Late / Early / LOP watchlist — {H.monthLabel(month)}</h3><p>Most days lost first · late = punch-in after shift start + {H.POLICY.graceMinutes} min</p></div>
            <a className="link" href="#attendance" onClick={() => { mem.att = { ...(mem.att || {}), ...r, view: 'summary' }; }}>Attendance</a>
          </div>
          {watch.length ? (
            <div className="table-scroll"><table>
              <thead><tr><th>Employee</th><th>Department</th><th className="r">Late</th><th className="r">Early</th><th className="r">Days lost</th></tr></thead>
              <tbody>{watch.map(({ u, s }) => (
                <tr key={u.empId}><td><Person u={u} /></td><td>{deptCode(u)}</td><td className="r">{nz(s.late, 't-warn')}</td><td className="r">{nz(s.early, 't-warn')}</td><td className="r">{nz(s.daysLost, 't-bad')}</td></tr>
              ))}</tbody>
            </table></div>
          ) : <Empty msg={`No late arrivals, early exits or absences in ${H.monthLabel(month)}`} iconName="check" />}
        </div>
        <div className="card">
          <div className="card-head">
            <div><h3><Icon name="clipboard" size={18} /> Pending regularizations {pend.length ? <span className="badge badge-info">{pend.length}</span> : null}</h3></div>
            <a className="link" href="#regularizations">View all</a>
          </div>
          {pend.length ? <div className="req-list">{pend.slice(0, 5).map((x) => <RegItem key={x.id} r={x} me={me} compact />)}</div> : <Empty msg="No requests are waiting" iconName="check" />}
        </div>
      </div>
    </>
  );
}

// ======================================================================
// EMPLOYEES
// ======================================================================
const STATUS_FILTERS = [['current', 'Current staff'], ['active', 'Active'], ['on-leave', 'On leave'], ['resigned', 'Resigned'], ['terminated', 'Terminated'], ['former', 'Former staff'], ['all', 'All']];
function statusMatch(u, f) {
  if (f === 'all') return true;
  if (f === 'current') return !H.isFormer(u);
  if (f === 'former') return H.isFormer(u);
  return H.empStatus(u) === f;
}
const knownTimings = () => [...new Set(ERP.users.all().map((u) => u.timings).filter(Boolean))].sort();
const knownDesignations = () => [...new Set(ERP.users.all().filter((u) => u.role !== 'student').map((u) => u.designation).filter(Boolean))].sort();

function Employees({ me }) {
  useErp();
  const [st, set] = useKept('emp', () => ({ q: '', status: 'current', dept: '', adding: false }));
  const all = H.employees();
  const base = all.filter((u) => statusMatch(u, st.status) && matches(u, st.q));
  const depts = deptsOf(base);
  const rows = base.filter((u) => !st.dept || u.dept === st.dept).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="section">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <p className="muted" style={{ margin: 0 }}>{all.filter((u) => !H.isFormer(u)).length} current · {all.length} total staff records</p>
        <button className={`btn ${st.adding ? 'btn-ghost' : 'btn-primary'}`} onClick={() => set({ adding: !st.adding })}><Icon name={st.adding ? 'x' : 'plus'} size={16} /> {st.adding ? 'Close' : 'Add employee'}</button>
      </div>
      {st.adding ? <AddEmployee me={me} onDone={(u) => { set({ adding: false, q: '', status: 'current', dept: '' }); openEmployee(u.empId); }} /> : null}
      <div className="card">
        <div className="hr-filters" style={{ marginBottom: 14 }}>
          <SearchBox value={st.q} onChange={(q) => set({ q })} placeholder="Name / email / code / dept…" />
          <label className="field"><span>Status</span>
            <select value={st.status} onChange={(e) => set({ status: e.target.value })}>{STATUS_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </label>
        </div>
        <div className="chip-scroll">
          <button className={`chip-btn ${st.dept ? '' : 'active'}`} onClick={() => set({ dept: '' })}>ALL<small>({base.length})</small></button>
          {depts.map((d) => <button key={d} title={F.deptName(d)} className={`chip-btn ${st.dept === d ? 'active' : ''}`} onClick={() => set({ dept: d })}>{d}<small>({base.filter((u) => u.dept === d).length})</small></button>)}
        </div>
        <DataTable
          rows={rows.map((u) => ({ ...u, __key: u.empId }))}
          pageSize={15}
          emptyText="No employees match these filters"
          columns={[
            { key: 'name', label: 'Name', render: (u) => <Person u={u} sub={u.email || u.empId} /> },
            { key: 'empId', label: 'Code', render: (u) => <span className="mono">{u.empId}</span> },
            { key: 'dept', label: 'Department', render: (u) => <span title={F.deptName(u.dept)}>{deptCode(u)}</span> },
            { key: 'designation', label: 'Designation', render: (u) => u.designation || '—' },
            { key: 'empType', label: 'Type', render: (u) => typeLabel(u.empType) },
            { key: 'status', label: 'Status', sort: (u) => H.empStatus(u), render: (u) => <StatusPill u={u} /> },
            { key: 'open', label: '', noSort: true, align: 'right', render: (u) => <button className="btn btn-ghost btn-sm" onClick={() => openEmployee(u.empId)}>Open <Icon name="eye" size={14} /></button> },
          ]}
        />
      </div>
    </div>
  );
}

function AddEmployee({ onDone }) {
  const [v, setV] = useState({ name: '', email: '', empId: '', dept: '', company: 'AIMS-COLLEGE', designation: '', empType: 'full-time', joinDate: '', timings: H.POLICY.defaultShift, phone: '' });
  const [err, setErr] = useState('');
  const set = (k, val) => { setV((c) => ({ ...c, [k]: val })); setErr(''); };
  const save = (e) => {
    e.preventDefault();
    const d = { ...v, name: v.name.trim(), email: v.email.trim().toLowerCase(), empId: v.empId.trim().toUpperCase(), designation: v.designation.trim(), phone: v.phone.trim() };
    if (!d.name) return setErr('Full name is required.');
    if (!/^[A-Z0-9-]{2,}$/.test(d.empId)) return setErr('Employee code is required (letters, digits or -).');
    if (ERP.users.byEmp(d.empId) || ERP.users.all().some((x) => String(x.username).toLowerCase() === d.empId.toLowerCase())) return setErr(`Employee code ${d.empId} is already in use.`);
    if (!d.dept) return setErr('Choose a department.');
    if (!d.designation) return setErr('Designation is required.');
    if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) return setErr('Email address looks invalid.');
    if (d.email && ERP.users.all().some((x) => (x.email || '').toLowerCase() === d.email)) return setErr('Another account already uses this email.');
    const u = { ...d, username: d.empId.toLowerCase(), password: d.empId, role: 'faculty', status: 'active', reportsTo: 'HR' };
    try { ERP.users.add(u); } catch (ex) { return setErr(ex.message); }
    toast(`${d.name} added — sign-in: ${d.empId} / ${d.empId}`);
    onDone(u);
  };
  return (
    <form className="card" onSubmit={save} noValidate>
      <div className="card-head"><div><h3>Add employee</h3><p>Creates a staff login: username and password are the employee code.</p></div></div>
      {err ? <div className="form-error"><Icon name="alert" size={16} /> {err}</div> : null}
      <div className="grid-2">
        <label className="field"><span>Full name *</span><input value={v.name} onChange={(e) => set('name', e.target.value)} placeholder="Dr. Firstname Lastname" /></label>
        <label className="field"><span>Email</span><input type="email" value={v.email} onChange={(e) => set('email', e.target.value)} placeholder="name@aims.ac.in" /></label>
        <label className="field"><span>Employee code * (their password)</span><input value={v.empId} style={{ textTransform: 'uppercase' }} onChange={(e) => set('empId', e.target.value)} placeholder="e.g. C120" /></label>
        <label className="field"><span>Department *</span><select value={v.dept} onChange={(e) => set('dept', e.target.value)}><option value="">Choose…</option>{ERP.DEPARTMENTS.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}</select></label>
        <label className="field"><span>Category</span><select value={v.company} onChange={(e) => set('company', e.target.value)}>{H.CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
        <label className="field"><span>Designation *</span><input value={v.designation} list="hr-desig" onChange={(e) => set('designation', e.target.value)} placeholder="e.g. Assistant Professor" /></label>
        <label className="field"><span>Employment type</span><select value={v.empType} onChange={(e) => set('empType', e.target.value)}>{H.EMP_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
        <label className="field"><span>Date of joining</span><input type="date" value={v.joinDate} onChange={(e) => set('joinDate', e.target.value)} /></label>
        <label className="field"><span>Shift timings</span><input value={v.timings} list="hr-timings" onChange={(e) => set('timings', e.target.value)} /></label>
        <label className="field"><span>Phone</span><input value={v.phone} onChange={(e) => set('phone', e.target.value)} /></label>
      </div>
      <datalist id="hr-desig">{knownDesignations().map((d) => <option key={d} value={d} />)}</datalist>
      <datalist id="hr-timings">{knownTimings().map((d) => <option key={d} value={d} />)}</datalist>
      <button className="btn btn-primary" type="submit"><Icon name="check" size={16} /> Save employee</button>
    </form>
  );
}

// ---------- employee detail (modal) ----------
let hrMe = null; // the signed-in HR user, for actions inside modals
function openEmployee(empId) {
  const u = ERP.users.byEmp(empId);
  if (!u) { toast(`No employee with code ${empId}`, 'bad'); return; }
  openModal({ title: 'Employee record', wide: true, actions: [], body: () => <EmployeeDetail empId={empId} /> });
}

function EmployeeDetail({ empId }) {
  useErp();
  const [tab, setTab] = useState('profile');
  const u = ERP.users.byEmp(empId);
  if (!u) return <Empty msg="This employee record no longer exists" iconName="user" />;
  const tabs = [['profile', 'Profile'], ['attendance', 'Attendance'], ['leave', 'Leave'], ['reviews', `Reviews (${ERP.reviews.forEmp(empId).length})`], ['documents', `Documents (${ERP.documents.forEmp(empId).length})`]];
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
        <div className="person-cell"><Avatar name={u.name} size={44} /><div><b style={{ fontSize: 16 }}>{u.name}</b><small>{u.empId} · {u.designation || '—'} · {F.deptName(u.dept)}</small></div></div>
        <StatusPill u={u} />
      </div>
      <div className="tabs emp-tabs">{tabs.map(([id, l]) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{l}</button>)}</div>
      {tab === 'profile' && <ProfileForm u={u} key={u.empId} />}
      {tab === 'attendance' && <EmpAttendance u={u} />}
      {tab === 'leave' && <EmpLeave u={u} />}
      {tab === 'reviews' && <EmpReviews u={u} />}
      {tab === 'documents' && <EmpDocuments u={u} />}
    </>
  );
}

function ProfileForm({ u }) {
  const [v, setV] = useState({ name: u.name || '', email: u.email || '', phone: u.phone || '', dept: u.dept || '', designation: u.designation || '', company: u.company || '', empType: u.empType || 'full-time', joinDate: u.joinDate || '', timings: u.timings || '', status: u.status || 'active', exitDate: u.exitDate || '' });
  const [err, setErr] = useState('');
  const set = (k, val) => { setV((c) => ({ ...c, [k]: val })); setErr(''); };
  const former = ERP.FORMER_STATUSES.includes(v.status);
  const save = (e) => {
    e.preventDefault();
    const p = { ...v, name: v.name.trim(), email: v.email.trim().toLowerCase(), phone: v.phone.trim(), designation: v.designation.trim(), exitDate: former ? v.exitDate : '' };
    if (!p.name) return setErr('Name is required.');
    if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) return setErr('Email address looks invalid.');
    if (p.email && ERP.users.all().some((x) => x.empId !== u.empId && (x.email || '').toLowerCase() === p.email)) return setErr('Another account already uses this email.');
    if (['faculty', 'hod'].includes(u.role) && !p.dept) return setErr('Choose a department.');
    if (u.role === 'hr' && former) return setErr('HR accounts are managed by the administrator.');
    const go2 = () => { ERP.users.update(u.empId, p); toast('Employee record saved'); };
    if (former && !ERP.FORMER_STATUSES.includes(u.status)) {
      confirmBox(`Mark as ${p.status}?`, `${u.name} will no longer be able to sign in to CampusHub.`, { okLabel: `Mark ${p.status}`, tone: 'danger' }).then((ok) => { if (ok) go2(); });
    } else go2();
  };
  return (
    <form onSubmit={save} noValidate>
      {err ? <div className="form-error"><Icon name="alert" size={16} /> {err}</div> : null}
      <div className="grid-2">
        <label className="field"><span>Full name *</span><input value={v.name} onChange={(e) => set('name', e.target.value)} /></label>
        <label className="field"><span>Email</span><input type="email" value={v.email} onChange={(e) => set('email', e.target.value)} /></label>
        <label className="field"><span>Department</span><select value={v.dept} onChange={(e) => set('dept', e.target.value)}><option value="">— None —</option>{ERP.DEPARTMENTS.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}</select></label>
        <label className="field"><span>Designation</span><input value={v.designation} list="hr-desig2" onChange={(e) => set('designation', e.target.value)} /></label>
        <label className="field"><span>Category</span><select value={v.company} onChange={(e) => set('company', e.target.value)}><option value="">—</option>{H.CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
        <label className="field"><span>Employment type</span><select value={v.empType} onChange={(e) => set('empType', e.target.value)}>{H.EMP_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
        <label className="field"><span>Date of joining</span><input type="date" value={v.joinDate} onChange={(e) => set('joinDate', e.target.value)} /></label>
        <label className="field"><span>Shift timings</span><input value={v.timings} list="hr-timings2" onChange={(e) => set('timings', e.target.value)} placeholder={H.POLICY.defaultShift} /></label>
        <label className="field"><span>Phone</span><input value={v.phone} onChange={(e) => set('phone', e.target.value)} /></label>
        <label className="field"><span>Status</span><select value={v.status} onChange={(e) => set('status', e.target.value)}>{H.EMP_STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
        {former ? <label className="field"><span>Last working day</span><input type="date" value={v.exitDate} onChange={(e) => set('exitDate', e.target.value)} /></label> : null}
      </div>
      <datalist id="hr-desig2">{knownDesignations().map((d) => <option key={d} value={d} />)}</datalist>
      <datalist id="hr-timings2">{knownTimings().map((d) => <option key={d} value={d} />)}</datalist>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <small className="muted">Sign-in username: <span className="mono">{u.username}</span> · role: {u.role}{u.reportsTo ? ` · reports to ${u.reportsTo}` : ''}</small>
        <button className="btn btn-primary" type="submit"><Icon name="check" size={16} /> Save changes</button>
      </div>
    </form>
  );
}

function EmpAttendance({ u }) {
  const [month, setMonth] = useState(H.defaultMonth());
  const { from, to } = H.monthRange(month);
  const { s, shift } = H.attendanceRows([u], from, to)[0];
  const recs = ERP.attendance.forEmp(u.empId, from, to);
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <label className="field" style={{ margin: 0 }}><span>Month</span><input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        <small className="muted">Shift {H.fmtMin(shift.start)}–{H.fmtMin(shift.end)} · {s.present} present · {s.absent} absent · {s.late} late · {s.early} early · <b>{s.daysLost} days lost</b></small>
      </div>
      <DataTable
        rows={recs.map((r) => ({ ...r, __key: r.date }))}
        pageSize={10}
        emptyText={`No attendance uploaded for ${H.monthLabel(month)}`}
        columns={[
          { key: 'date', label: 'Date', render: (r) => `${F.date(r.date)} (${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][U.parseISO(r.date).getDay()]})` },
          { key: 'status', label: 'Status', render: (r) => ERP.STATUS[r.status]?.label || r.status },
          { key: 'inTime', label: 'In', render: (r) => r.inTime || '—' },
          { key: 'outTime', label: 'Out', render: (r) => r.outTime || '—' },
          { key: 'flags', label: '', noSort: true, render: (r) => { const f = H.dayFlags(r, shift); return <span className="row" style={{ gap: 6 }}>{f.late ? <span className="badge badge-warn">Late</span> : null}{f.early ? <span className="badge badge-warn">Early</span> : null}{r.regularized ? <span className="badge badge-info">Regularized</span> : null}</span>; } },
        ]}
      />
    </>
  );
}

function EmpLeave({ u }) {
  const bal = ERP.leaves.balance(u.empId);
  const list = ERP.leaves.forEmp(u.empId);
  return (
    <>
      <div className="cards" style={{ marginBottom: 16 }}>
        {bal.map((b) => <Stat key={b.code} label={b.name} value={b.quota == null ? b.used : `${b.remaining} / ${b.quota}`} sub={b.quota == null ? 'days taken this year' : `left this year · ${b.used} used${b.pending ? ` · ${b.pending} pending` : ''}`} iconName="leave" tone={b.quota != null && b.remaining <= 0 ? 'bad' : 'info'} />)}
      </div>
      <DataTable
        rows={list.map((l) => ({ ...l, __key: l.id }))}
        pageSize={8}
        emptyText="No leave applications on record"
        columns={[
          { key: 'type', label: 'Type', render: (l) => F.leaveName(l.type) },
          { key: 'from', label: 'Dates', render: (l) => (l.from === l.to ? F.date(l.from) : `${F.date(l.from)} – ${F.date(l.to)}`) },
          { key: 'days', label: 'Days', align: 'right' },
          { key: 'status', label: 'Status' },
        ]}
      />
    </>
  );
}

function EmpReviews({ u }) {
  useErp();
  const [v, setV] = useState({ period: String(new Date().getFullYear()), rating: '', comments: '' });
  const [err, setErr] = useState('');
  const list = ERP.reviews.forEmp(u.empId);
  const add = (e) => {
    e.preventDefault();
    try { ERP.reviews.add({ empId: u.empId, ...v, by: hrMe?.empId }); toast('Review added'); setV({ ...v, rating: '', comments: '' }); setErr(''); } catch (ex) { setErr(ex.message); }
  };
  return (
    <>
      <form className="card" style={{ marginBottom: 16 }} onSubmit={add} noValidate>
        <div className="card-head"><div><h3>Add performance review</h3></div></div>
        {err ? <div className="form-error"><Icon name="alert" size={16} /> {err}</div> : null}
        <div className="grid-2">
          <label className="field"><span>Review period *</span><input value={v.period} onChange={(e) => setV({ ...v, period: e.target.value })} placeholder="e.g. 2025–26" /></label>
          <label className="field"><span>Rating *</span><select value={v.rating} onChange={(e) => setV({ ...v, rating: e.target.value })}><option value="">Choose…</option>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} — {['', 'Unsatisfactory', 'Needs improvement', 'Meets expectations', 'Exceeds expectations', 'Outstanding'][n]}</option>)}</select></label>
        </div>
        <label className="field"><span>Comments</span><textarea rows={3} value={v.comments} onChange={(e) => setV({ ...v, comments: e.target.value })} /></label>
        <button className="btn btn-primary" type="submit"><Icon name="plus" size={16} /> Add review</button>
      </form>
      {list.length ? list.map((r) => (
        <div className="req" key={r.id}>
          <div><h4>{r.period} · <Stars n={r.rating} /></h4><div className="meta">by {ERP.users.byEmp(r.by)?.name || r.by || '—'} · {F.date(r.at)}</div>{r.comments ? <p>{r.comments}</p> : null}</div>
          <button className="icon-btn" title="Delete review" aria-label="Delete review" onClick={() => confirmBox('Delete review?', 'This cannot be undone.', { okLabel: 'Delete', tone: 'danger' }).then((ok) => ok && ERP.reviews.remove(r.id))}><Icon name="trash" size={16} /></button>
        </div>
      )) : <Empty msg="No reviews yet" iconName="star" />}
    </>
  );
}

function EmpDocuments({ u }) {
  useErp();
  const [v, setV] = useState({ type: '', title: '' });
  const [file, setFile] = useState(null);
  const [k, setK] = useState(0);
  const [err, setErr] = useState('');
  const list = ERP.documents.forEmp(u.empId);
  const add = (e) => {
    e.preventDefault();
    try { ERP.documents.add({ empId: u.empId, ...v, file, by: hrMe?.empId }); toast('Document saved'); setV({ type: '', title: '' }); setFile(null); setK(k + 1); setErr(''); } catch (ex) { setErr(ex.message); }
  };
  return (
    <>
      <form className="card" style={{ marginBottom: 16 }} onSubmit={add} noValidate key={k}>
        <div className="card-head"><div><h3>Add document</h3></div></div>
        {err ? <div className="form-error"><Icon name="alert" size={16} /> {err}</div> : null}
        <div className="grid-2">
          <label className="field"><span>Type *</span><select value={v.type} onChange={(e) => setV({ ...v, type: e.target.value })}><option value="">Choose…</option>{ERP.documents.TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
          <label className="field"><span>Number / title</span><input value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="e.g. PAN number" /></label>
        </div>
        <FilePick onPick={setFile} />
        <button className="btn btn-primary" type="submit"><Icon name="upload" size={16} /> Save document</button>
      </form>
      <DocTable list={list} showEmployee={false} />
    </>
  );
}

function DocTable({ list, showEmployee = true }) {
  return (
    <DataTable
      rows={list.map((d) => ({ ...d, __key: d.id }))}
      pageSize={12}
      emptyText="No documents yet"
      search={showEmployee ? (d) => `${ERP.users.byEmp(d.empId)?.name || ''} ${d.empId} ${d.type} ${d.title}` : null}
      columns={[
        ...(showEmployee ? [{ key: 'empId', label: 'Employee', sort: (d) => ERP.users.byEmp(d.empId)?.name || d.empId, render: (d) => { const u = ERP.users.byEmp(d.empId); return u ? <Person u={u} /> : <span className="mono">{d.empId}</span>; } }] : []),
        { key: 'type', label: 'Type' },
        { key: 'title', label: 'Number / title', render: (d) => d.title || '—' },
        { key: 'file', label: 'File', noSort: true, render: (d) => <FileLink file={d.file} /> },
        { key: 'at', label: 'Uploaded', render: (d) => F.date(d.at) },
        { key: 'del', label: '', noSort: true, align: 'right', render: (d) => <button className="icon-btn" title="Delete document" aria-label="Delete document" onClick={() => confirmBox('Delete document?', `${d.type}${d.title ? ` (${d.title})` : ''} will be removed.`, { okLabel: 'Delete', tone: 'danger' }).then((ok) => ok && ERP.documents.remove(d.id))}><Icon name="trash" size={16} /></button> },
      ]}
    />
  );
}

// ======================================================================
// PERFORMANCE · DOCUMENTS
// ======================================================================
function Performance() {
  useErp();
  const list = ERP.reviews.all();
  return (
    <div className="card">
      <div className="card-head"><div><h3>Performance reviews</h3><p>All reviews across employees. Add new reviews from an employee&apos;s record (Employees → Open → Reviews).</p></div></div>
      <DataTable
        rows={list.map((r) => ({ ...r, __key: r.id }))}
        pageSize={15}
        emptyText="No reviews yet"
        search={(r) => `${ERP.users.byEmp(r.empId)?.name || ''} ${r.empId} ${r.period} ${r.comments}`}
        columns={[
          { key: 'empId', label: 'Employee', sort: (r) => ERP.users.byEmp(r.empId)?.name || r.empId, render: (r) => { const u = ERP.users.byEmp(r.empId); return u ? <Person u={u} /> : <span className="mono">{r.empId}</span>; } },
          { key: 'dept', label: 'Department', render: (r) => deptCode(ERP.users.byEmp(r.empId)) },
          { key: 'period', label: 'Period' },
          { key: 'rating', label: 'Rating', render: (r) => <Stars n={r.rating} /> },
          { key: 'comments', label: 'Comments', render: (r) => <span className="clamp-2">{r.comments || '—'}</span> },
          { key: 'at', label: 'Date', render: (r) => F.date(r.at) },
        ]}
      />
    </div>
  );
}

function Documents() {
  useErp();
  return (
    <div className="card">
      <div className="card-head"><div><h3>Employee documents</h3><p>Upload from an employee&apos;s record (Employees → Open → Documents). Files are stored privately.</p></div></div>
      <DocTable list={ERP.documents.all()} />
    </div>
  );
}

// ======================================================================
// ATTENDANCE
// ======================================================================
function Attendance() {
  useErp();
  const [st, set] = useKept('att', () => ({ ...H.monthRange(H.defaultMonth()), dept: '', cat: '', view: 'summary', day: ERP.attendance.latestDate() || U.today(), q: '' }));
  const current = H.employees().filter((u) => !H.isFormer(u));
  const scoped = current.filter((u) => (!st.cat || u.company === st.cat));
  const list = scoped.filter((u) => (!st.dept || u.dept === st.dept));
  const rows = H.attendanceRows(list, st.from, st.to);
  const withData = rows.filter((r) => r.s.total);
  const shown = withData.filter((r) => matches(r.u, st.q));
  const t = H.totals(withData);
  const exportAll = () => downloadXlsx(`attendance_${st.from}_to_${st.to}.xlsx`,
    ['Employee code', 'Name', 'Department', 'Present', 'On leave', 'Absent', 'Late', 'Early', 'Half day', 'Days lost', 'Total days'],
    withData.map(({ u, s }) => [u.empId, u.name, u.dept || '', s.present, s.onLeave, s.absent, s.late, s.early, s.halfDay, s.daysLost, s.total]), 'Attendance');

  return (
    <div className="section">
      <div className="card">
        <div className="hr-filters">
          <label className="field"><span>From</span><input type="date" value={st.from} max={st.to} onChange={(e) => e.target.value && set({ from: e.target.value })} /></label>
          <label className="field"><span>To</span><input type="date" value={st.to} min={st.from} onChange={(e) => e.target.value && set({ to: e.target.value })} /></label>
          <DeptSelect value={st.dept} onChange={(dept) => set({ dept })} list={scoped} />
          <label className="field"><span>Category</span><select value={st.cat} onChange={(e) => set({ cat: e.target.value, dept: '' })}><option value="">All staff</option>{H.CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
          <button className="btn btn-ghost" onClick={exportAll} disabled={!withData.length}><Icon name="download" size={16} /> Export all</button>
        </div>
        <p className="muted small" style={{ margin: '12px 0 0' }}>Biometric records uploaded by the administrator (Admin → Upload attendance). This view is read-only; approved regularizations mark a day present.</p>
      </div>

      <div className="tabs" style={{ alignSelf: 'flex-start' }}>
        <button className={st.view === 'summary' ? 'active' : ''} onClick={() => set({ view: 'summary' })}>Present / absent summary</button>
        <button className={st.view === 'day' ? 'active' : ''} onClick={() => set({ view: 'day' })}>Day view</button>
      </div>

      {st.view === 'summary' ? (
        <div className="card">
          <div className="card-head"><div>
            <h3>{F.date(st.from)} – {F.date(st.to)}</h3>
            <p><span className="t-ok">{t.present} present</span> · <span className="t-bad">{t.absent} absent</span> · <span className="t-warn">{t.late} late</span> · <span className="t-warn">{t.early} early</span> · {t.halfDay} half day · <b>{t.absent} absent + {t.halfDay} × {H.POLICY.halfDayLoss} half day = {t.daysLost} days lost</b></p>
            <p>{withData.length} of {list.length} staff have records in this range.</p>
          </div><SearchBox value={st.q} onChange={(q) => set({ q })} /></div>
          <DataTable
            rows={shown.map((r) => ({ ...r, __key: r.u.empId }))}
            pageSize={20}
            emptyText="No attendance in this range for these staff"
            columns={[
              { key: 'name', label: 'Name', sort: (r) => r.u.name, render: (r) => <Person u={r.u} /> },
              { key: 'dept', label: 'Dept', sort: (r) => r.u.dept || '', render: (r) => deptCode(r.u) },
              { key: 'present', label: 'Present', align: 'right', sort: (r) => r.s.present, render: (r) => <span className="t-ok">{r.s.present}</span> },
              { key: 'onLeave', label: 'On leave', align: 'right', sort: (r) => r.s.onLeave, render: (r) => r.s.onLeave },
              { key: 'absent', label: 'Absent', align: 'right', sort: (r) => r.s.absent, render: (r) => nz(r.s.absent, 't-bad') },
              { key: 'late', label: 'Late', align: 'right', sort: (r) => r.s.late, render: (r) => nz(r.s.late, 't-warn') },
              { key: 'early', label: 'Early', align: 'right', sort: (r) => r.s.early, render: (r) => nz(r.s.early, 't-warn') },
              { key: 'halfDay', label: 'Half day', align: 'right', sort: (r) => r.s.halfDay, render: (r) => r.s.halfDay },
              { key: 'daysLost', label: 'Days lost', align: 'right', sort: (r) => r.s.daysLost, render: (r) => nz(r.s.daysLost, 't-bad') },
              { key: 'total', label: 'Total days', align: 'right', sort: (r) => r.s.total, render: (r) => r.s.total },
            ]}
          />
        </div>
      ) : <DayView st={st} set={set} list={list} />}
    </div>
  );
}

function DayView({ st, set, list }) {
  const ids = new Map(list.map((u) => [u.empId, u]));
  const recs = ERP.attendance.forDate(st.day).filter((r) => ids.has(r.empId) && matches(ids.get(r.empId), st.q));
  return (
    <div className="card">
      <div className="card-head">
        <div className="hr-filters">
          <label className="field"><span>Day</span><input type="date" value={st.day} onChange={(e) => e.target.value && set({ day: e.target.value })} /></label>
        </div>
        <SearchBox value={st.q} onChange={(q) => set({ q })} />
      </div>
      <DataTable
        rows={recs.map((r) => ({ ...r, u: ids.get(r.empId), __key: r.empId }))}
        pageSize={20}
        emptyText={`No attendance uploaded for ${F.date(st.day)}`}
        columns={[
          { key: 'name', label: 'Name', sort: (r) => r.u.name, render: (r) => <Person u={r.u} /> },
          { key: 'dept', label: 'Dept', sort: (r) => r.u.dept || '', render: (r) => deptCode(r.u) },
          { key: 'shift', label: 'Shift', noSort: true, render: (r) => { const s = H.parseShift(r.u.timings); return `${H.fmtMin(s.start)}–${H.fmtMin(s.end)}`; } },
          { key: 'status', label: 'Status', render: (r) => ERP.STATUS[r.status]?.label || r.status },
          { key: 'inTime', label: 'In', render: (r) => r.inTime || '—' },
          { key: 'outTime', label: 'Out', render: (r) => r.outTime || '—' },
          { key: 'flags', label: '', noSort: true, render: (r) => { const f = H.dayFlags(r, H.parseShift(r.u.timings)); return <span className="row" style={{ gap: 6 }}>{f.late ? <span className="badge badge-warn">Late</span> : null}{f.early ? <span className="badge badge-warn">Early</span> : null}{r.regularized ? <span className="badge badge-info">Regularized</span> : null}</span>; } },
        ]}
      />
    </div>
  );
}

// ======================================================================
// REGULARIZATIONS
// ======================================================================
function Regularizations({ me }) {
  useErp();
  const [st, set] = useKept('reg', () => ({ tab: 'Pending' }));
  const all = ERP.regularizations.all();
  const tabs = ['Pending', 'Approved', 'Rejected', 'All'];
  const list = st.tab === 'All' ? all : all.filter((r) => r.status === st.tab);
  return (
    <div className="section">
      <p className="muted" style={{ margin: 0 }}>Requests from staff who were on campus but missed a biometric punch, with signed proof. Approving a request marks the day as present. Staff submit them from their portal (Regularization).</p>
      <div className="tabs" style={{ alignSelf: 'flex-start' }}>
        {tabs.map((t) => <button key={t} className={st.tab === t ? 'active' : ''} onClick={() => set({ tab: t })}>{t} <small className="muted">{t === 'All' ? all.length : all.filter((r) => r.status === t).length}</small></button>)}
      </div>
      <div className="card">
        {list.length ? <div className="req-list">{list.map((r) => <RegItem key={r.id} r={r} me={me} />)}</div> : <Empty msg={st.tab === 'Pending' ? 'No requests are waiting' : 'No requests'} iconName="clipboard" />}
      </div>
    </div>
  );
}

// ======================================================================
// LEAVE BALANCES (balances and the leave-rules audit, one section)
// ======================================================================
const LEVEL_TONE = { breach: 'bad', watch: 'warn', data: 'info', clean: 'ok' };
function LeaveBalances() {
  useErp();
  const years = yearsWithLeave();
  // view: 'balances' (table) or 'audit' (rule findings); year, department and search are shared by both.
  const [st, set] = useKept('bal', () => ({ year: years[0], dept: '', q: '', view: 'balances', tab: 'flagged', rule: '' }));
  const all = H.balances(st.year);
  const audit = H.audit(st.year);
  const inScope = (u) => (!st.dept || u.dept === st.dept) && matches(u, st.q);
  const auditOf = new Map(audit.map((r) => [r.u.empId, r]));

  // Audit summary (whole year, before filters), same as the old Leave Audit page.
  const count = (lvl) => audit.filter((r) => H.levelOf(r) === lvl).length;
  const ruleCounts = Object.keys(H.RULES).map((k) => ({ k, n: audit.filter((r) => r.findings.some((f) => f.rule === k)).length })).filter((x) => x.n);

  // Balances table
  const rows = all.filter(({ u }) => inScope(u)).sort((a, b) => a.u.name.localeCompare(b.u.name));
  const types = ERP.LEAVE_TYPES;
  const headers = ['Employee code', 'Name', 'Department', ...types.flatMap((t) => [`${t.code} alloc`, `${t.code} used`, `${t.code} balance`]), 'Audit'];
  const levelText = (empId) => { const r = auditOf.get(empId); return r ? H.levelOf(r) : ''; };
  const data = () => rows.map(({ u, types: ts }) => [u.empId, u.name, u.dept || '', ...ts.flatMap((x) => [x.alloc ?? '', x.used, x.bal ?? '']), levelText(u.empId)]);
  const balCls = (x) => (x.bal == null ? '' : x.bal <= 0 ? 'num-bad' : x.alloc && x.bal < x.alloc * (1 - H.POLICY.watchShare) ? 'num-warn' : 'num-ok');
  const openAudit = (empId) => { const u = auditOf.get(empId)?.u; set({ view: 'audit', tab: 'all', rule: '', q: u ? u.empId : st.q }); };

  // Audit findings list
  const shown = audit.filter((r) => {
    const lvl = H.levelOf(r);
    if (st.tab === 'flagged' ? lvl === 'clean' : st.tab !== 'all' && lvl !== st.tab) return false;
    if (st.rule && !r.findings.some((f) => f.rule === st.rule)) return false;
    return inScope(r.u);
  }).sort((a, b) => b.findings.length - a.findings.length || a.u.name.localeCompare(b.u.name));

  return (
    <div className="section">
      <p className="muted" style={{ margin: 0 }}>Approved leave counted against the yearly entitlements ({ERP.LEAVE_TYPES.filter((t) => t.quota != null).map((t) => `${t.code} ${t.quota}`).join(', ')}) and audited against the service rules in HR policy. Read-only; nothing is changed here.</p>
      <div className="cards">
        <Stat label="Staff with leave" value={audit.length} iconName="users" tone="accent" sub={`Approved leave in ${st.year}`} />
        <Stat label="Clean" value={count('clean')} iconName="check" tone="ok" />
        <Stat label="Breaches" value={count('breach')} iconName="alert" tone={count('breach') ? 'bad' : 'ok'} />
        <Stat label="Watch" value={count('watch')} iconName="eye" tone={count('watch') ? 'warn' : 'ok'} />
        <Stat label="Data issues" value={count('data')} iconName="file" tone={count('data') ? 'info' : 'ok'} />
      </div>
      <div className="card">
        <div className="card-head">
          <div className="tabs">{[['balances', 'Balances'], ['audit', 'Audit findings']].map(([id, l]) => <button key={id} className={st.view === id ? 'active' : ''} onClick={() => set({ view: id })}>{l}</button>)}</div>
          {st.view === 'balances' ? (
            <div className="row">
              <button className="btn btn-ghost btn-sm" onClick={() => downloadCsv(`leave_balances_${st.year}.csv`, headers, data())}><Icon name="download" size={15} /> Export CSV</button>
              <button className="btn btn-ghost btn-sm" onClick={() => downloadXlsx(`leave_balances_${st.year}.xlsx`, headers, data(), 'Leave balances')}><Icon name="excel" size={15} /> Export Excel</button>
            </div>
          ) : null}
        </div>
        <div className="hr-filters" style={{ marginBottom: 12 }}>
          <label className="field"><span>Year</span><select value={st.year} onChange={(e) => set({ year: e.target.value, rule: '' })}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></label>
          <DeptSelect value={st.dept} onChange={(dept) => set({ dept })} list={all.map((r) => r.u)} />
          <SearchBox value={st.q} onChange={(q) => set({ q })} placeholder="Search name or code…" />
          <span className="muted small">{st.view === 'balances' ? `${rows.length} employees` : `${shown.length} shown`}</span>
        </div>

        {st.view === 'balances' ? (
          <div className="table-scroll" style={{ maxHeight: '70vh' }}>
            <table className="grid-table">
              <thead>
                <tr><th rowSpan={2}>Employee</th><th rowSpan={2}>Dept</th>{types.map((t) => <th key={t.code} colSpan={3} className="grp">{t.name}</th>)}<th rowSpan={2} className="grp">Audit</th></tr>
                <tr>{types.map((t) => ['Alloc', 'Used', 'Bal'].map((h, i) => <th key={t.code + h} className={i === 0 ? 'grp' : ''}><small>{h}</small></th>))}</tr>
              </thead>
              <tbody>
                {rows.length ? rows.map(({ u, types: ts }) => {
                  const lvl = levelText(u.empId);
                  return (
                    <tr key={u.empId}>
                      <td><Person u={u} /></td><td>{deptCode(u)}</td>
                      {ts.map((x) => [
                        <td key={x.code + 'a'} className="grp">{x.alloc ?? '—'}</td>,
                        <td key={x.code + 'u'}>{x.used ? <span className="t-warn">{x.used}</span> : '—'}</td>,
                        <td key={x.code + 'b'}>{x.bal == null ? '—' : <span className={balCls(x)}>{x.bal}</span>}</td>,
                      ])}
                      <td className="grp">{lvl ? <button type="button" className="link-reset" title="Show audit findings" onClick={() => openAudit(u.empId)}><span className={`badge badge-${LEVEL_TONE[lvl]}`}>{lvl}</span></button> : '—'}</td>
                    </tr>
                  );
                }) : <tr><td colSpan={3 + types.length * 3}><Empty msg="No employees match" /></td></tr>}
              </tbody>
            </table>
          </div>
        ) : (
          <>
            <div className="hr-filters" style={{ marginBottom: 12 }}>
              <div className="tabs">{[['flagged', 'Flagged'], ['breach', 'Breach'], ['watch', 'Watch'], ['data', 'Data'], ['all', 'All']].map(([id, l]) => <button key={id} className={st.tab === id ? 'active' : ''} onClick={() => set({ tab: id })}>{l}</button>)}</div>
            </div>
            {ruleCounts.length ? (
              <div className="row" style={{ gap: 8, marginBottom: 12 }}>
                <span className="muted small">Findings by rule:</span>
                {ruleCounts.map(({ k, n }) => <button key={k} className={`chip-btn ${st.rule === k ? 'active' : ''}`} onClick={() => set({ rule: st.rule === k ? '' : k, tab: 'all' })}>{H.RULES[k].label} <b>{n}</b></button>)}
              </div>
            ) : null}
            {!audit.length ? <Empty msg={`No approved leave on record for ${st.year}`} iconName="scale" /> : shown.length ? shown.map((r) => (
              <div className="audit-emp" key={r.u.empId}>
                <h4>{ERP.users.byEmp(r.u.empId) ? <button type="button" className="link-reset" onClick={() => openEmployee(r.u.empId)}>{r.u.name}</button> : r.u.name}<small>{r.u.empId} · {deptCode(r.u)}{r.u.designation ? ` · ${r.u.designation}` : ''}{r.u.joinDate ? ` · joined ${F.date(r.u.joinDate)}` : ''}</small></h4>
                {Object.keys(r.used).length ? <div className="muted small">{Object.entries(r.used).map(([k, n]) => `${F.leaveName(k)}: ${n}`).join(' · ')}</div> : null}
                {r.findings.length ? r.findings.map((f, i) => <div className="finding" key={i}><span className={`badge badge-${LEVEL_TONE[f.level]}`}>{f.level}</span><span>{f.text}</span></div>) : <div className="finding"><span className="badge badge-ok">clean</span><span>No rule findings.</span></div>}
              </div>
            )) : <Empty msg="Nothing matches these filters" iconName="check" />}
          </>
        )}
      </div>
    </div>
  );
}

// ======================================================================
// MONTHLY LEAVE REPORT
// ======================================================================
function MonthlyLeaveReport() {
  useErp();
  const [st, set] = useKept('lrep', () => ({ month: U.today().slice(0, 7), dept: '', q: '' }));
  const all = H.monthlyLeave(st.month);
  const rows = all.filter((r) => (!st.dept || r.u.dept === st.dept) && matches(r.u, st.q)).sort((a, b) => (a.u.dept || '').localeCompare(b.u.dept || '') || a.u.name.localeCompare(b.u.name));
  const types = ERP.LEAVE_TYPES;
  const sum = (code) => rows.reduce((s, r) => s + (r.days[code] || 0), 0);
  const exportXl = () => downloadXlsx(`leave_report_${st.month}.xlsx`, ['Employee code', 'Name', 'Designation', 'Department', ...types.map((t) => t.code), 'Total'],
    rows.map((r) => [r.u.empId, r.u.name, r.u.designation || '', r.u.dept || '', ...types.map((t) => r.days[t.code] || 0), r.total]), 'Leave report');
  return (
    <div className="section">
      <p className="muted" style={{ margin: 0 }}>Approved leave in days per leave type for {H.monthLabel(st.month)}. Half days count 0.5; a leave crossing the month edge counts only its working days inside the month.</p>
      <div className="card">
        <div className="hr-filters">
          <label className="field"><span>Month</span><input type="month" value={st.month} onChange={(e) => e.target.value && set({ month: e.target.value })} /></label>
          <DeptSelect value={st.dept} onChange={(dept) => set({ dept })} list={all.map((r) => r.u)} />
          <SearchBox value={st.q} onChange={(q) => set({ q })} />
          <span className="muted small">{rows.length} staff</span>
          <button className="btn btn-primary" style={{ marginLeft: 'auto' }} disabled={!rows.length} onClick={exportXl}><Icon name="download" size={16} /> Download Excel</button>
        </div>
      </div>
      <div className="cards">{types.map((t) => <Stat key={t.code} label={`${t.code} days`} value={sum(t.code)} iconName="leave" tone="info" sub={t.name} />)}</div>
      <div className="card">
        <DataTable
          rows={rows.map((r) => ({ ...r, __key: r.empId }))}
          pageSize={20}
          emptyText={`No approved leave in ${H.monthLabel(st.month)}`}
          columns={[
            { key: 'name', label: 'Staff', sort: (r) => r.u.name, render: (r) => (ERP.users.byEmp(r.empId) ? <Person u={r.u} sub={`${r.u.empId}${r.u.designation ? ` · ${r.u.designation}` : ''}`} /> : <span className="mono">{r.empId}</span>) },
            { key: 'dept', label: 'Department', sort: (r) => r.u.dept || '', render: (r) => deptCode(r.u) },
            ...types.map((t) => ({ key: t.code, label: t.code, align: 'right', sort: (r) => r.days[t.code] || 0, render: (r) => r.days[t.code] || 0 })),
            { key: 'total', label: 'Total', align: 'right', render: (r) => <b>{r.total}</b> },
          ]}
        />
      </div>
    </div>
  );
}

// ======================================================================
// DAILY LEAVE REPORT
// ======================================================================
const dates = (l) => (l.from === l.to ? F.date(l.from) : `${F.date(l.from)} – ${F.date(l.to)}`);
const approvedText = (r) => (r.approvedAt ? `${F.date(r.approvedAt)}${r.approvedBy ? ` · ${r.approvedBy}` : ''}` : '—');
const shiftDay = (iso, n) => { const d = U.parseISO(iso); d.setDate(d.getDate() + n); return U.iso(d); };

function DailyLeaveReport() {
  useErp();
  const [st, set] = useKept('dlrep', () => ({ day: U.today(), dept: '', q: '' }));
  const all = H.dailyLeave(st.day);
  const rows = all.filter((r) => (!st.dept || r.u.dept === st.dept) && matches(r.u, st.q))
    .sort((a, b) => (a.u.dept || '').localeCompare(b.u.dept || '') || a.u.name.localeCompare(b.u.name));
  const types = ERP.LEAVE_TYPES;
  const sunday = U.parseISO(st.day).getDay() === 0;
  const exportXl = () => downloadXlsx(`leave_report_${st.day}.xlsx`,
    ['Employee code', 'Name', 'Designation', 'Department', 'Leave type', 'From', 'To', 'Days', 'Half day', 'Reason', 'Classes handled by', 'Applied on', 'Approved on', 'Approved by'],
    rows.map((r) => [r.u.empId, r.u.name, r.u.designation || '', r.u.dept || '', r.l.type, r.l.from, r.l.to, r.l.days, r.l.halfDay ? 'Yes' : 'No', r.l.reason || '', r.cover || '', r.l.appliedAt ? r.l.appliedAt.slice(0, 10) : '', r.approvedAt ? r.approvedAt.slice(0, 10) : '', r.approvedBy || '']), 'Leave report');
  return (
    <div className="section">
      <p className="muted" style={{ margin: 0 }}>Staff on approved leave on {F.date(st.day)}{sunday ? ' (a Sunday — not counted as a leave day)' : ''}. Only leave the Principal has finally approved is shown.</p>
      <div className="card">
        <div className="hr-filters">
          <button className="btn btn-ghost btn-sm" title="Previous day" onClick={() => set({ day: shiftDay(st.day, -1) })}>‹</button>
          <label className="field"><span>Day</span><input type="date" value={st.day} onChange={(e) => e.target.value && set({ day: e.target.value })} /></label>
          <button className="btn btn-ghost btn-sm" title="Next day" onClick={() => set({ day: shiftDay(st.day, 1) })}>›</button>
          {st.day !== U.today() ? <button className="btn btn-ghost btn-sm" onClick={() => set({ day: U.today() })}>Today</button> : null}
          <DeptSelect value={st.dept} onChange={(dept) => set({ dept })} list={all.map((r) => r.u)} />
          <SearchBox value={st.q} onChange={(q) => set({ q })} />
          <span className="muted small">{rows.length} on leave</span>
          <button className="btn btn-primary" style={{ marginLeft: 'auto' }} disabled={!rows.length} onClick={exportXl}><Icon name="download" size={16} /> Download Excel</button>
        </div>
      </div>
      <div className="cards">
        <Stat label="On leave" value={rows.length} iconName="users" tone="accent" sub={F.date(st.day)} />
        {types.map((t) => <Stat key={t.code} label={t.code} value={rows.filter((r) => r.l.type === t.code).length} iconName="leave" tone="info" sub={t.name} />)}
      </div>
      <div className="card">
        <DataTable
          rows={rows.map((r) => ({ ...r, __key: r.l.id }))}
          pageSize={20}
          emptyText={`Nobody is on approved leave on ${F.date(st.day)}`}
          columns={[
            { key: 'name', label: 'Staff', sort: (r) => r.u.name, render: (r) => (ERP.users.byEmp(r.empId) ? <Person u={r.u} sub={`${r.u.empId}${r.u.designation ? ` · ${r.u.designation}` : ''}`} /> : <span className="mono">{r.empId}</span>) },
            { key: 'dept', label: 'Dept', sort: (r) => r.u.dept || '', render: (r) => deptCode(r.u) },
            { key: 'type', label: 'Type', sort: (r) => r.l.type, render: (r) => <span title={F.leaveName(r.l.type)}>{r.l.type}{r.l.halfDay ? ' · ½' : ''}</span> },
            { key: 'dates', label: 'Leave dates', sort: (r) => r.l.from, render: (r) => dates(r.l) },
            { key: 'days', label: 'Days', align: 'right', sort: (r) => r.l.days, render: (r) => r.l.days },
            { key: 'reason', label: 'Reason', noSort: true, render: (r) => <span className="clamp-2">{r.l.reason || '—'}</span> },
            { key: 'cover', label: 'Classes handled by', sort: (r) => r.cover || '', render: (r) => r.cover ? <span>{r.cover}{r.l.coverNote ? <span className="muted small"> — {r.l.coverNote}</span> : null}</span> : '—' },
            { key: 'approved', label: 'Approved', sort: (r) => r.approvedAt || '', render: (r) => approvedText(r) },
          ]}
        />
      </div>
    </div>
  );
}

// ======================================================================
// APPROVED LEAVES (final Principal approval, for pay calculation)
// ======================================================================
function ApprovedLeaves() {
  useErp();
  const [st, set] = useKept('appr', () => ({ month: U.today().slice(0, 7), dept: '', q: '' }));
  const all = H.approvedLeaves(st.month);
  const rows = all.filter((r) => (!st.dept || r.u.dept === st.dept) && matches(r.u, st.q));
  const exportXl = () => downloadXlsx(`approved_leaves_${st.month || 'all'}.xlsx`,
    ['Employee code', 'Name', 'Designation', 'Department', 'Leave type', 'From', 'To', 'Days', 'Half day', 'Reason', 'Applied on', 'Recommended by', 'Approved on', 'Approved by'],
    rows.map((r) => [r.u.empId, r.u.name, r.u.designation || '', r.u.dept || '', r.l.type, r.l.from, r.l.to, r.l.days, r.l.halfDay ? 'Yes' : 'No', r.l.reason || '', r.l.appliedAt ? r.l.appliedAt.slice(0, 10) : '', r.recommendedBy || '', r.approvedAt ? r.approvedAt.slice(0, 10) : '', r.approvedBy || '']), 'Approved leaves');
  return (
    <div className="section">
      <p className="muted" style={{ margin: 0 }}>Every leave that has gone through the full process (HOD recommendation where there is one, then the Principal&apos;s final approval), for pay calculation. Newest approval first.</p>
      <div className="card">
        <div className="hr-filters">
          <label className="field"><span>Leave month</span><input type="month" value={st.month} onChange={(e) => set({ month: e.target.value })} /></label>
          {st.month ? <button className="btn btn-ghost btn-sm" onClick={() => set({ month: '' })}>All months</button> : null}
          <DeptSelect value={st.dept} onChange={(dept) => set({ dept })} list={all.map((r) => r.u)} />
          <SearchBox value={st.q} onChange={(q) => set({ q })} />
          <span className="muted small">{rows.length} approved leave{rows.length === 1 ? '' : 's'}</span>
          <button className="btn btn-primary" style={{ marginLeft: 'auto' }} disabled={!rows.length} onClick={exportXl}><Icon name="download" size={16} /> Download Excel</button>
        </div>
      </div>
      <div className="card">
        <DataTable
          rows={rows.map((r) => ({ ...r, __key: r.l.id }))}
          pageSize={20}
          emptyText={st.month ? `No approved leave in ${H.monthLabel(st.month)}` : 'No approved leave yet'}
          columns={[
            { key: 'name', label: 'Staff', sort: (r) => r.u.name, render: (r) => (ERP.users.byEmp(r.empId) ? <Person u={r.u} sub={`${r.u.empId}${r.u.designation ? ` · ${r.u.designation}` : ''}`} /> : <span className="mono">{r.empId}</span>) },
            { key: 'dept', label: 'Dept', sort: (r) => r.u.dept || '', render: (r) => deptCode(r.u) },
            { key: 'type', label: 'Type', sort: (r) => r.l.type, render: (r) => <span title={F.leaveName(r.l.type)}>{r.l.type}{r.l.halfDay ? ' · ½' : ''}</span> },
            { key: 'dates', label: 'Leave dates', sort: (r) => r.l.from, render: (r) => dates(r.l) },
            { key: 'days', label: 'Days', align: 'right', sort: (r) => r.l.days, render: (r) => r.l.days },
            { key: 'reason', label: 'Reason', noSort: true, render: (r) => <span className="clamp-2">{r.l.reason || '—'}</span> },
            { key: 'applied', label: 'Applied', sort: (r) => r.l.appliedAt || '', render: (r) => (r.l.appliedAt ? F.date(r.l.appliedAt) : '—') },
            { key: 'approved', label: 'Approved', sort: (r) => r.approvedAt || '', render: (r) => approvedText(r) },
          ]}
        />
      </div>
    </div>
  );
}

// ======================================================================
// PAGE
// ======================================================================
export default function HrPage() {
  const me = useRequireRole(['hr']);
  if (!me) return null;
  hrMe = me;
  const sections = [
    { id: 'dashboard', label: 'Dashboard', title: 'HR Office', icon: 'home', render: (u) => <Dashboard me={u} /> },
    { id: 'employees', label: 'Employees', icon: 'users', render: (u) => <Employees me={u} /> },
    { id: 'performance', label: 'Performance', title: 'Performance Reviews', icon: 'star', render: () => <Performance /> },
    { id: 'documents', label: 'Documents', icon: 'file', render: () => <Documents /> },
    { id: 'attendance', label: 'Attendance', title: 'Daily Attendance', icon: 'calendar', render: () => <Attendance /> },
    { id: 'regularizations', label: 'Regularizations', title: 'Attendance Regularizations', icon: 'clipboard', badge: () => ERP.regularizations.pending().length, render: (u) => <Regularizations me={u} /> },
    { id: 'leave-balances', label: 'Leave Balances', icon: 'leave', render: () => <LeaveBalances /> },
    { id: 'approved-leaves', label: 'Approved Leaves', title: 'Approved Leaves (for pay calculation)', icon: 'check', render: () => <ApprovedLeaves /> },
    { id: 'leave-report', label: 'Monthly Leave Report', icon: 'report', render: () => <MonthlyLeaveReport /> },
    { id: 'daily-leave-report', label: 'Daily Leave Report', icon: 'calendar', render: () => <DailyLeaveReport /> },
    { id: 'announcements', label: 'Announcements', icon: 'megaphone', render: (u) => <Announcements me={u} canPost /> },
  ];
  return <Shell user={me} sections={sections} />;
}
