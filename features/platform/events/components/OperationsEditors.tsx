'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { runCommand } from '../../lib/commands';
import { uploadDocument } from '../../venue-deals/components/NightActuals';

const KINDS = ['access', 'load_in', 'soundcheck', 'doors', 'set', 'changeover', 'curfew', 'load_out', 'other'];
const ROLES = ['security', 'crowd_manager', 'bartender', 'barback', 'box_office', 'door', 'sound', 'lights', 'stagehand', 'manager', 'server', 'cleaner'];
const words = (v: string) => v.replace(/_/g, ' ');

/** datetime-local value in a zone ↔ ISO instant. The browser runs in the staff member's zone; the room may be elsewhere. */
function toLocalInput(iso: string | null | undefined, zone: string) {
  if (!iso) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
function fromLocalInput(v: string, zone: string) {
  if (!v) return null;
  const guess = new Date(`${v}:00Z`);
  const shown = new Date(toLocalInput(guess.toISOString(), zone) + ':00Z');
  return new Date(+guess - (+shown - +guess)).toISOString();
}

function Err({ text }: { text: string }) { return text ? <p role="alert" className="text-sm text-destructive">{text}</p> : null; }
const box = 'space-y-3 rounded-lg border p-4';
const lab = 'flex min-w-0 flex-col gap-1 text-sm';

type Line = { kind: string; label: string; startsAt: string; endsAt: string; artistId: string };
/** D9 day sheet editor: running order, house details. Saving content that changed after sending raises the revision. */
export function AdvanceEditor({ eventId, zone, advance, schedule, artists, disabled }: { eventId: string; zone: string; advance: any; schedule: any[]; artists: { value: string; label: string }[]; disabled?: boolean }) {
  const router = useRouter();
  const a = advance || {};
  const [f, setF] = useState({ securityCount: a.securityCount ?? '', guestListAllowance: a.guestListAllowance ?? '', credentials: a.credentials || '', merchLocation: a.merchLocation || '', merchSeller: a.merchSeller || '', merchCommission: a.merchCommissionBps != null ? String(a.merchCommissionBps / 100) : '', settlementContact: a.settlementContact || '', settlementMethod: a.settlementMethod || '', houseRules: a.houseRules || '', notes: a.notes || '' });
  const [lines, setLines] = useState<Line[]>(schedule.map(s => ({ kind: s.kind, label: s.label, startsAt: toLocalInput(s.startsAt, zone), endsAt: toLocalInput(s.endsAt, zone), artistId: s.artist?.id || '' })));
  const [error, setError] = useState(''); const [pending, setPending] = useState(false); const [saved, setSaved] = useState('');
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => { setSaved(''); setF({ ...f, [k]: e.target.value }); };
  const setLine = (i: number, k: keyof Line, v: string) => { setSaved(''); setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l))); };
  const save = async () => {
    setPending(true); setError('');
    try {
      const commission = f.merchCommission.trim() === '' ? null : Math.round(Number(f.merchCommission) * 100);
      const r = await runCommand('saveAdvance', { eventId, data: {
        securityCount: f.securityCount === '' ? null : Number(f.securityCount), guestListAllowance: f.guestListAllowance === '' ? null : Number(f.guestListAllowance),
        credentials: f.credentials, merchLocation: f.merchLocation, merchSeller: f.merchSeller || null, merchCommissionBps: commission,
        settlementContact: f.settlementContact, settlementMethod: f.settlementMethod, houseRules: f.houseRules, notes: f.notes,
        schedule: lines.filter(l => l.startsAt).map(l => ({ kind: l.kind, label: l.label, startsAt: fromLocalInput(l.startsAt, zone), endsAt: fromLocalInput(l.endsAt, zone), artistId: l.artistId || null })),
      } });
      setSaved(`Saved. Revision ${r.revision}, ${r.status}.`); router.refresh();
    } catch (e: any) { setError(e.message); } finally { setPending(false); }
  };
  const sel = 'h-9 rounded-md border bg-background px-2 text-sm';
  return (
    <div className="space-y-4">
      <section className={box}>
        <h2 className="text-sm font-medium">Running order <span className="font-normal text-muted-foreground">(times in {zone})</span></h2>
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            <select aria-label="Kind" className={sel} value={l.kind} disabled={disabled} onChange={e => setLine(i, 'kind', e.target.value)}>{KINDS.map(k => <option key={k} value={k}>{words(k)}</option>)}</select>
            <Input aria-label="Line" placeholder="Label" value={l.label} disabled={disabled} onChange={e => setLine(i, 'label', e.target.value)} className="h-9 sm:col-span-2" />
            <Input aria-label="Starts" type="datetime-local" value={l.startsAt} disabled={disabled} onChange={e => setLine(i, 'startsAt', e.target.value)} className="h-9" />
            <Input aria-label="Ends" type="datetime-local" value={l.endsAt} disabled={disabled} onChange={e => setLine(i, 'endsAt', e.target.value)} className="h-9" />
            <div className="flex gap-2">
              <select aria-label="Artist" className={`${sel} min-w-0 flex-1`} value={l.artistId} disabled={disabled} onChange={e => setLine(i, 'artistId', e.target.value)}><option value="">No artist</option>{artists.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
              <Button size="sm" variant="outline" disabled={disabled} onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</Button>
            </div>
          </div>
        ))}
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => setLines([...lines, { kind: 'set', label: '', startsAt: lines.at(-1)?.endsAt || lines.at(-1)?.startsAt || '', endsAt: '', artistId: '' }])}>Add a line</Button>
      </section>
      <section className={box}>
        <h2 className="text-sm font-medium">House details</h2>
        <div className="grid grid-cols-2 gap-3">
          <label className={lab}>Security count<Input inputMode="numeric" value={f.securityCount} onChange={set('securityCount')} disabled={disabled} className="h-9" /></label>
          <label className={lab}>Guest-list allowance<Input inputMode="numeric" value={f.guestListAllowance} onChange={set('guestListAllowance')} disabled={disabled} className="h-9" /></label>
          <label className={lab}>Merch sold by<select className={sel} value={f.merchSeller} onChange={set('merchSeller')} disabled={disabled}><option value="">Not set</option><option value="artist">Artist</option><option value="venue">Venue</option><option value="none">No merch</option></select></label>
          <label className={lab}>Venue merch commission (%)<Input inputMode="decimal" value={f.merchCommission} onChange={set('merchCommission')} disabled={disabled} className="h-9" /></label>
          <label className={`${lab} col-span-2`}>Merch location<Input value={f.merchLocation} onChange={set('merchLocation')} disabled={disabled} className="h-9" /></label>
          <label className={lab}>Settlement contact<Input value={f.settlementContact} onChange={set('settlementContact')} disabled={disabled} className="h-9" /></label>
          <label className={lab}>Settlement method<Input value={f.settlementMethod} onChange={set('settlementMethod')} disabled={disabled} placeholder="Check, wire, ACH" className="h-9" /></label>
          <label className={`${lab} col-span-2`}>Credentials<Textarea rows={2} value={f.credentials} onChange={set('credentials')} disabled={disabled} placeholder="Laminates, wristbands, who gets them" /></label>
          <label className={`${lab} col-span-2`}>House rules<Textarea rows={3} value={f.houseRules} onChange={set('houseRules')} disabled={disabled} placeholder="Parking, load-in door, curfew fines, smoking" /></label>
          <label className={`${lab} col-span-2`}>Notes<Textarea rows={2} value={f.notes} onChange={set('notes')} disabled={disabled} /></label>
        </div>
      </section>
      {disabled ? null : <div className="flex flex-wrap items-center gap-3"><Button size="sm" disabled={pending} onClick={save}>{pending ? 'Saving…' : 'Save day sheet'}</Button>{saved ? <span role="status" className="text-sm">{saved}</span> : null}</div>}
      <Err text={error} />
    </div>
  );
}

