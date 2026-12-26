'use client';
import { Fragment, useEffect, useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import ERP from '@/lib/erp';
import { useErp } from '@/lib/ErpProvider';
import { toggleTheme, isDark, DEFAULT_ACCENT, getAccent, applyAccent } from '@/lib/theme';
import { Icon } from './Icon';
import { Avatar } from './ui';
import { toast } from './Toast';
import { AccentPicker, ProfilePanel, openProfile } from './ProfilePanel';

const ROLE_LABEL = { admin: 'Administrator', principal: 'Principal', dean: 'Dean', hod: 'Head of Department', faculty: 'Faculty / Staff', student: 'Student', hr: 'HR Office' };
const PORTAL_LABEL = { admin: 'Admin Portal', principal: 'Principal Portal', dean: 'Dean Portal', hod: 'HOD Portal', faculty: 'Faculty Portal', student: 'Student Portal', hr: 'HR Portal' };
const YEAR = { 1: '1st Year', 2: '2nd Year', 3: '3rd Year', 4: '4th Year' };
const NAV_KEY = 'arundhati-nav-small';

// Open a section by its '#id', also when it is the one already showing.
const go = (link) => { if (location.hash === link) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = link; };

export function Shell({ user, sections }) {
  useErp();
  const router = useRouter();
  const [hash, setHash] = useState('');
  const [navOpen, setNavOpen] = useState(false);
  const [small, setSmall] = useState(false); // the menu folded down to its icons
  const [menu, setMenu] = useState(''); // which pop-up is open: 'bell', 'accent', 'account' or none
  const [dark, setDark] = useState(false);
  const [accent, setAccent] = useState(DEFAULT_ACCENT);

  useEffect(() => { setDark(isDark()); setAccent(getAccent()); try { setSmall(localStorage.getItem(NAV_KEY) === '1'); } catch (e) {} }, []);
  useEffect(() => {
    const read = () => setHash(location.hash.slice(1));
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  useEffect(() => {
    const onDoc = (e) => { if (!e.target.closest?.('.pop')) setMenu(''); };
    const onKey = (e) => { if (e.key === 'Escape') setMenu(''); };
    document.addEventListener('click', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('click', onDoc); document.removeEventListener('keydown', onKey); };
  }, []);

  const active = sections.find((s) => s.id === hash && !s.href) || sections[0]; // href: an outside link, not a page

  // Keep document title + scroll in sync with the active section.
  useEffect(() => {
    document.title = `${active.label} · CampusHub`;
    window.scrollTo(0, 0);
    setNavOpen(false);
  }, [active]);

  const flip = (name) => setMenu((m) => (m === name ? '' : name));
  const theme = (e) => toggleTheme(e, (t) => setDark(t === 'dark'));
  const pickAccent = (hex) => { applyAccent(hex); setAccent(hex); };
  const fold = () => setSmall((v) => { try { localStorage.setItem(NAV_KEY, v ? '' : '1'); } catch (e) {} return !v; });
  const logout = () => { ERP.auth.logout(); router.replace('/'); };
  const hasProfile = sections.some((s) => s.id === 'profile');

  return (
    <div className={`app-shell${navOpen ? ' nav-open' : ''}${small ? ' nav-small' : ''}`}>
      <aside className="sidebar" id="sidebar">
        <a className="brand" href={ERP.auth.homeFor(user.role)}>
          <span className="brand-mark"><Icon name="home" size={18} /></span>
          <span className="nav-text"><b>CampusHub AIMS</b><small className="brand-portal">{PORTAL_LABEL[user.role] || 'Portal'}</small></span>
        </a>
        <nav className="nav">
          {sections.map((s, i) => {
            const n = s.badge ? s.badge() : 0;
            return (
              <Fragment key={s.id}>
                {s.group && s.group !== sections[i - 1]?.group ? <div className="nav-group">{s.group}</div> : null}
                <a href={s.href || `#${s.id}`} title={small ? s.label : undefined} className={active.id === s.id ? 'active' : ''} onClick={() => setNavOpen(false)} {...(s.href ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                  <Icon name={s.icon || 'home'} size={20} />
                  <span className="nav-text">{s.label}</span>
                  {s.badge && n ? <em className="nav-badge">{n}</em> : null}
                </a>
              </Fragment>
            );
          })}
        </nav>
        <button className="nav-fold" aria-label={small ? 'Open the menu' : 'Fold the menu'} title={small ? 'Open the menu' : 'Fold the menu'} onClick={fold}><Icon name="panel" size={16} /></button>
        <div className="sidebar-foot pop">
          <button className="me" aria-haspopup="menu" aria-expanded={menu === 'account'} onClick={() => flip('account')}>
            <Avatar name={user.name} size={36} />
            <span className="nav-text"><b>{user.name}</b><small>{user.email || user.designation || user.empId}</small></span>
            <Icon name="updown" size={16} />
          </button>
          {menu === 'account' ? (
            <div className="acct" role="menu">
              <b>{user.name}</b>
              <button role="menuitem" onClick={() => { setMenu(''); setNavOpen(false); if (hasProfile) go('#profile'); else openProfile(); }}><Icon name="user" size={16} /> View profile</button>
              <button role="menuitem" className="out" onClick={logout}><Icon name="logout" size={16} /> Log out</button>
            </div>
          ) : null}
        </div>
      </aside>

      <div className="scrim" onClick={() => setNavOpen(false)} />

      <div className="main">
        <header className="topbar">
          <button className="icon-btn only-mobile" aria-label="Menu" onClick={() => setNavOpen(true)}><Icon name="menu" /></button>
          <PageSearch sections={sections} />
          <div className="top-actions">
            <span className="top-year" title="Current academic year">
              <Icon name="calendarRange" size={14} />
              {user.role === 'student' && YEAR[user.year] ? <b>{YEAR[user.year]}</b> : null}
              <em>{ERP.fees.academicYear()}</em>
            </span>
            <span className="top-chip">{ROLE_LABEL[user.role]}</span>
            <Bell user={user} open={menu === 'bell'} onFlip={() => flip('bell')} onClose={() => setMenu('')} />
            <span className="top-line" />
            <button className="icon-btn" aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={theme}><Icon name={dark ? 'sun' : 'moon'} size={16} /></button>
            <div className="accent-switch pop">
              <button className="icon-btn accent-dot" aria-label="Choose accent colour" onClick={() => flip('accent')}><span className="accent-chip" /></button>
              {menu === 'accent' ? <div className="accent-panel"><b>Theme colour</b><AccentPicker accent={accent} onPick={pickAccent} /></div> : null}
            </div>
            <button className="top-user" aria-label="Open profile" onClick={openProfile}><Avatar name={user.name} size={28} /><span>{user.name.replace(/^(dr|mr|mrs|ms)\.?\s+/i, '').split(' ')[0]}</span></button>
          </div>
        </header>
        <main className="view">
          <div className="section fade-in" key={active.id}>
            <h1 className={active.ownTitle ? 'sr-only' : 'page-title'}>{active.title || active.label}</h1>
            {active.render(user)}
          </div>
        </main>
      </div>
      <ProfilePanel user={user} dark={dark} onTheme={theme} accent={accent} onAccent={pickAccent} onLogout={logout} profileHref={hasProfile ? '#profile' : ''} />
    </div>
  );
}

// "Search pages…": the pages of this portal by name; Enter opens the first one.
function PageSearch({ sections }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const t = q.trim().toLowerCase();
  const hits = t ? sections.filter((s) => `${s.label} ${s.title || ''}`.toLowerCase().includes(t)) : [];
  const pick = (s) => { setQ(''); setOpen(false); if (s.href) window.open(s.href, '_blank', 'noopener'); else go(`#${s.id}`); };
  const onKey = (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && hits.length) pick(hits[0]);
    else if (e.key === 'Escape') { setOpen(false); box.current.querySelector('input').blur(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const all = [...box.current.querySelectorAll('input, button')], next = all[all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) { e.preventDefault(); next.focus(); }
    }
  };
  return (
    <div className="top-search" ref={box} onKeyDown={onKey} onBlur={(e) => { if (!box.current.contains(e.relatedTarget)) setOpen(false); }}>
      <Icon name="search" size={15} />
      <input type="text" placeholder="Search pages…" aria-label="Search pages" value={q} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }} />
      {open && t ? (
        <div className="top-hits">
          {hits.map((s) => <button key={s.id} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s)}><Icon name={s.icon} size={16} /> {s.label}{s.soon ? <em>Soon</em> : null}</button>)}
          {hits.length ? null : <p>No page called “{q.trim()}”</p>}
        </div>
      ) : null}
    </div>
  );
}

function Bell({ user, open, onFlip, onClose }) {
  const [tab, setTab] = useState('all');
  const [alerts, setAlerts] = useState(true);
  const all = ERP.notifications.for(user.empId), unread = all.filter((n) => !n.read);
  const list = (tab === 'unread' ? unread : all).slice(0, 50);
  useEffect(() => { setAlerts(ERP.alertsOn()); }, [open]);

  // Something new while the portal is open: a message on the page, and a browser notification when alerts are on.
  const known = useRef(null);
  useEffect(() => {
    const fresh = known.current ? unread.filter((n) => !known.current.has(n.id)) : [];
    known.current = new Set(all.map((n) => n.id));
    if (!fresh.length) return;
    const title = fresh.length > 1 ? `${fresh.length} new notifications` : fresh[0].text, body = fresh[0].sub || '';
    toast(fresh.length === 1 && body ? `${title}: ${body}` : title);
    // ponytail: only while the portal is open in a tab; alerts with it closed need web push (a service worker and keys)
    if (ERP.alertsOn()) try { new Notification(title, { body, tag: fresh[0].id }).onclick = () => window.focus(); } catch (e) {}
  });

  const openOne = (n) => { ERP.notifications.markRead(user.empId, [n.id]); if (n.link) { onClose(); go(n.link); } };
  const enable = async () => { const on = await ERP.setAlerts(true); setAlerts(on); toast(on ? 'Alerts are on for this device' : 'Your browser is blocking notifications for this site', on ? 'ok' : 'bad'); };

  return (
    <div className="notif pop">
      <button className={`icon-btn plain${unread.length ? ' has-new' : ''}`} aria-label={`Notifications${unread.length ? `, ${unread.length} unread` : ''}`} aria-expanded={open} onClick={onFlip}>
        <Icon name="bell" size={18} />{unread.length ? <em className="notif-dot">{unread.length > 9 ? '9+' : unread.length}</em> : null}
      </button>
      {open ? (
        <div className="notif-panel">
          <header><h3>Notifications</h3>{alerts ? null : <button className="mini" onClick={enable}><Icon name="bellRing" size={12} /> Enable alerts</button>}<button className="notif-x" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button></header>
          <div className="notif-tabs">
            {['all', 'unread'].map((t) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}{t === 'unread' && unread.length ? ` (${unread.length})` : ''}</button>)}
            {unread.length ? <button className="mini" onClick={() => ERP.notifications.markRead(user.empId)}>Mark all read</button> : null}
          </div>
          <div className="notif-list">
            {list.map((n) => {
              const p = n.priority ? ERP.announcements.priorityMeta(n.priority) : null;
              return (
                <button key={n.id} className={`notif-item${n.read ? '' : ' unread'}`} onClick={() => openOne(n)}>
                  <span className={`notif-ic ${p?.cls || 'badge-warn'}`}><Icon name={n.link === '#announcements' ? 'megaphone' : 'alert'} size={14} /></span>
                  <span>
                    <b>{n.text}</b>{n.sub ? <small>{n.sub}</small> : null}
                    <span className="notif-foot">{p ? <em className={p.cls}>{p.label}</em> : null}{ERP.fmt.ago(n.at)}</span>
                  </span>
                </button>
              );
            })}
            {list.length ? null : <p className="notif-none"><Icon name="bell" size={24} />{tab === 'unread' ? 'You have read everything.' : 'No notifications yet.'}</p>}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// Programmatic section navigation (mirror of ERP.ui.go) for use inside pages.
export const goSection = (id) => { if (typeof location !== 'undefined') go(`#${id}`); };

export default Shell;
