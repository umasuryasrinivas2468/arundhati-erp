'use client';
/* A student's own personal details. Optional: the form opens by itself after sign-in until it is filled; the cross, Esc or
 * "Skip for now" closes it until the next sign-in. Profile opens it again (openPersonal()). A native <dialog>, like the profile panel. */
import { useEffect, useRef, useState } from 'react';
import ERP from '@/lib/erp';
import { useErp } from '@/lib/ErpProvider';
import { DOB_MIN, GENDERS, dobMax, personalProblem } from '@/lib/personal';
import { Icon } from './Icon';
import { toast } from './Toast';

const EVENT = 'open-personal';
export const openPersonal = () => window.dispatchEvent(new Event(EVENT));

export function PersonalDetails({ empId }) {
  useErp();
  const ref = useRef(null);
  const u = ERP.users.byEmp(empId);
  const [gender, setGender] = useState('');
  const [dob, setDob] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const open = () => {
      const p = ERP.users.byEmp(empId)?.personal;
      setGender(p?.gender || ''); setDob(p?.dob || ''); setError('');
      if (!ref.current.open) ref.current.showModal();
    };
    if (!ERP.users.byEmp(empId)?.personal && !ERP.personal.skipped()) open();
    window.addEventListener(EVENT, open);
    return () => window.removeEventListener(EVENT, open);
  }, [empId]);

  const close = () => { ERP.personal.skip(); ref.current.close(); };
  const submit = async (e) => {
    e.preventDefault();
    const problem = personalProblem({ gender, dob });
    if (problem) return setError(problem);
    setBusy(true);
    const failed = await ERP.personal.save({ gender, dob });
    setBusy(false);
    if (failed) return setError(failed);
    close(); toast('Personal details saved');
  };

  return (
    <dialog ref={ref} className="pd" aria-labelledby="pd-title" onCancel={ERP.personal.skip}>
      <form onSubmit={submit} noValidate>
        <header>
          <span className="pd-ic"><Icon name="user" /></span>
          <div><h2 id="pd-title">Personal Information</h2><p>Basic information (optional)</p></div>
          <button type="button" className="pp-x" aria-label="Skip and close" onClick={close}><Icon name="x" /></button>
        </header>
        <div className="pd-body">
          {error ? <div className="form-error" role="alert"><Icon name="alert" size={16} /><span>{error}</span></div> : null}
          <label className="field pd-wide"><span>Full Name</span><input value={u?.name || ''} disabled /></label>
          <label className="field"><span>Gender <i>*</i></span>
            <select value={gender} onChange={(e) => { setGender(e.target.value); setError(''); }} required>
              <option value="" disabled>Select gender</option>
              {GENDERS.map((g) => <option key={g}>{g}</option>)}
            </select>
          </label>
          <label className="field"><span>Programme</span><input value={u?.course || 'MBBS'} disabled /></label>
          <label className="field"><span>Designation</span><input value={u?.designation || 'Student'} disabled /></label>
          <label className="field"><span>Date of Birth <i>*</i></span>
            <input type="date" min={DOB_MIN} max={dobMax()} value={dob} onChange={(e) => { setDob(e.target.value); setError(''); }} required />
          </label>
          <p className="pd-wide"><Icon name="lock" size={14} /> Only you and the college admin can see these details.</p>
        </div>
        <footer>
          <button type="button" className="btn btn-ghost" onClick={close}>Skip for now</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </footer>
      </form>
    </dialog>
  );
}
