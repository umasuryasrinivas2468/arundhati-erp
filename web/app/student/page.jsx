'use client';
import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import ERP from '@/lib/erp';
import { passwordProblem, PASSWORD_RULES_TEXT } from '@/lib/passwordPolicy';
import { useErp, useRequireRole } from '@/lib/ErpProvider';
import { Shell } from '@/components/Shell';
import { Icon } from '@/components/Icon';
import { Stat, Empty, Avatar, ComingSoon, AnnouncementCard } from '@/components/ui';
import { AttendanceCalendar, CalendarLegend } from '@/components/Calendar';
import { DataTable } from '@/components/DataTable';
import { Timetable, fetchTimetable } from '@/components/Timetable';
import { openModal } from '@/components/Modal';
import { MyCoordinator } from '@/components/Coordinators';
import { toast } from '@/components/Toast';
import { FULL_MONTHS, monthRange } from '@/lib/dates';
import { DAYS, KIND, addDays, dayInfo, dayRows, fmt12, toMin } from '@/lib/timetable';

const { fmt } = ERP;
const ROLE_LABEL = { admin: 'Administrator', principal: 'Principal', dean: 'Dean', hod: 'Head of Department', faculty: 'Faculty / Staff', student: 'Student' };

const nameOf = (empId) => ERP.users.byEmp(empId)?.name || empId;

const now = new Date();
const LMS_URL = 'https://lms.aims.ac.in/';

// ---------- QR + student ID card ----------
const studentQrText = (u) => [
  'Arundhati Institute of Medical Sciences',
  `Name: ${u.name}`,
  `Roll No: ${u.rollNo}`,
  `Programme: ${u.designation}`,
  `Batch: ${u.batch}`,
  `Year: ${u.year}`,
  `Email: ${u.email}`,
].join('\n');

function IdCard({ u }) {
  const qr = useMemo(() => {
    try {
      const q = qrcode(0, 'M');
      q.addData(studentQrText(u));
      q.make();
      return q.createSvgTag({ scalable: true, margin: 0 });
    } catch (e) { return ''; }
  }, [u]);

  return (
    <div className="idcard">
      <div className="idcard-top">
        <span className="idcard-mark"><Icon name="cross" size={18} /></span>
        <div className="idcard-inst"><b>Arundhati Institute of Medical Sciences</b><small>Student Identity</small></div>
      </div>
      <div className="idcard-body">
        <Avatar name={u.name} size={60} />
        <div className="idcard-id">
          <h3>{u.name}</h3>
          <span className="idcard-prog">{u.designation}</span>
        </div>
      </div>
      <dl className="idcard-grid">
        <div><dt>Roll No.</dt><dd>{u.rollNo}</dd></div>
        <div><dt>Batch</dt><dd>{u.batch}</dd></div>
        <div><dt>Email</dt><dd className="trunc" title={u.email}>{u.email}</dd></div>
        <div><dt>Year</dt><dd>Year {u.year}</dd></div>
      </dl>
      <div className="idcard-foot">
        <div className="idcard-foottext"><b>{ERP.INSTITUTION}</b>Scan the QR for student details</div>
        {qr
          ? <div className="idcard-qr" title="Scan for student details" aria-label="QR code of student details" dangerouslySetInnerHTML={{ __html: qr }} />
          : <span className="idcard-barcode" aria-hidden="true" />}
      </div>
    </div>
  );
}

const openIdCard = (u) => openModal({ title: 'ID card', body: <IdCard u={u} />, actions: [{ label: 'Close', tone: 'ghost' }] });

