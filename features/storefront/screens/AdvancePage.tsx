import { keystoneContext } from '@/features/keystone/context';
import { viewAdvance } from '@/features/keystone/mutations/operations';
import { AdvanceConfirm } from './AdvanceConfirm';

const words = (v: string) => v.replace(/_/g, ' ');
const FIELD_LABELS: Record<string, string> = {
  securityCount: 'Security', credentials: 'Credentials', guestListAllowance: 'Guest-list allowance', merchLocation: 'Merch location',
  merchSeller: 'Merch sold by', merchCommissionBps: 'Venue merch commission', settlementContact: 'Settlement contact', settlementMethod: 'Settlement method',
  houseRules: 'House rules', notes: 'Notes',
};
const fieldText = (k: string, v: any) => (k === 'merchCommissionBps' ? `${(Number(v) / 100).toFixed(2).replace(/\.00$/, '')}%` : k === 'merchSeller' ? words(String(v)) : String(v));

/** W5: the tour manager reads the day sheet the venue sent and confirms it by typing their name. Any later change asks again. */
export async function AdvancePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let adv: any = null;
  try { adv = await viewAdvance(null, { token }, keystoneContext.sudo()); } catch { adv = null; }
  if (!adv) return (
    <main className="mx-auto w-full max-w-2xl space-y-3 px-4 py-10">
      <h1 className="text-2xl font-semibold">This link is no longer valid</h1>
      <p className="text-sm text-muted-foreground">The venue may have sent a newer link. Ask them for the latest one.</p>
    </main>
  );
  const zone = adv.event.timezone || 'UTC';
  const fmt = (v: string | null | undefined, opts: Intl.DateTimeFormatOptions = { timeStyle: 'short' }) => (v ? new Intl.DateTimeFormat('en-US', { ...opts, timeZone: zone }).format(new Date(v)) : '');
  const fields = Object.entries(adv.fields || {}).filter(([, v]) => v !== null && v !== undefined && v !== '');
  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 px-4 py-10">
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">{adv.venue} · day sheet revision {adv.revision}</p>
        <h1 className="text-2xl font-semibold">{adv.event.title}</h1>
        <p className="text-sm">{[fmt(adv.event.showAt, { dateStyle: 'full', timeStyle: 'short' }), adv.event.room].filter(Boolean).join(' · ')}</p>
        <p className="text-xs text-muted-foreground">Times are local to the venue ({zone}).</p>
      </div>
      <section className="space-y-2"><h2 className="font-medium">Running order</h2>
        <ol className="divide-y rounded-lg border border-black/15 bg-white">
          {adv.schedule.map((s: any, i: number) => <li key={i} className="grid grid-cols-3 gap-2 p-3 text-sm"><span className="font-medium tabular-nums">{fmt(s.startsAt)}{s.endsAt ? `–${fmt(s.endsAt)}` : ''}</span><span className="col-span-2">{s.label || words(s.kind)}{s.artist ? ` · ${s.artist}` : ''}</span></li>)}
        </ol>
      </section>
      {fields.length ? <dl className="divide-y rounded-lg border border-black/15 bg-white">
        {fields.map(([k, v]) => <div key={k} className="grid gap-1 p-3 sm:grid-cols-3"><dt className="text-sm font-medium">{FIELD_LABELS[k] || words(k)}</dt><dd className="whitespace-pre-line text-sm sm:col-span-2">{fieldText(k, v)}</dd></div>)}
      </dl> : null}
      {adv.riders.length ? <section className="space-y-1"><h2 className="font-medium">Riders on file</h2><ul className="list-disc pl-5 text-sm">{adv.riders.map((r: any, i: number) => <li key={i}>{r.title} ({r.filename})</li>)}</ul></section> : null}
      {adv.status === 'sent' ? <>
        {adv.confirmedRevision ? <p className="rounded-lg border border-amber-500/50 bg-amber-50 p-3 text-sm">The venue changed the day sheet since revision {adv.confirmedRevision} was confirmed. Read it again and confirm this revision.</p> : null}
        <AdvanceConfirm token={token} contentHash={adv.contentHash} />
      </> : <p className="rounded-lg border border-black/15 bg-white p-3 text-sm">{adv.status === 'confirmed' ? `Revision ${adv.revision} confirmed by ${adv.confirmedByName} on ${String(adv.confirmedAt).slice(0, 10)}.` : `This day sheet is ${words(adv.status)}.`}</p>}
    </main>
  );
}
