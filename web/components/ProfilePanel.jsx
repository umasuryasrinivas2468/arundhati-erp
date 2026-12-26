'use client';
/* The panel that slides in from the right: ID card with its QR code, then the settings. Opened by the button at the top
 * right and by "Open ID card" (openProfile()). A native <dialog>, so focus, Esc and the dimmed page come for free. */
import { useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import ERP from '@/lib/erp';
import { ACCENTS } from '@/lib/theme';
import { Icon } from './Icon';
import { toast } from './Toast';
import { initials } from './ui';

const EVENT = 'open-profile';
export const openProfile = () => window.dispatchEvent(new Event(EVENT));

const cardText = (u) => [
  'Arundhati Institute of Medical Sciences',
  `Name: ${u.name}`,
  ...(u.role === 'student' ? [`Roll No: ${u.rollNo}`, `Programme: ${u.designation}`, `Batch: ${u.batch}`, `Year: ${u.year}`]
    : [`Employee ID: ${u.empId}`, `Designation: ${u.designation || '-'}`, ...(u.dept ? [`Department: ${ERP.fmt.deptName(u.dept)}`] : [])]),
  ...(u.email ? [`Email: ${u.email}`] : []),
].join('\n');

function Switch({ label, on, onChange }) {
  return <label className="pp-row">{label}<input type="checkbox" role="switch" className="switch" checked={on} onChange={(e) => onChange(e)} /></label>;
}

export function ProfilePanel({ user, dark, onTheme, accent, onAccent, onLogout, profileHref }) {
  const ref = useRef(null);
  const [alerts, setAlerts] = useState(false);
  useEffect(() => {
    const open = () => { setAlerts(ERP.alertsOn()); if (!ref.current.open) ref.current.showModal(); };
    window.addEventListener(EVENT, open);
    return () => window.removeEventListener(EVENT, open);
  }, []);
  const close = () => ref.current.close();

  const student = user.role === 'student', text = cardText(user);
  const qr = useMemo(() => {
    try { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ scalable: true, margin: 0 }); } catch (e) { return ''; }
  }, [text]);

  const copy = () => navigator.clipboard.writeText(text).then(() => toast('ID details copied'), () => toast('Could not copy', 'bad'));
  const share = () => (navigator.share ? navigator.share({ title: 'My ID', text }).catch(() => {}) : copy());
  const toggleAlerts = async (e) => {
    const want = e.target.checked, on = await ERP.setAlerts(want);
    setAlerts(on);
    if (want && !on) toast('Your browser is blocking notifications for this site. Allow them in the address bar, then try again.', 'bad');
  };

  return (
    <dialog ref={ref} className="pp" aria-label="Profile" onClick={(e) => { if (e.target === ref.current) close(); }}>
      <div className="pp-in">
        <header><h2>Profile</h2><button className="pp-x" aria-label="Close" onClick={close}><Icon name="x" /></button></header>
        <div className="pp-body">
          <div className="pp-card">
            <div className="pp-top">
              <p><span>AIMS</span><span>{student ? 'Student ID' : 'Staff ID'}</span></p>
              <div><span className="pp-av">{initials(user.name)}</span><div><b>{user.name}</b><small>{(student ? [user.designation, user.batch, user.year && `Year ${user.year}`] : [user.designation, user.dept && ERP.fmt.deptName(user.dept)]).filter(Boolean).join(', ')}</small></div></div>
              <strong>{student ? user.rollNo : user.empId}</strong>
            </div>
            <div className="pp-qr">
              <div aria-label="QR code with these details" role="img" dangerouslySetInnerHTML={{ __html: qr }} />
              <p><b>{student ? 'Student QR' : 'Staff QR'}</b> · for ID checks</p>
            </div>
          </div>
          <div className="pp-btns">
            <button className="btn btn-ghost" onClick={copy}><Icon name="copy" size={16} /> Copy details</button>
            <button className="btn btn-ghost" onClick={share}><Icon name="share" size={16} /> Share</button>
          </div>
          <div className="pp-list">
            {profileHref ? <a className="pp-row" href={profileHref} onClick={close}>Full profile <Icon name="right" size={16} /></a> : null}
            <Switch label="Dark mode" on={dark} onChange={onTheme} />
            <Switch label="Notifications on this device" on={alerts} onChange={toggleAlerts} />
            <div className="pp-theme">
              <h3>Theme colour</h3>
              <AccentPicker accent={accent} onPick={onAccent} />
            </div>
            <button className="pp-row pp-out" onClick={() => { close(); onLogout(); }}><Icon name="logout" size={18} /> Log out</button>
          </div>
        </div>
      </div>
    </dialog>
  );
}

/* Round colour swatches and "any colour"; also in the small menu of the top bar. */
export function AccentPicker({ accent, onPick }) {
  return (
    <>
      <div className="sw-grid">
        {ACCENTS.map((c) => (
          <button key={c} aria-label={c} aria-pressed={accent.toLowerCase() === c.toLowerCase()} onClick={() => onPick(c)}>
            <span style={{ background: c }}>{accent.toLowerCase() === c.toLowerCase() ? <Icon name="check" size={16} /> : null}</span>
          </button>
        ))}
      </div>
      <label className="sw-any">Custom colour <input type="color" value={accent} onChange={(e) => onPick(e.target.value)} /></label>
    </>
  );
}

export default ProfilePanel;