// ================= DASHBOARD =================
// The next class (or the one running now) and what follows it that day.
function DayCard() {
  const [tt, setTt] = useState(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    fetchTimetable().then(setTt).catch(() => setTt({ ok: false }));
    const tick = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(tick);
  }, []);

  const mins = now.getHours() * 60 + now.getMinutes();
  let day = now, rows = [];
  for (let i = 0; tt?.slots?.length && i < 14 && !rows.length; i++) {
    day = addDays(now, i);
    if (!dayInfo(day, tt.calendar)?.off) rows = dayRows(day, tt).filter((r) => r.slot && !r.slot.cancelled && (i || toMin(r.end) > mins));
  }
  const title = (x) => x.title || tt.subjects.find((k) => k.code === x.subject)?.name || x.subject;
  const [first] = rows;
  const live = first && day === now ? toMin(first.start) <= mins : false;
  const [time, ampm] = first ? fmt12(first.start).split(' ') : [];

  return (
    <div className="card sd-day">
      <div className="card-head" style={{ margin: 0 }}><h3>{DAYS[day.getDay()]}<span>{day.getDate()} {FULL_MONTHS[day.getMonth()]}</span></h3><a className="link-more" href="#timetable">Full timetable ›</a></div>
      {!tt ? <p className="muted">Loading your timetable…</p> : !first ? <Empty msg="Your classes will appear here once the college publishes your timetable." iconName="calendar" /> : (
        <>
          <div className="sd-next">
            <span className="sd-time">{time}<small>{ampm}</small></span>
            <div>
              <h2>{title(first.slot)}</h2>
              <p>{[live ? 'Now' : '', first.slot.room, first.slot.faculty].filter(Boolean).join(' · ') || KIND[first.slot.kind]}</p>
            </div>
          </div>
          <ol className="sd-later">
            {rows.slice(0, 5).map((r) => <li key={r.period.id}><time>{fmt12(r.start)}</time><b>{title(r.slot)}</b>{r.slot.room || KIND[r.slot.kind]}</li>)}
          </ol>
        </>
      )}
    </div>
  );
}

function Dashboard({ me }) {
  useErp();
  const [from, to] = monthRange(now.getFullYear(), now.getMonth());
  const s = ERP.attendance.summaryFor(me.empId, from, to);
  const total = ERP.attendance.forEmp(me.empId).length;
  const anns = ERP.announcements.forUser(me).slice(0, 4);
  const ringColor = `var(${s.percent >= 85 ? '--ok' : s.percent >= 75 ? '--warn' : '--bad'})`;

  return (
    <>
      <div className="sd-top">
        <div className="card sd-me">
          <div className="sd-who"><Avatar name={me.name} size={56} tile /><div><h2>{me.name}</h2><p>{me.designation}</p></div></div>
          <dl className="sd-two">
            <div><dt>Roll number</dt><dd>{me.rollNo}</dd></div>
            <div><dt>Batch</dt><dd>{me.batch}</dd></div>
          </dl>
          <div className="sd-line"><span className="sd-lab">Spot an error?</span><div>Contact <MyCoordinator /> or the ERP administrator.</div></div>
          <button className="btn btn-ghost btn-block" onClick={() => openIdCard(me)}><Icon name="id" size={16} /> Open ID card</button>
        </div>
        <DayCard />
      </div>

      <div className="sd-mid">
        <div className="card">
          <div className="card-head"><h3>Attendance</h3><a className="link-more" href="#attendance">Full view ›</a></div>
          <div className="sd-att">
            <div className="st-ring" style={{ '--p': s.total ? Math.min(100, s.percent) : 0, '--rc': ringColor }}><div className="st-ring-in"><b>{s.total ? `${s.percent}%` : '—'}</b></div></div>
            <div>
              <span className={`badge badge-${!s.total ? 'muted' : s.percent < 75 ? 'warn' : 'ok'}`}>{!s.total ? 'No records yet' : s.percent < 75 ? 'Below 75%' : 'On track'}</span>
              <p>{s.total ? 'A minimum of 75% is required to sit for university exams.' : 'No attendance has been uploaded for your batch yet. A minimum of 75% is required to sit for university exams.'}</p>
            </div>
          </div>
          <dl className="sd-facts">
            <div><dt>Present</dt><dd>{s.P + s.OD}</dd></div>
            <div><dt>Absent</dt><dd>{s.A}</dd></div>
            <div><dt>On leave</dt><dd>{s.L}</dd></div>
            <div><dt>All records</dt><dd>{total}</dd></div>
          </dl>
          <p className="sd-lab" style={{ margin: '0 0 12px' }}>{FULL_MONTHS[now.getMonth()]} {now.getFullYear()}</p>
          <div className="cal-wrap"><AttendanceCalendar empId={me.empId} year={now.getFullYear()} month={now.getMonth()} mini /></div>
          <CalendarLegend />
        </div>
        <div className="section">
          <div className="card">
            <div className="card-head"><h3>Quick actions</h3></div>
            <div className="qa-grid">
              <a className="qa" href="#courses"><Icon name="cap" /><b>Courses</b></a>
              <a className="qa" href={LMS_URL} target="_blank" rel="noopener noreferrer"><Icon name="file" /><b>LMS</b></a>
              <a className="qa soon" href="#fees"><Icon name="wallet" /><b>Fees Payment</b></a>
              <a className="qa soon" href="#hostel"><Icon name="bed" /><b>Hostel</b></a>
              <a className="qa" href="#transport"><Icon name="bus" /><b>Transport</b></a>
              <a className="qa" href="#profile"><Icon name="user" /><b>Profile</b></a>
            </div>
          </div>
          <div className="card">
            <div className="card-head"><h3>Campus feed</h3><a className="link-more" href="#announcements">All announcements ›</a></div>
            {anns.length ? (
              <ul className="feed">
                {anns.map((a) => <li key={a.id}><a href="#announcements"><span><b>{a.title}</b><small>{a.body || nameOf(a.by)}</small></span><time>{fmt.ago(a.at)}</time><span aria-hidden="true" style={{ flex: 'none' }}>›</span></a></li>)}
              </ul>
            ) : <Empty msg="No announcements" iconName="megaphone" />}
          </div>
        </div>
      </div>
    </>
  );
}