/** Send (or resend) the tour manager's link and show it to copy. The link is shown once; resending replaces it. */
export function SendAdvance({ eventId, sent }: { eventId: string; sent: boolean }) {
  const router = useRouter();
  const [link, setLink] = useState(''); const [error, setError] = useState(''); const [pending, setPending] = useState(false);
  const go = async () => {
    setPending(true); setError('');
    try { const r = await runCommand('sendAdvance', { eventId }); setLink(`${window.location.origin}${r.path}`); router.refresh(); }
    catch (e: any) { setError(e.message); } finally { setPending(false); }
  };
  return (
    <div className="space-y-2">
      <Button size="sm" disabled={pending} onClick={go}>{pending ? 'Working…' : sent ? 'Make a new link' : 'Send to the tour manager'}</Button>
      {link ? <div className="flex flex-wrap items-center gap-2"><Input readOnly value={link} className="h-9 max-w-xl" onFocus={e => e.currentTarget.select()} aria-label="Advance link" /><Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(link)}>Copy</Button><span className="text-sm text-muted-foreground">Copy it now; it is not stored. A new link replaces this one.</span></div> : null}
      <Err text={error} />
    </div>
  );
}

/** Attach a rider to the night; it becomes part of the day sheet (and raises the revision once sent). */
export function RiderUpload({ eventId }: { eventId: string }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null); const [title, setTitle] = useState(''); const [error, setError] = useState(''); const [pending, setPending] = useState(false);
  const go = async () => {
    if (!file) return; setPending(true); setError('');
    try { await uploadDocument(file, title.trim() || file.name, 'rider', eventId); setFile(null); setTitle(''); router.refresh(); }
    catch (e: any) { setError(e.message); } finally { setPending(false); }
  };
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className={lab}>Rider title<Input value={title} onChange={e => setTitle(e.target.value)} className="h-9 w-56" placeholder="Technical rider" /></label>
      <input type="file" aria-label="Rider file" onChange={e => setFile(e.target.files?.[0] || null)} className="text-sm" />
      <Button size="sm" variant="outline" disabled={!file || pending} onClick={go}>{pending ? 'Uploading…' : 'Attach rider'}</Button>
      <Err text={error} />
    </div>
  );
}

