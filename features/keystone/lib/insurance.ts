import { createHash } from 'node:crypto';
import { localDay } from './venue-time';

/**
 * D13: a certificate of insurance verifies coverage; additional-insured status needs the endorsement. A rental cannot
 * open doors without a certificate valid on the show's day, at the required per-occurrence limit, with the
 * endorsement on file, unless a manager approves with a reason. §4.17: no status field; validity is computed.
 */
export const DEFAULT_REQUIRED_LIMIT_CENTS = 100_000_000; // $1,000,000

export type Certificate = {
  id: string; insurer?: string | null; policyNumber?: string | null; perOccurrenceCents: number;
  validFrom: string; validTo: string; additionalInsured: boolean; endorsementId?: string | null; certificateId?: string | null;
};
export type Requirement = { limitCents: number; endorsementRequired: boolean };

/** Prisma returns a DATE column as midnight UTC; keep it a plain day. */
export const dayOf = (v: Date | string | null | undefined) => (v ? (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10)) : '');

/** Why a certificate does not cover the day; an empty list means it does. */
export function certificateGaps(c: Certificate, day: string, need: Requirement) {
  const gaps: string[] = [];
  if (!(c.validFrom <= day && day <= c.validTo)) gaps.push(`not valid on ${day} (valid ${c.validFrom} to ${c.validTo})`);
  if (c.perOccurrenceCents < need.limitCents) gaps.push(`limit $${(c.perOccurrenceCents / 100).toLocaleString('en-US')} is below the required $${(need.limitCents / 100).toLocaleString('en-US')}`);
  if (need.endorsementRequired && !c.additionalInsured) gaps.push('the venue is not named additional insured');
  if (need.endorsementRequired && !c.endorsementId) gaps.push('no additional-insured endorsement on file');
  return gaps;
}
export const validOn = (c: Certificate, day: string, need: Requirement) => certificateGaps(c, day, need).length === 0;

/** The best certificate for the day: a valid one if any, else the closest miss, with its gaps. */
export function insuranceVerdict(input: { required: boolean; rental: boolean; day: string | null; need: Requirement; certificates: Certificate[]; holder: string | null }) {
  if (!input.required) return { required: false, rental: input.rental, ok: true, day: input.day, need: input.need, certificate: null, gaps: [] as string[], holder: input.holder };
  if (!input.day) return { required: true, rental: input.rental, ok: false, day: null, need: input.need, certificate: null, gaps: ['the show has no date'], holder: input.holder };
  if (!input.holder) return { required: true, rental: input.rental, ok: false, day: input.day, need: input.need, certificate: null, gaps: ['no promoter or renter is on this night'], holder: null };
  const scored = input.certificates.map(c => ({ c, gaps: certificateGaps(c, input.day!, input.need) })).sort((a, b) => a.gaps.length - b.gaps.length || (b.c.validTo > a.c.validTo ? 1 : -1));
  const best = scored[0];
  if (!best) return { required: true, rental: input.rental, ok: false, day: input.day, need: input.need, certificate: null, gaps: [`no certificate on file for ${input.holder}`], holder: input.holder };
  return { required: true, rental: input.rental, ok: best.gaps.length === 0, day: input.day, need: input.need, certificate: best.c, gaps: best.gaps, holder: input.holder };
}

/** An insurance override approval is bound to one event, its show day and the reason. */
export function insuranceOverridePayload(eventId: string, day: string, reason: string) {
  if (!eventId) throw new Error('Event required');
  const r = String(reason || '').trim();
  if (r.length < 3) throw new Error('Give the reason for opening doors without a valid certificate');
  return { actionType: 'insurance_override' as const, targetId: eventId, amount: null, reason: r.slice(0, 500), day };
}
export const insuranceOverrideFingerprint = (p: ReturnType<typeof insuranceOverridePayload>) =>
  createHash('sha256').update(JSON.stringify([p.actionType, p.targetId, p.day, p.reason])).digest('hex');

/** What the night needs and has, read from the deal (or the hold when no deal is drafted), the promoter's certificates and the settings. */
export async function readInsurance(prisma: any, eventId: string) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, showAt: true, promoterId: true, promoter: { select: { company: true } }, room: { select: { timezone: true } } } });
  if (!event) throw new Error('Event not found');
  const [deal, hold, settings] = await Promise.all([
    prisma.venueDeal.findFirst({ where: { eventId, status: { in: ['draft', 'sent', 'accepted', 'settled'] } }, orderBy: { version: 'desc' }, select: { dealType: true, insuranceRequired: true, requiredLimitCents: true } }),
    prisma.dateHold.findFirst({ where: { eventId }, orderBy: { createdAt: 'desc' }, select: { kind: true } }),
    prisma.storeSettings.findFirst({ orderBy: { createdAt: 'asc' }, select: { insuranceRequiredLimitCents: true, insuranceEndorsementRequired: true } }),
  ]);
  const rental = deal ? deal.dealType === 'rental' : hold?.kind === 'rental';
  const required = rental && (deal ? deal.insuranceRequired !== false : true);
  const need: Requirement = {
    limitCents: deal?.requiredLimitCents ?? settings?.insuranceRequiredLimitCents ?? DEFAULT_REQUIRED_LIMIT_CENTS,
    endorsementRequired: settings?.insuranceEndorsementRequired ?? true,
  };
  const day = event.showAt ? localDay(event.showAt, event.room?.timezone || 'UTC') : null;
  const rows = event.promoterId ? await prisma.insuranceCertificate.findMany({ where: { promoterId: event.promoterId, voidedAt: null }, orderBy: { validTo: 'desc' }, take: 50 }) : [];
  const certificates: Certificate[] = rows.map((c: any) => ({ id: c.id, insurer: c.insurer, policyNumber: c.policyNumber, perOccurrenceCents: c.perOccurrenceCents, validFrom: dayOf(c.validFrom), validTo: dayOf(c.validTo), additionalInsured: !!c.additionalInsured, endorsementId: c.endorsementId, certificateId: c.certificateId }));
  return insuranceVerdict({ required, rental, day, need, certificates, holder: event.promoter?.company || null });
}