// ================= ANNOUNCEMENTS =================
function Announcements({ me }) {
  useErp();
  const list = ERP.announcements.forUser(me);
  return (
    <div className="section" style={{ gap: 14 }}>
      <p className="muted" style={{ margin: 0 }}>{list.length} notice{list.length === 1 ? '' : 's'} for you</p>
      <div className="ann-list">
        {list.length ? list.map((a) => <AnnouncementCard key={a.id} a={a} />) : <div className="card"><Empty msg="No announcements yet" iconName="megaphone" /></div>}
      </div>
    </div>
  );
}

// ================= PROFILE =================
function Profile({ me }) {
  useErp();
  const u = ERP.users.byEmp(me.empId);
  const all = ERP.attendance.forEmp(me.empId);
  const overall = ERP.attendance.summarize(all);

  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState({});
  const [err, setErr] = useState({ msg: '', field: '' });

  let score = 0; if (next.length >= 6) score++; if (next.length >= 10) score++; if (/[A-Z]/.test(next) && /[a-z]/.test(next)) score++; if (/\d/.test(next)) score++; if (/[^A-Za-z0-9]/.test(next)) score++;

  const submit = async (e) => {
    e.preventDefault(); setErr({ msg: '', field: '' });
    const fail = (msg, field) => { setErr({ msg, field }); toast(msg, 'bad'); };
    if (!cur) return fail('Enter your current password', 'cur');
    const problem = passwordProblem(next, cur);
    if (problem) return fail(problem, 'next');
    if (next !== confirm) return fail('Passwords do not match', 'confirm');
    const error = await ERP.auth.changePassword(cur, next);
    if (error) return fail(error, /current/i.test(error) ? 'cur' : 'next');
    setCur(''); setNext(''); setConfirm('');
    toast('Password updated successfully');
  };

  const pwField = (label, field, val, set, autoComplete) => (
    <label className={`field${err.field === field ? ' err' : ''}`}><span>{label}</span>
      <div className="pw-wrap">
        <input type={show[field] ? 'text' : 'password'} autoComplete={autoComplete} value={val} onChange={(e) => { set(e.target.value); setErr({ msg: '', field: '' }); }} />
        <button type="button" onClick={() => setShow((sx) => ({ ...sx, [field]: !sx[field] }))}>{show[field] ? 'Hide' : 'Show'}</button>
      </div>
    </label>
  );

  return (
    <div className="section narrow">
      <section className="card">
        <div className="pf">
          <Avatar name={u.name} size={64} tile />
          <div><h2 className="page-title">{u.name}</h2><p>{u.designation ? <><b>{u.designation}</b><i>/</i></> : null}Year {u.year}</p></div>
          <button className="btn btn-ghost" onClick={() => openIdCard(u)}><Icon name="id" size={16} /> Open ID card</button>
        </div>
        <dl className="pf-facts">
          <div><dt>Roll number</dt><dd>{u.rollNo}</dd></div>
          <div><dt>Batch</dt><dd>{u.batch}</dd></div>
          <div><dt>Study year</dt><dd>Year {u.year}</dd></div>
          <div><dt>Overall attendance</dt><dd>{all.length ? `${overall.percent}%` : '—'}</dd></div>
        </dl>
      </section>
      <div className="half">
      <section className="card">
        <div className="card-head"><h3>Personal information</h3></div>
        <dl className="kv">
          <dt>Full name</dt><dd>{u.name}</dd>
          <dt>Programme</dt><dd>{u.designation}</dd>
          <dt>College email</dt><dd><a href={`mailto:${u.email}`}>{u.email}</a></dd>
          <dt>Login (email)</dt><dd>{u.username}</dd>
          <dt>Role</dt><dd>{ROLE_LABEL[u.role]}</dd>
          <dt>Days on record</dt><dd>{all.length || <span className="muted">No records yet</span>}</dd>
        </dl>
        <p className="muted small" style={{ margin: '16px 0 0' }}>To correct any of these details, please contact the ERP administrator or <MyCoordinator />.</p>
      </section>
      <form className="card" onSubmit={submit} noValidate>
        <div className="card-head"><div><h3>Change password</h3><p>{PASSWORD_RULES_TEXT}</p></div></div>
        {err.msg ? <div className="form-error"><Icon name="alert" size={16} /><span>{err.msg}</span></div> : null}
        {pwField('Current password', 'cur', cur, setCur, 'current-password')}
        {pwField('New password', 'next', next, setNext, 'new-password')}
        <div className="pw-strength"><div style={{ width: next ? `${Math.max(12, score * 20)}%` : 0, background: `var(${score <= 1 ? '--bad' : score <= 3 ? '--warn' : '--ok'})` }} /></div>
        {pwField('Confirm new password', 'confirm', confirm, setConfirm, 'new-password')}
        <button className="btn btn-primary btn-block" type="submit"><Icon name="check" size={16} /> Update password</button>
        <p className="muted small" style={{ margin: '12px 0 0' }}>Your first-time password is your roll number — change it to something only you know.</p>
      </form>
      </div>
    </div>
  );
}