/** Schedule one person on this night. Times are in the room's zone. */
export function ShiftEditor({ eventId, zone, people, defaultStart, defaultEnd }: { eventId: string; zone: string; people: { id: string; name: string; roles: string[]; hourlyRateCents: number }[]; defaultStart: string; defaultEnd: string }) {
  const router = useRouter();
  const [f, setF] = useState({ staffMemberId: '', role: '', startsAt: toLocalInput(defaultStart, zone), endsAt: toLocalInput(defaultEnd, zone), rate: '' });
  const [error, setError] = useState(''); const [note, setNote] = useState(''); const [pending, setPending] = useState(false);
  const person = people.find(p => p.id === f.staffMemberId);
  const go = async () => {
    setPending(true); setError(''); setNote('');
    try {
      const r = await runCommand('saveShift', { eventId, data: { staffMemberId: f.staffMemberId, role: f.role, startsAt: fromLocalInput(f.startsAt, zone), endsAt: fromLocalInput(f.endsAt, zone), rateCents: f.rate.trim() === '' ? null : Math.round(Number(f.rate) * 100) } });
      setNote(r.warning || 'Scheduled.'); router.refresh();
    } catch (e: any) { setError(e.message); } finally { setPending(false); }
  };
  const sel = 'h-9 rounded-md border bg-background px-2 text-sm';
  return (
    <section className={box}>
      <h2 className="text-sm font-medium">Add a shift <span className="font-normal text-muted-foreground">(times in {zone})</span></h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <label className={lab}>Person<select className={sel} value={f.staffMemberId} onChange={e => { const p = people.find(x => x.id === e.target.value); setF({ ...f, staffMemberId: e.target.value, role: p?.roles.includes(f.role) ? f.role : p?.roles[0] || '' }); }}><option value="">Choose</option>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label className={lab}>Role<select className={sel} value={f.role} onChange={e => setF({ ...f, role: e.target.value })}>{(person?.roles || ROLES).map(r => <option key={r} value={r}>{words(r)}</option>)}</select></label>
        <label className={lab}>Starts<Input type="datetime-local" value={f.startsAt} onChange={e => setF({ ...f, startsAt: e.target.value })} className="h-9" /></label>
        <label className={lab}>Ends<Input type="datetime-local" value={f.endsAt} onChange={e => setF({ ...f, endsAt: e.target.value })} className="h-9" /></label>
        <label className={lab}>Rate ($/h)<Input inputMode="decimal" value={f.rate} placeholder={person ? (person.hourlyRateCents / 100).toFixed(2) : ''} onChange={e => setF({ ...f, rate: e.target.value })} className="h-9" /></label>
      </div>
      <Button size="sm" disabled={pending || !f.staffMemberId || !f.role} onClick={go}>{pending ? 'Working…' : 'Schedule'}</Button>
      {note ? <p role="status" className="text-sm">{note}</p> : null}
      <Err text={error} />
    </section>
  );
}

/** Expected attendance for the staffing check (empty = the configuration's capacity). */
export function ExpectedAttendance({ eventId, value }: { eventId: string; value: number | null }) {
  const router = useRouter();
  const [v, setV] = useState(value == null ? '' : String(value)); const [error, setError] = useState('');
  const go = async () => { setError(''); try { await runCommand('setExpectedAttendance', { eventId, quantity: v.trim() === '' ? null : Number(v) }); router.refresh(); } catch (e: any) { setError(e.message); } };
  return <div className="flex flex-wrap items-end gap-2"><label className={lab}>Expected attendance<Input inputMode="numeric" value={v} onChange={e => setV(e.target.value)} placeholder="Capacity" className="h-9 w-32" /></label><Button size="sm" variant="outline" onClick={go}>Set</Button><Err text={error} /></div>;
}

