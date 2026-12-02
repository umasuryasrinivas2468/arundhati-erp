'use client';
/* HR pieces shared across portals: file attachments and the staff-side regularization request screen. */
import { useRef, useState } from 'react';
import ERP from '@/lib/erp';
import { useErp } from '@/lib/ErpProvider';
import { Icon } from './Icon';
import { DataTable } from './DataTable';
import { toast } from './Toast';

export const FILE_ACCEPT = 'application/pdf,image/jpeg,image/png';

// Browser File -> { name, size, type, dataUrl } (what ERP.documents / ERP.regularizations expect).
export function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ name: file.name, size: file.size, type: file.type, dataUrl: r.result });
    r.onerror = () => reject(new Error('Could not read the file'));
    r.readAsDataURL(file);
  });
}

// Link to a stored attachment (server: /api/file?..., offline: the data URL).
export function FileLink({ file, label = 'View' }) {
  if (!file) return <span className="muted">—</span>;
  const href = file.url || file.dataUrl;
  if (!href) return <span className="muted small">Uploading…</span>;
  return <a className="link" href={href} target="_blank" rel="noreferrer" download={file.url ? undefined : file.name}><Icon name="file" size={13} /> {label}{label === 'View' ? '' : ` — ${file.name}`}</a>;
}

// File picker with size/type checks; calls onPick(fileObject | null).
export function FilePick({ onPick, label = 'Attach file (PDF, JPG or PNG, max 5 MB)' }) {
  const ref = useRef(null);
  const [name, setName] = useState('');
  const pick = async (e) => {
    const f = e.target.files?.[0];
    if (!f) { setName(''); onPick(null); return; }
    if (!FILE_ACCEPT.split(',').includes(f.type)) { toast('Choose a PDF, JPG or PNG file', 'bad'); e.target.value = ''; return; }
    if (f.size > 5e6) { toast('The file must be under 5 MB', 'bad'); e.target.value = ''; return; }
    try { onPick(await readFile(f)); setName(f.name); } catch (ex) { toast(ex.message, 'bad'); }
  };
  return (
    <label className="field">
      <span>{label}</span>
      <input ref={ref} type="file" accept={FILE_ACCEPT} onChange={pick} />
      {name ? <small className="muted">{name}</small> : null}
    </label>
  );
}

const REG_TONE = { Pending: 'info', Approved: 'ok', Rejected: 'bad' };
export const RegBadge = ({ status }) => <span className={`badge badge-${REG_TONE[status] || 'muted'}`}>{status}</span>;

// Staff side: request a regularization for a day the biometric missed, and track requests.
export function MyRegularizations({ me }) {
  useErp();
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [proof, setProof] = useState(null);
  const [formKey, setFormKey] = useState(0);
  const [err, setErr] = useState('');
  const mine = ERP.regularizations.forEmp(me.empId);
  const rec = date ? ERP.attendance.forEmp(me.empId, date, date)[0] : null;

  const submit = (e) => {
    e.preventDefault();
    try {
      ERP.regularizations.request({ empId: me.empId, date, reason, proof });
      toast('Request sent to HR');
      setDate(''); setReason(''); setProof(null); setFormKey((k) => k + 1); setErr('');
    } catch (ex) { setErr(ex.message); }
  };

  return (
    <div className="cols">
      <div className="card">
        <div className="card-head"><div><h3>My requests</h3><p>HR approves or rejects each request; an approved day is marked present.</p></div></div>
        <DataTable
          rows={mine.map((r) => ({ ...r, __key: r.id }))}
          pageSize={10}
          emptyText="You have not requested any regularization"
          columns={[
            { key: 'date', label: 'Date', render: (r) => ERP.fmt.date(r.date) },
            { key: 'reason', label: 'Reason', render: (r) => <span className="clamp-2">{r.reason}</span> },
            { key: 'proof', label: 'Proof', noSort: true, render: (r) => <FileLink file={r.proof} /> },
            { key: 'status', label: 'Status', render: (r) => <><RegBadge status={r.status} />{r.remark ? <small className="muted" style={{ display: 'block' }}>{r.remark}</small> : null}</> },
          ]}
        />
      </div>
      <form className="card" onSubmit={submit} noValidate key={formKey}>
        <div className="card-head"><div><h3>Request regularization</h3><p>For a day you were on campus but the biometric missed your punch.</p></div></div>
        <label className="field"><span>Date *</span><input type="date" max={ERP.util.today()} value={date} onChange={(e) => { setDate(e.target.value); setErr(''); }} /></label>
        {date ? <p className="muted small" style={{ marginTop: -8 }}>Biometric record: {rec ? `${ERP.STATUS[rec.status]?.label || rec.status}${rec.inTime ? ` · in ${rec.inTime}` : ''}${rec.outTime ? ` · out ${rec.outTime}` : ''}` : 'none uploaded for this day'}</p> : null}
        <label className="field"><span>Reason *</span><textarea rows={3} maxLength={500} value={reason} placeholder="e.g. Face punch was not recorded due to a technical issue" onChange={(e) => { setReason(e.target.value); setErr(''); }} /></label>
        <FilePick label="Signed proof * (PDF, JPG or PNG, max 5 MB)" onPick={(f) => { setProof(f); setErr(''); }} />
        {err ? <p className="form-error">{err}</p> : null}
        <button className="btn btn-primary" type="submit"><Icon name="check" size={16} /> Submit request</button>
      </form>
    </div>
  );
}