// ================= FEES PAYMENT =================
const FEE_TONE = { paid: 'ok', partial: 'warn', pending: 'info', none: 'info' };
const FEE_LABEL = { paid: 'Paid in full', partial: 'Partially paid', pending: 'Yet to update', none: 'Not assigned' };

function openReceipt(p, me, category) {
  const body = (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <div><div className="muted small" style={{ fontWeight: 600 }}>Receipt no.</div><h2>{p.id}</h2></div>
        <span className="badge badge-ok">Paid</span>
      </div>
      <dl className="kv">
        <dt>Student</dt><dd>{me.name}</dd>
        <dt>Roll number</dt><dd><code>{me.rollNo}</code></dd>
        <dt>Programme</dt><dd>{me.designation}</dd>
        <dt>Fee category</dt><dd>Category {category}</dd>
        <dt>Academic year</dt><dd>{p.academicYear}</dd>
        <dt>Amount paid</dt><dd><b>{fmt.inr(p.amount)}</b></dd>
        <dt>Payment mode</dt><dd>{p.mode}</dd>
        <dt>Reference</dt><dd><code>{p.reference || '—'}</code></dd>
        <dt>Paid on</dt><dd>{fmt.dateTime(p.at)}</dd>
      </dl>
      <p className="muted small" style={{ margin: '18px 0 0' }}>This is a system-generated receipt from {ERP.INSTITUTION}. For any discrepancy, contact the accounts office.</p>
    </div>
  );
  openModal({ title: 'Payment receipt', body, actions: [{ label: 'Close', tone: 'ghost' }] });
}

