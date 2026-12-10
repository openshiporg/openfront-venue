'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { runCommand } from '../../lib/commands';

const lab = 'flex min-w-0 flex-col gap-1 text-sm';

async function upload(file: File, title: string, promoterId: string): Promise<string> {
  const body = new FormData();
  body.append('file', file); body.append('title', title); body.append('kind', 'insurance');
  if (promoterId) body.append('promoterId', promoterId);
  const res = await fetch('/api/documents', { method: 'POST', body, credentials: 'include' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'The file could not be uploaded');
  return json.id;
}

/** File a certificate of insurance (COI) with its additional-insured endorsement, for a promoter or a vendor. */
export function CertificateEditor({ promoters, defaultLimitCents }: { promoters: { id: string; name: string }[]; defaultLimitCents: number }) {
  const router = useRouter();
  const [f, setF] = useState({ promoterId: '', vendorName: '', insurer: '', policyNumber: '', perOccurrence: String(defaultLimitCents / 100), aggregate: '', validFrom: '', validTo: '', additionalInsured: true });
  const [coi, setCoi] = useState<File | null>(null); const [endorsement, setEndorsement] = useState<File | null>(null);
  const [error, setError] = useState(''); const [pending, setPending] = useState(false); const [done, setDone] = useState('');
  const save = async () => {
    setPending(true); setError(''); setDone('');
    try {
      const who = promoters.find(p => p.id === f.promoterId)?.name || f.vendorName;
      const certificateId = coi ? await upload(coi, `Certificate of insurance, ${who}`, f.promoterId) : null;
      const endorsementId = endorsement ? await upload(endorsement, `Additional-insured endorsement, ${who}`, f.promoterId) : null;
      await runCommand('recordInsuranceCertificate', { promoterId: f.promoterId || null, data: {
        vendorName: f.promoterId ? '' : f.vendorName, insurer: f.insurer, policyNumber: f.policyNumber,
        perOccurrenceCents: Math.round(Number(f.perOccurrence || 0) * 100), aggregateCents: f.aggregate.trim() === '' ? null : Math.round(Number(f.aggregate) * 100),
        validFrom: f.validFrom, validTo: f.validTo, additionalInsured: f.additionalInsured, certificateId, endorsementId,
      } });
      setDone('Certificate filed.'); setCoi(null); setEndorsement(null); router.refresh();
    } catch (e: any) { setError(e.message); } finally { setPending(false); }
  };
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="text-sm font-medium">File a certificate</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <label className={lab}>Promoter<select className="h-9 rounded-md border bg-background px-2 text-sm" value={f.promoterId} onChange={set('promoterId')}><option value="">A vendor (name it)</option>{promoters.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        {f.promoterId ? null : <label className={lab}>Vendor name<Input value={f.vendorName} onChange={set('vendorName')} className="h-9" /></label>}
        <label className={lab}>Insurer<Input value={f.insurer} onChange={set('insurer')} className="h-9" /></label>
        <label className={lab}>Policy number<Input value={f.policyNumber} onChange={set('policyNumber')} className="h-9" /></label>
        <label className={lab}>Per-occurrence limit ($)<Input inputMode="decimal" value={f.perOccurrence} onChange={set('perOccurrence')} className="h-9" /></label>
        <label className={lab}>Aggregate limit ($)<Input inputMode="decimal" value={f.aggregate} onChange={set('aggregate')} className="h-9" /></label>
        <label className={lab}>Valid from<Input type="date" value={f.validFrom} onChange={set('validFrom')} className="h-9" /></label>
        <label className={lab}>Valid to<Input type="date" value={f.validTo} onChange={set('validTo')} className="h-9" /></label>
        <label className={lab}>Certificate (PDF)<input type="file" onChange={e => setCoi(e.target.files?.[0] || null)} className="text-sm" /></label>
        <label className={lab}>Additional-insured endorsement<input type="file" onChange={e => setEndorsement(e.target.files?.[0] || null)} className="text-sm" /></label>
      </div>
      <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={f.additionalInsured} onChange={e => setF({ ...f, additionalInsured: e.target.checked })} />The venue is named additional insured</label>
      <div className="flex items-center gap-3"><Button size="sm" disabled={pending} onClick={save}>{pending ? 'Filing…' : 'File certificate'}</Button>{done ? <span role="status" className="text-sm">{done}</span> : null}</div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </section>
  );
}

/** Withdraw a certificate (cancelled by the insurer, filed in error). It stays on record and stops counting. */
export function VoidCertificate({ certificateId }: { certificateId: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  const go = async () => {
    const reason = window.prompt('Why is this certificate withdrawn?');
    if (!reason) return;
    try { await runCommand('voidInsuranceCertificate', { certificateId, reason }); router.refresh(); } catch (e: any) { setError(e.message); }
  };
  return <span className="inline-flex flex-col items-end"><Button size="sm" variant="outline" onClick={go}>Withdraw</Button>{error ? <span role="alert" className="text-sm text-destructive">{error}</span> : null}</span>;
}
