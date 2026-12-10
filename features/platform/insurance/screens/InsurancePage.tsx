import Link from 'next/link';
import { gql } from '../../lib/gql';
import { requireAnyPermission, roleFlags } from '../../lib/guard';
import { money } from '../../lib/format';
import { Page, Row, Rows } from '../../components/ui-bits';
import { CertificateEditor, VoidCertificate } from '../components/CertificateEditor';
import { DEFAULT_REQUIRED_LIMIT_CENTS } from '@/features/keystone/lib/insurance';

/** Certificates of insurance by promoter or vendor (D13), and upcoming rentals that cannot open doors yet. */
export async function InsurancePage() {
  await requireAnyPermission('canManageInsurance', 'canManageEvents');
  const can = await roleFlags('canManageInsurance');
  const today = new Date().toISOString().slice(0, 10);
  const until = new Date(Date.now() + 30 * 86400000).toISOString();
  const data = await gql(`query($now: DateTime!, $until: DateTime!) {
    insuranceCertificates(orderBy: [{ validTo: desc }], take: 300) { id vendorName insurer policyNumber perOccurrenceCents aggregateCents validFrom validTo additionalInsured voidedAt voidReason promoter { id company } endorsement { id } certificate { id } }
    promoters(orderBy: [{ company: asc }], take: 500) { id company }
    storeSettingsRecords(take: 1) { insuranceRequiredLimitCents insuranceEndorsementRequired }
    upcoming: events(where: { showAt: { gte: $now, lte: $until }, status: { notIn: ["cancelled", "completed", "settling", "settled"] }, OR: [{ dateHold_event: { some: { kind: { equals: "rental" } } } }, { venueDeal_event: { some: { dealType: { equals: "rental" } } } }] }, orderBy: [{ showAt: asc }], take: 40) { id title showAt }
  }`, { now: new Date().toISOString(), until });
  const settings = data.storeSettingsRecords[0];
  // The gate verdict per upcoming rental, one check each (at most 40, a 30-day window).
  const checks = await Promise.all((data.upcoming || []).map(async (e: any) => ({ e, v: (await gql(`query($id: ID!) { v: insuranceCheck(eventId: $id) }`, { id: e.id }).catch(() => ({ v: null }))).v })));
  const blocked = checks.filter(c => c.v?.required && !c.v.ok);
  const limit = settings?.insuranceRequiredLimitCents ?? DEFAULT_REQUIRED_LIMIT_CENTS;
  const promoters = data.promoters.map((p: any) => ({ id: p.id, name: p.company }));
  return (
    <Page title="Insurance">
      <p className="text-sm text-muted-foreground">Rentals need a certificate valid on the show date with at least {money(limit)} per occurrence{settings?.insuranceEndorsementRequired === false ? '' : ' and an additional-insured endorsement naming the venue'}. Doors will not open without one unless a manager approves.</p>
      <section className="space-y-2"><h2 className="font-medium">Rentals in the next 30 days without cover</h2>
        <Rows empty="Every rental in the next 30 days has a valid certificate.">{blocked.map(({ e, v }) => <Row key={e.id} href={`/dashboard/platform/events/${e.id}`} title={e.title} meta={`${v.day} · ${v.gaps.join('; ')}`} />)}</Rows>
      </section>
      <section className="space-y-2"><h2 className="font-medium">Certificates</h2>
        <Rows empty="No certificates on file.">{data.insuranceCertificates.map((c: any) => {
          const state = c.voidedAt ? 'withdrawn' : c.validTo < today ? 'expired' : c.validFrom > today ? 'future' : 'valid';
          return <Row key={c.id} title={`${c.promoter?.company || c.vendorName} · ${c.insurer}${c.policyNumber ? ` ${c.policyNumber}` : ''}`} status={state} meta={[`${c.validFrom} to ${c.validTo}`, `${money(c.perOccurrenceCents)} per occurrence`, c.aggregateCents ? `${money(c.aggregateCents)} aggregate` : '', c.additionalInsured ? 'venue additional insured' : 'venue not named', c.endorsement ? <Link key="e" className="underline" href={`/api/documents/${c.endorsement.id}`}>endorsement</Link> : 'no endorsement', c.certificate ? <Link key="c" className="underline" href={`/api/documents/${c.certificate.id}`}>certificate</Link> : '', c.voidReason || ''].filter(Boolean).map((x, i) => <span key={i}>{i ? ' · ' : ''}{x}</span>)} right={can.canManageInsurance && !c.voidedAt ? <VoidCertificate certificateId={c.id} /> : null} />;
        })}</Rows>
      </section>
      {can.canManageInsurance ? <CertificateEditor promoters={promoters} defaultLimitCents={limit} /> : null}
    </Page>
  );
}