function Fees({ me }) {
  useErp();
  const s = ERP.fees.summaryFor(me.rollNo);
  const hasPayments = s.payments.length > 0;

  if (!s.category) {
    return (
      <div className="card">
        <div className="card-head"><div><h3>Fees</h3><p>Academic year {s.academicYear}</p></div></div>
        <Empty msg="A fee category has not been assigned to your account yet. Please contact the accounts office." iconName="wallet" />
      </div>
    );
  }

  const rows = s.payments.map((p, i) => ({ ...p, __key: `${p.id}-${i}` }));
  const columns = [
    { key: 'at', label: 'Date', render: (p) => <span title={fmt.dateTime(p.at)}>{fmt.date(p.at)}</span> },
    { key: 'amount', label: 'Amount', align: 'right', render: (p) => <b>{fmt.inr(p.amount)}</b> },
    { key: 'mode', label: 'Mode' },
    { key: 'reference', label: 'Reference', render: (p) => <code>{p.reference || '—'}</code> },
    { key: 'id', label: '', noSort: true, align: 'right', render: (p) => <button className="btn btn-ghost btn-sm" onClick={() => openReceipt(p, me, s.category)}><Icon name="download" size={14} /> Receipt</button> },
  ];

  return (
    <>
      <div className="hero fx-hero">
        <div style={{ position: 'relative', zIndex: 1 }}>
          <p style={{ margin: '0 0 4px', opacity: .85, fontWeight: 600 }}>Tuition fee · {s.academicYear}</p>
          <h2>{fmt.inr(s.annual)} <small style={{ fontSize: 15, fontWeight: 600, opacity: .85 }}>/ year</small></h2>
          <div className="hero-meta">
            <span className="chip"><Icon name="wallet" size={14} /> Category {s.category}</span>
            <span className="chip"><Icon name="cap" size={14} /> {me.designation}</span>
            <span className="chip"><Icon name={s.status === 'paid' ? 'check' : 'clock'} size={14} /> {FEE_LABEL[s.status]}</span>
          </div>
        </div>
      </div>

      <div className="cards">
        <Stat label="Annual fee" value={fmt.inr(s.annual)} iconName="rupee" tone="accent" sub={`Category ${s.category} · ${s.academicYear}`} />
        <Stat label="Amount paid" value={hasPayments ? fmt.inr(s.paid) : '—'} iconName="check" tone={hasPayments ? 'ok' : 'info'} sub={hasPayments ? `${s.payments.length} payment${s.payments.length === 1 ? '' : 's'}` : 'Not updated yet'} />
        <Stat label="Balance due" value={hasPayments ? fmt.inr(s.balance) : '—'} iconName="alert" tone={hasPayments && s.balance ? 'bad' : 'info'} sub={hasPayments ? (s.balance ? 'Pending payment' : 'Nothing due') : 'Not updated yet'} />
        <Stat label="Status" value={FEE_LABEL[s.status]} iconName="wallet" tone={FEE_TONE[s.status]} sub={hasPayments ? `${s.percent}% of annual fee` : 'Awaiting accounts update'} />
      </div>

      <div className="card">
        <div className="card-head"><div><h3>Payment history</h3><p>{hasPayments ? 'Your recorded payments for this academic year' : 'No payments recorded yet'}</p></div></div>
        {hasPayments ? (
          <DataTable columns={columns} rows={rows} pageSize={8} emptyText="No payments recorded yet" />
        ) : (
          <Empty msg="Fee payment details are yet to be updated. Once the accounts office records your payment, it will appear here with a receipt." iconName="wallet" />
        )}
      </div>
    </>
  );
}

