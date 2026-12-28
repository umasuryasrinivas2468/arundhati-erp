'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import ERP from '@/lib/erp';
import { useErp } from '@/lib/ErpProvider';
import { Icon } from '@/components/Icon';
import { passwordProblem, PASSWORD_RULES_TEXT } from '@/lib/passwordPolicy';

const REMEMBER_KEY = 'aims.username';

export default function LoginPage() {
  useErp();
  const router = useRouter();
  const [showPw, setShowPw] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [mustChange, setMustChange] = useState(false); // default or temporary password: a new one is needed to get in
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [okName, setOkName] = useState('');
  const [remember, setRemember] = useState(true); // keeps the username on this device, never the password
  const formRef = useRef(null);
  const busyRef = useRef(false);

  useEffect(() => {
    setUsername(localStorage.getItem(REMEMBER_KEY) || '');
    const u = ERP.auth.current();
    if (u) router.replace(ERP.auth.homeFor(u.role));
  }, [router]);

  const shake = () => {
    const f = formRef.current; if (!f) return;
    f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake');
  };
  const fail = (msg) => { setError(msg); setInfo(''); setBusy(false); busyRef.current = false; shake(); };

  const attempt = (user, pass, newPass) => {
    if (busyRef.current) return;
    if (!user.trim() || !pass) return fail('Enter both username and password.');
    setBusy(true); busyRef.current = true; setError('');
    ERP.auth.login(user, pass, newPass).then((u) => {
      if (remember) localStorage.setItem(REMEMBER_KEY, user.trim()); else localStorage.removeItem(REMEMBER_KEY);
      setOkName(u.name.split(' ').slice(0, 2).join(' '));
      setTimeout(() => router.push(ERP.auth.homeFor(u.role)), 380);
    }, (e) => {
      if (e.mustChange && newPass === undefined) { setMustChange(true); setShowPw(false); setInfo(''); setBusy(false); busyRef.current = false; return; }
      fail(e.message);
    });
  };

  const onSubmit = (e) => {
    e.preventDefault();
    if (!mustChange) return attempt(username, password);
    const problem = passwordProblem(next, password) || (next !== confirm && 'Passwords do not match.');
    if (problem) return fail(problem);
    attempt(username, password, next);
  };
  const backToSignIn = () => { setMustChange(false); setPassword(''); setNext(''); setConfirm(''); setError(''); setShowPw(false); };

  return (
    <div className="lg-page">
      <header className="lg-top">
        <img className="lg-logo" src="/aims-logo.webp" alt="Arundathi Institute of Medical Sciences and Hospital" />
        <ul className="lg-marks" aria-label="Approvals and accreditation">
          <li><img src="/nmc.webp" alt="National Medical Commission" /></li>
          <li><img src="/nabh.webp" alt="NABH accredited hospital" /></li>
          <li><img src="/knruhs.webp" alt="Affiliated to Kaloji Narayana Rao University of Health Sciences" /></li>
        </ul>
      </header>

      <main className="lg-wrap">
        <form className="lg-card" ref={formRef} onSubmit={onSubmit} noValidate autoComplete="on">
          <header className="lg-head">
            <h1 className="lg-title">{mustChange ? 'New password' : 'Welcome back'}</h1>
            <p className="lg-sub">{mustChange ? 'Set a new password to continue.' : 'Sign in with your college credentials.'}</p>
          </header>
          {error && <div className="lg-err" role="alert"><Icon name="alert" size={16} /><span>{error}</span></div>}
          {info && !error && <div className="lg-info"><Icon name="alert" size={16} /><span>{info}</span></div>}
          {mustChange ? <>
            <div className="lg-info"><Icon name="alert" size={16} /><span>You are using a default or temporary password. Choose your own to open your portal.</span></div>
            <input type="hidden" name="username" autoComplete="username" value={username} readOnly />
            <label className="field">
              <span>New password</span>
              <div className="pw-wrap">
                <input key="next" name="new-password" type={showPw ? 'text' : 'password'} autoComplete="new-password" autoFocus aria-describedby="pw-rules"
                  value={next} onChange={(e) => { setNext(e.target.value); setError(''); }} required />
                <button type="button" className="pw-toggle" aria-label={showPw ? 'Hide password' : 'Show password'} onClick={() => setShowPw((v) => !v)}>
                  <Icon name={showPw ? 'eyeOff' : 'eye'} />
                </button>
              </div>
              <small id="pw-rules">{PASSWORD_RULES_TEXT}</small>
            </label>
            <label className="field">
              <span>Confirm new password</span>
              <input name="confirm-password" type={showPw ? 'text' : 'password'} autoComplete="new-password"
                value={confirm} onChange={(e) => { setConfirm(e.target.value); setError(''); }} required />
            </label>
            <div className="lg-row"><button type="button" className="lg-forgot" onClick={backToSignIn}>Back to sign in</button></div>
          </> : <>
          <label className="field">
            <span className="sr-only">Username</span>
            <div className="lg-in"><Icon name="user" size={18} />
              <input name="username" autoComplete="username" placeholder="Roll Number, Email or Username" value={username}
                onChange={(e) => { setUsername(e.target.value); setError(''); setInfo(''); }} required />
            </div>
          </label>
          <label className="field">
            <span className="sr-only">Password</span>
            <div className="pw-wrap lg-in"><Icon name="lock" size={18} />
              <input name="password" type={showPw ? 'text' : 'password'} autoComplete="current-password" placeholder="Password"
                value={password} onChange={(e) => { setPassword(e.target.value); setError(''); setInfo(''); }} required />
              <button type="button" className="pw-toggle" aria-label={showPw ? 'Hide password' : 'Show password'} onClick={() => setShowPw((v) => !v)}>
                <Icon name={showPw ? 'eyeOff' : 'eye'} />
              </button>
            </div>
          </label>
          <div className="lg-row">
            <label className="lg-remember"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember me</label>
            <button type="button" className="lg-forgot" onClick={() => { setInfo('Contact your administrator to reset your password.'); setError(''); }}>
              Forgot password?
            </button>
          </div>
          </>}
          <button className="btn btn-primary btn-block lg-submit" type="submit" disabled={busy}>
            {okName ? <><Icon name="check" size={16} /> Welcome, {okName}</> : busy ? <><span className="spin" /> {mustChange ? 'Saving…' : 'Signing in…'}</> : <>{mustChange ? 'Save and continue' : 'Continue'} <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></svg></>}
          </button>
          <p className="lg-note">Facing an issue? Contact <a href="mailto:23r21a66h5@mlrit.ac.in">23r21a66h5@mlrit.ac.in</a></p>
        </form>
      </main>

      <footer className="lg-foot">
        <span>© {new Date().getFullYear()} Arundathi Institute of Medical Sciences, Hyderabad</span>
        <span><Icon name="lock" size={15} /> CampusHub AIMS • Official Portal</span>
      </footer>
    </div>
  );
}
