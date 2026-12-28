'use client';
/* Learning Resources. Students see what was uploaded for their class; faculty (canUpload) add and delete their own. */
import { useEffect, useState } from 'react';
import ERP from '@/lib/erp';
import { ACCEPT, CATEGORIES, MAX_FILE } from '@/lib/resources';
import { Icon } from './Icon';
import { Empty } from './ui';
import { openModal, confirmBox } from './Modal';
import { toast } from './Toast';
import { readFile } from './hr';

async function api(url, init) {
  const j = await fetch(url, { cache: 'no-store', ...init }).then((r) => r.json()).catch(() => ({}));
  if (!j.ok) throw new Error(j.error || 'Could not reach the server');
  return j;
}

const fileSize = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

function UploadForm({ batches, subjects, onDone }) {
  const [v, setV] = useState({ title: '', category: CATEGORIES[0], subject: '', batch: '', unit: '', description: '', link: '' });
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    if (!file && !v.link.trim()) return setErr('Attach a file or add a link');
    if (file && file.size > MAX_FILE) return setErr('The file must be under 10 MB');
    setBusy(true); setErr('');
    try {
      await api('/api/resources', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...v, file: file && await readFile(file) }) });
      toast('Resource uploaded');
      onDone();
    } catch (ex) { setErr(ex.message); setBusy(false); }
  };

  return (
    <form onSubmit={submit}>
      <label className="field"><span>Title *</span><input value={v.title} onChange={set('title')} maxLength={150} required /></label>
      <div className="grid-2">
        <label className="field"><span>Category *</span><select value={v.category} onChange={set('category')}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label className="field"><span>Class *</span><select value={v.batch} onChange={set('batch')} required><option value="">Choose…</option>{batches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label>
        <label className="field"><span>Subject *</span><select value={v.subject} onChange={set('subject')} required><option value="">Choose…</option>{subjects.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
        <label className="field"><span>Unit / topic</span><input value={v.unit} onChange={set('unit')} maxLength={120} /></label>
      </div>
      <label className="field"><span>Description</span><textarea rows={3} value={v.description} onChange={set('description')} maxLength={2000} /></label>
      <label className="field"><span>File (PDF, Word, PowerPoint, JPG or PNG, max 10 MB)</span><input type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files[0] || null)} /></label>
      <label className="field"><span>Or a link (recorded lecture, website)</span><input type="url" value={v.link} onChange={set('link')} maxLength={500} placeholder="https://" /></label>
      {err ? <p role="alert" style={{ color: 'var(--bad)' }}>{err}</p> : null}
      <button className="btn btn-primary btn-block" disabled={busy}><Icon name="upload" size={16} /> {busy ? 'Uploading…' : 'Upload resource'}</button>
    </form>
  );
}

function ResourceCard({ r, onDelete }) {
  const href = `/api/resource-file?id=${encodeURIComponent(r.id)}`;
  return (
    <article className="card lr-item">
      <span className="badge badge-info">{r.category}</span>
      <h3>{r.title}</h3>
      <p><b>{r.subject_name}</b>{r.unit ? ` · ${r.unit}` : ''}</p>
      {r.description ? <p className="muted">{r.description}</p> : null}
      <p className="muted small">{[r.faculty, ERP.fmt.dateTime(r.at), r.class, r.file && `${r.file.name.split('.').pop().toUpperCase()} ${fileSize(r.file.size)}`].filter(Boolean).join(' · ')}</p>
      <div className="lr-actions">
        {r.file ? <a className="btn btn-primary btn-sm" href={href} target="_blank" rel="noreferrer"><Icon name="eye" size={15} /> Open</a> : null}
        {r.file ? <a className="btn btn-ghost btn-sm" href={href} download={r.file.name}><Icon name="download" size={15} /> Save</a> : null}
        {r.link ? <a className={`btn btn-sm ${r.file ? 'btn-ghost' : 'btn-primary'}`} href={r.link} target="_blank" rel="noopener noreferrer"><Icon name="right" size={15} /> Open link</a> : null}
        {onDelete ? <button className="icon-btn" aria-label={`Delete ${r.title}`} title="Delete" onClick={onDelete}><Icon name="trash" size={16} /></button> : null}
      </div>
    </article>
  );
}

export function Resources({ canUpload = false }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [cat, setCat] = useState('All');
  const [subject, setSubject] = useState('');
  const [faculty, setFaculty] = useState('');
  const [q, setQ] = useState('');
  const load = () => api('/api/resources').then((j) => { setData(j); setErr(''); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  if (!data) return <div className="card"><p className="muted" style={{ margin: 0 }}>{err || 'Loading resources…'}</p></div>;
  if (!data.ready) return <div className="card"><Empty msg="Learning resources are not set up yet." iconName="folder" /></div>;

  const { items } = data;
  const uniq = (k) => [...new Set(items.map((r) => r[k]))].sort();
  const found = items.filter((r) => (!subject || r.subject_name === subject) && (!faculty || r.faculty === faculty)
    && `${r.title} ${r.subject_name} ${r.unit || ''} ${r.description || ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const shown = found.filter((r) => cat === 'All' || r.category === cat);

  const upload = () => openModal({
    title: 'Upload learning resource', wide: true, actions: [{ label: 'Cancel', tone: 'ghost' }],
    body: (close) => <UploadForm batches={data.batches} subjects={data.subjects} onDone={() => { close(); load(); }} />,
  });
  const remove = async (r) => {
    if (!(await confirmBox('Delete resource', `Delete "${r.title}"? Students will no longer see it.`, { okLabel: 'Delete', tone: 'danger' }))) return;
    try { await api(`/api/resources?id=${encodeURIComponent(r.id)}`, { method: 'DELETE' }); load(); } catch (e) { toast(e.message, 'bad'); }
  };

  return (
    <div className="section" style={{ gap: 14 }}>
      <div className="lr-bar">
        <div className="tabs">
          {['All', ...CATEGORIES].map((c) => <button key={c} className={cat === c ? 'active' : ''} onClick={() => setCat(c)}>{c}<em>{c === 'All' ? found.length : found.filter((r) => r.category === c).length}</em></button>)}
        </div>
        {canUpload ? <button className="btn btn-primary btn-sm" onClick={upload}><Icon name="upload" size={16} /> Upload resource</button> : null}
      </div>
      <div className="filters">
        <label className="field grow"><span>Search</span><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title, topic…" /></label>
        <label className="field"><span>Subject</span><select value={subject} onChange={(e) => setSubject(e.target.value)}><option value="">All subjects</option>{uniq('subject_name').map((s) => <option key={s}>{s}</option>)}</select></label>
        {canUpload ? null : <label className="field"><span>Faculty</span><select value={faculty} onChange={(e) => setFaculty(e.target.value)}><option value="">All faculty</option>{uniq('faculty').map((s) => <option key={s}>{s}</option>)}</select></label>}
      </div>
      {shown.length
        ? <div className="lr-grid">{shown.map((r) => <ResourceCard key={r.id} r={r} onDelete={canUpload ? () => remove(r) : null} />)}</div>
        : <div className="card"><Empty msg={items.length ? 'Nothing matches these filters' : canUpload ? 'You have not uploaded any resources yet' : 'Your faculty have not uploaded any resources yet'} iconName="folder" /></div>}
    </div>
  );
}