/**
 * Open doors on a rental without a valid certificate: ask with a reason. A manager's own request is the approval;
 * otherwise another manager approves it, then this opens doors with it.
 */
export function InsuranceOverride({ eventId, approval }: { eventId: string; approval: { id: string; status: string; reason: string } | null }) {
  const router = useRouter();
  const [reason, setReason] = useState(''); const [error, setError] = useState(''); const [pending, setPending] = useState(false);
  const ask = async () => { setPending(true); setError(''); try { await runCommand('requestInsuranceOverride', { eventId, reason }); router.refresh(); } catch (e: any) { setError(e.message); } finally { setPending(false); } };
  const open = async () => { setPending(true); setError(''); try { await runCommand('advanceEvent', { eventId, status: 'doors', approvalId: approval!.id }); router.refresh(); } catch (e: any) { setError(e.message); } finally { setPending(false); } };
  if (approval?.status === 'approved') return <div className="space-y-2"><p className="text-sm">Approved: {approval.reason}</p><Button size="sm" disabled={pending} onClick={open}>Open doors with this approval</Button><Err text={error} /></div>;
  if (approval?.status === 'pending') return <p className="text-sm text-muted-foreground">Waiting for a manager to approve: {approval.reason}</p>;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className={lab}>Reason to open doors without a valid certificate<Input value={reason} onChange={e => setReason(e.target.value)} className="h-9 w-80" /></label>
      <Button size="sm" variant="outline" disabled={pending || reason.trim().length < 3} onClick={ask}>Ask a manager</Button>
      <Err text={error} />
    </div>
  );
}

/** Shift buttons: clock in, clock out, cancel, no-show, and a manager's time correction. */
export function ShiftActions({ shift, zone }: { shift: { id: string; status: string; startsAt: string; clockIn?: string | null; clockOut?: string | null }; zone: string }) {
  const router = useRouter();
  const [error, setError] = useState(''); const [pending, setPending] = useState(false); const [fix, setFix] = useState(false);
  const [times, setTimes] = useState({ clockIn: toLocalInput(shift.clockIn || shift.startsAt, zone), clockOut: toLocalInput(shift.clockOut, zone), reason: '' });
  const run = async (command: string, extra: any = {}) => { setPending(true); setError(''); try { await runCommand(command, { ...extra, data: { shiftId: shift.id, ...(extra.data || {}) } }); setFix(false); router.refresh(); } catch (e: any) { setError(e.message); } finally { setPending(false); } };
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <span className="inline-flex flex-wrap justify-end gap-1">
        {shift.status === 'scheduled' ? <Button size="sm" disabled={pending} onClick={() => run('clockIn')}>Clock in</Button> : null}
        {shift.status === 'clocked_in' ? <Button size="sm" disabled={pending} onClick={() => run('clockOut')}>Clock out</Button> : null}
        {shift.status === 'scheduled' ? <Button size="sm" variant="outline" disabled={pending} onClick={() => run('markShiftNoShow', { reason: 'No show' })}>No-show</Button> : null}
        {shift.status === 'scheduled' ? <Button size="sm" variant="outline" disabled={pending} onClick={() => { if (window.confirm('Cancel this shift?')) run('cancelShift', { reason: 'Cancelled by manager' }); }}>Cancel</Button> : null}
        {shift.status !== 'cancelled' ? <Button size="sm" variant="outline" disabled={pending} onClick={() => setFix(!fix)}>Correct times</Button> : null}
      </span>
      {fix ? <span className="flex flex-wrap items-end justify-end gap-2">
        <Input aria-label="Clock in" type="datetime-local" value={times.clockIn} onChange={e => setTimes({ ...times, clockIn: e.target.value })} className="h-9 w-48" />
        <Input aria-label="Clock out" type="datetime-local" value={times.clockOut} onChange={e => setTimes({ ...times, clockOut: e.target.value })} className="h-9 w-48" />
        <Input aria-label="Reason" placeholder="Reason" value={times.reason} onChange={e => setTimes({ ...times, reason: e.target.value })} className="h-9 w-48" />
        <Button size="sm" disabled={pending || times.reason.trim().length < 3} onClick={() => run('correctShiftTimes', { reason: times.reason, data: { clockIn: fromLocalInput(times.clockIn, zone), clockOut: fromLocalInput(times.clockOut, zone) } })}>Save</Button>
      </span> : null}
      <Err text={error} />
    </span>
  );
}
