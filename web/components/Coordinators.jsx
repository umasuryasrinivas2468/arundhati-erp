'use client';
import { useCallback, useEffect, useState } from 'react';
import ERP from '@/lib/erp';
import { useErp } from '@/lib/ErpProvider';
import { Icon } from './Icon';
import { Empty } from './ui';
import { toast } from './Toast';

/* Class coordinators: the admin names one staff member per class and/or per section (GET/PUT /api/coordinators). */
async function api(init) {
  const res = await fetch('/api/coordinators', { cache: 'no-store', ...init });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok) throw new Error(j?.error || 'Could not reach the server.');
  return j;
}

// Faculty / HOD: the names of the classes they coordinate ([] while loading, and for everyone else).
export function useMyClasses() {
  const [mine, setMine] = useState([]);
  useEffect(() => { let on = true; api().then((j) => { if (on) setMine(j.mine || []); }, () => {}); return () => { on = false; }; }, []);
  return mine;
}

// Student: "your class coordinator (Dr. X)", or without the name when none is set.
export function useCoordinator() {
  const [name, setName] = useState('');
  useEffect(() => { let on = true; api().then((j) => { if (on) setName(j.coordinator || ''); }, () => {}); return () => { on = false; }; }, []);
  return name;
}
export function MyCoordinator() {
  const name = useCoordinator();
  return <>your class coordinator{name ? <> (<b>{name}</b>)</> : null}</>;
}

export function Coordinators() {
  useErp();
  const [data, setData] = useState(null), [error, setError] = useState(''), [saving, setSaving] = useState('');
  const load = useCallback(() => { setError(''); return api().then(setData, (e) => setError(e.message)); }, []);
  useEffect(() => { load(); }, [load]);

  const staff = ERP.users.staff().filter((u) => ['faculty', 'hod'].includes(u.role) && !['resigned', 'terminated'].includes(u.status));
  const groups = [...ERP.DEPARTMENTS.map((d) => [d.name, staff.filter((u) => u.dept === d.code)]), ['No department', staff.filter((u) => !ERP.DEPARTMENTS.some((d) => d.code === u.dept))]]
    .filter(([, list]) => list.length).map(([name, list]) => [name, list.sort((a, b) => a.name.localeCompare(b.name))]);

  const pick = async (cls, section, empId) => {
    const where = `${cls.name}${section ? `, section ${section}` : ''}`;
    setSaving(`${cls.batch}|${section}`);
    try {
      await api({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batch: cls.batch, section, empId: empId || null }) });
      if (empId) ERP.notifications.send(empId, `You are now the coordinator of ${where}`, { link: '#my-class' });
      toast(empId ? `${ERP.users.byEmp(empId)?.name || empId} now coordinates ${where}` : `Coordinator removed from ${where}`);
    } catch (e) { toast(e.message, 'bad'); }
    await load(); setSaving('');
  };

  if (error && !data) return <div className="notice notice-bad au-error" role="alert"><Icon name="alert" size={16} /><div>{error}</div><button className="btn btn-ghost btn-sm" onClick={load}>Try again</button></div>;
  if (!data) return <div className="card" role="status"><Empty iconName="clock" msg="Loading classes…" /></div>;
  return (
    <>
      <div className="notice notice-info"><Icon name="users" size={16} /><div>Pick one person for the whole class, one for each section, or both. They get a <b>My Class</b> page showing which of their students are active or inactive. A class coordinator sees the whole class; a section coordinator sees only that section. Students see the name of their section coordinator, or the class coordinator if the section has none.</div></div>
      {!data.classes.length ? <div className="card"><Empty iconName="cap" msg="No classes to show yet" /></div> : null}
      <div className="co-grid">
        {data.classes.map((cls) => (
          <div className="card" key={cls.batch}>
            <div className="card-head"><div><h3>{cls.name}</h3><p>{cls.label}</p></div></div>
            {['', ...cls.sections].map((section) => {
              const now = data.coordinators.find((c) => c.batch_id === cls.batch && c.section === section);
              return (
                <label className="co-row" key={section}><span>{section ? `Section ${section}` : 'Whole class'}</span>
                  <select value={now?.emp_id || ''} disabled={!!saving} onChange={(e) => pick(cls, section, e.target.value)}>
                    <option value="">Nobody</option>
                    {groups.map(([name, list]) => <optgroup key={name} label={name}>{list.map((u) => <option key={u.empId} value={u.empId}>{u.name} ({u.empId})</option>)}</optgroup>)}
                  </select>
                </label>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );
}