// ---------- Courses: the subjects in my timetable, with whoever is assigned to teach them ----------
function Courses() {
  const [tt, setTt] = useState(null);
  useEffect(() => { fetchTimetable().then(setTt).catch(() => setTt({ ok: false })); }, []);
  if (!tt) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading your courses…</p></div>;
  const used = new Set((tt.slots || []).map((s) => s.subject).filter((c) => c !== 'CLI' && c !== 'SPO')); // the clinical-posting slot and sports are not courses
  const rows = (tt.subjects || []).filter((s) => used.has(s.code)).map((s) => ({
    code: s.code, name: s.name,
    faculty: [...new Set([ // whoever the timetable or the department's dated schedule names
      ...tt.slots.filter((x) => x.subject === s.code && x.faculty).map((x) => x.faculty),
      ...(tt.taught || []).filter((x) => x.subject === s.code).flatMap((x) => x.teachers.split('; ')),
    ])].join(', '),
  }));
  if (!rows.length) return <div className="card"><Empty msg="Your courses will appear here once the college publishes your timetable." iconName="cap" /></div>;
  return (
    <section className="card co-card">
      <header><h3>Active enrolment</h3><p>{tt.batch?.label || ''}</p></header>
      <ul className="co-list">
        {rows.map((r) => <li key={r.code}>{r.code}<b>{r.name}</b>{r.faculty}</li>)}
      </ul>
    </section>
  );
}

// ================= PAGE =================
export default function StudentPage() {
  const me = useRequireRole(['student']);
  if (!me) return null;
  const sections = [
    { id: 'dashboard', ownTitle: true, label: 'Dashboard', icon: 'home', render: (u) => <Dashboard me={u} /> },
    { id: 'timetable', ownTitle: true, group: 'Classes', label: 'Timetable', icon: 'clock', render: () => <Timetable /> },
    { id: 'courses', group: 'Classes', label: 'Courses', icon: 'cap', render: () => <Courses /> },
    { id: 'lms', group: 'Classes', label: 'LMS', icon: 'file', href: LMS_URL },
    { id: 'attendance', group: 'Classes', label: 'My Attendance', icon: 'calendar', render: () => <ComingSoon iconName="calendar" /> },
    { id: 'fees', group: 'Campus', label: 'Fees Payment', icon: 'wallet', render: () => <ComingSoon iconName="wallet" /> }, // <Fees me={u} /> once fees are ready
    { id: 'hostel', group: 'Campus', label: 'Hostel', icon: 'bed', render: () => <ComingSoon iconName="bed" /> },
    { id: 'transport', group: 'Campus', label: 'Transport', icon: 'bus', render: () => (
      <ComingSoon iconName="bus">
        {/* Google Maps directions to the campus, from wherever the student is */}
        <a className="btn btn-primary" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent('Arundhati Institute of Medical Sciences, Hyderabad')}`} target="_blank" rel="noopener noreferrer"><Icon name="pin" size={16} /> Reach us</a>
      </ComingSoon>
    ) },
    { id: 'announcements', group: 'Updates', label: 'Announcements', icon: 'megaphone', render: (u) => <Announcements me={u} /> },
    { id: 'profile', ownTitle: true, group: 'Updates', label: 'Profile', icon: 'id', render: (u) => <Profile me={u} /> },
  ];
  return <Shell user={me} sections={sections} />;
}
