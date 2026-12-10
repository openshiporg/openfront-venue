'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { runCommand } from '../../lib/commands';

const ROLES = ['security', 'crowd_manager', 'bartender', 'barback', 'box_office', 'door', 'sound', 'lights', 'stagehand', 'manager', 'server', 'cleaner'];
const lab = 'flex min-w-0 flex-col gap-1 text-sm';

/** Add or edit a person who works shifts: roles, rate, crowd-manager certificate expiry and an optional login for clocking in. */
export function StaffEditor({ person, logins }: { person?: any; logins: { id: string; name: string; email: string }[] }) {
  const router = useRouter();
  const p = person || {};
  const [f, setF] = useState({ name: p.name || '', email: p.email || '', phone: p.phone || '', rate: p.hourlyRateCents != null ? (p.hourlyRateCents / 100).toFixed(2) : '', cert: p.crowdManagerCertifiedUntil || '', userId: p.user?.id || '', active: p.active !== false });
  const [roles, setRoles] = useState<string[]>(p.roles || []);
  const [error, setError] = useState(''); const [pending, setPending] = useState(false); const [open, setOpen] = useState(!person);
  const save = async () => {
    setPending(true); setError('');
    try {
      await runCommand('saveStaffMember', { data: { id: p.id, name: f.name, email: f.email, phone: f.phone, roles, hourlyRateCents: f.rate.trim() === '' ? 0 : Math.round(Number(f.rate) * 100), crowdManagerCertifiedUntil: f.cert || null, userId: f.userId || null, active: f.active } });
      if (!person) { setF({ name: '', email: '', phone: '', rate: '', cert: '', userId: '', active: true }); setRoles([]); }
      else setOpen(false);
      router.refresh();
    } catch (e: any) { setError(e.message); } finally { setPending(false); }
  };
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Edit</Button>;
  return (
    <section className="w-full space-y-3 rounded-lg border p-4 text-left">
      {person ? null : <h2 className="text-sm font-medium">Add a person</h2>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <label className={lab}>Name<Input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} className="h-9" /></label>
        <label className={lab}>Email<Input type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} className="h-9" /></label>
        <label className={lab}>Phone<Input value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} className="h-9" /></label>
        <label className={lab}>Hourly rate ($)<Input inputMode="decimal" value={f.rate} onChange={e => setF({ ...f, rate: e.target.value })} className="h-9" /></label>
        <label className={lab}>Crowd manager certificate valid until<Input type="date" value={f.cert} onChange={e => setF({ ...f, cert: e.target.value })} className="h-9" /></label>
        <label className={lab}>Login (to clock their own shifts)<select className="h-9 rounded-md border bg-background px-2 text-sm" value={f.userId} onChange={e => setF({ ...f, userId: e.target.value })}><option value="">None</option>{logins.map(u => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}</select></label>
      </div>
      <fieldset className="flex flex-wrap gap-3 text-sm"><legend className="mb-1 text-sm">Roles</legend>
        {ROLES.map(r => <label key={r} className="inline-flex items-center gap-1.5"><input type="checkbox" checked={roles.includes(r)} onChange={e => setRoles(e.target.checked ? [...roles, r] : roles.filter(x => x !== r))} />{r.replace(/_/g, ' ')}</label>)}
      </fieldset>
      {person ? <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={f.active} onChange={e => setF({ ...f, active: e.target.checked })} />Active</label> : null}
      <div className="flex gap-2"><Button size="sm" disabled={pending} onClick={save}>{pending ? 'Saving…' : person ? 'Save' : 'Add person'}</Button>{person ? <Button size="sm" variant="outline" onClick={() => setOpen(false)}>Close</Button> : null}</div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </section>
  );
}
