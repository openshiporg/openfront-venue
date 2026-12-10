import { command, transition, checkedClient, lockTransactionKey } from '../lib/transaction';
import { appendAuditEvent } from '../lib/audit';
import { digest, opaqueToken, linkToken } from '../lib/guest-proof';
import { permissions, permissionRefusal, type Permission } from '../access';
import { validateAdvance, validateSchedule, advanceContentHash, afterEdit, ADVANCE_FIELDS, type AdvanceFields } from '../lib/advance';
import { readInsurance, insuranceOverridePayload, insuranceOverrideFingerprint, dayOf } from '../lib/insurance';
import { readStaffing, STAFF_ROLES } from '../lib/staffing';
import { FROZEN_SETTLEMENT } from '../lib/editors';

/**
 * Advancing (D9, §4.14, W5), insurance (D13, §4.17) and staffing (D14, §4.15, W9). Every write runs in `command`:
 * one advisory lock, an idempotency key, explicit state checks and an audit row. Checks are computed on read.
 */
function need(context: any, ...any: Permission[]) {
  if (!context.session?.itemId) throw new Error('Please sign in');
  if (!any.some(p => permissions[p]({ session: context.session }))) throw new Error(permissionRefusal(any[0]));
  return String(context.session.itemId);
}
const keyOf = (input: any) => { const k = String(input?.idempotencyKey || '').trim(); if (!k) throw new Error('Idempotency key required'); return k; };
const audit = (tx: any, actor: string | null, action: string, list: string, id: string, after: any, reason = '') => appendAuditEvent(tx, actor, { action, targetList: list, targetId: id, after, reason });
const OVER = ['completed', 'settling', 'settled', 'cancelled'];

/* ------------------------------------------------------------------------------------------------ advancing */

/** Recompute the stored content hash after a change (fields, schedule or a rider file); a sent or confirmed advance goes to a new revision. */
export async function restampAdvance(tx: any, eventId: string, actor: string | null, reason: string) {
  const adv = await tx.eventAdvance.findFirst({ where: { eventId } });
  if (!adv) return null;
  const [items, riders] = await Promise.all([
    tx.scheduleItem.findMany({ where: { eventId }, orderBy: { startsAt: 'asc' } }),
    tx.document.findMany({ where: { eventId, kind: 'rider' }, select: { sha256: true } }),
  ]);
  const fields = Object.fromEntries(ADVANCE_FIELDS.map(k => [k, adv[k] ?? null])) as AdvanceFields;
  const schedule = items.map((i: any) => ({ kind: i.kind, label: i.label, startsAt: new Date(i.startsAt).toISOString(), endsAt: i.endsAt ? new Date(i.endsAt).toISOString() : null, artistId: i.artistId || null }));
  const hash = advanceContentHash(fields, schedule, riders.map((r: any) => ({ sha256: r.sha256 || '' })));
  if (hash === adv.contentHash) return adv;
  const next = afterEdit(adv.status, true);
  const data: any = { contentHash: hash, status: next.status, ...(next.bumpRevision ? { revision: adv.revision + 1 } : {}) };
  await tx.eventAdvance.update({ where: { id: adv.id }, data });
  await audit(tx, actor, 'advance.changed', 'EventAdvance', adv.id, { status: next.status, revision: data.revision ?? adv.revision, from: adv.status }, reason);
  return { ...adv, ...data };
}

/** After a rider upload: one short transaction under the event lock. */
export async function refreshAdvanceAfterRider(prisma: any, eventId: string, actor: string) {
  await prisma.$transaction(async (raw: any) => { const tx = checkedClient(raw); await lockTransactionKey(tx, `event:${eventId}`); await restampAdvance(tx, eventId, actor, 'Rider added'); });
}

/** Save the day sheet: house details and the running order. Creates the advance on first save. */
export async function saveAdvance(_: any, { input }: any, context: any) {
  const actor = need(context, 'canManageAdvance');
  const idempotencyKey = keyOf(input);
  const d = input?.data || {};
  const fields = validateAdvance(d);
  const schedule = d.schedule === undefined ? undefined : validateSchedule(d.schedule);
  const params = { eventId: input.eventId, fields, schedule: schedule ?? null };
  return command(context, { operation: 'saveAdvance', idempotencyKey, lock: `event:${input.eventId}`, params }, async tx => {
    const event = await tx.event.findUnique({ where: { id: input.eventId }, select: { id: true, status: true } });
    if (!event) throw new Error('Event not found');
    if (OVER.includes(event.status)) throw new Error('This show is over; its day sheet is closed');
    if (schedule) for (const s of schedule) if (s.artistId && !(await tx.artist.findUnique({ where: { id: s.artistId }, select: { id: true } }))) throw new Error('Artist not found');
    let adv = await tx.eventAdvance.findFirst({ where: { eventId: event.id } });
    if (!adv) {
      adv = await tx.eventAdvance.create({ data: { eventId: event.id, status: 'draft', revision: 1, ...fields, contentHash: '' } });
      await audit(tx, actor, 'advance.created', 'EventAdvance', adv.id, { eventId: event.id });
    } else await tx.eventAdvance.update({ where: { id: adv.id }, data: fields });
    if (schedule) {
      await tx.scheduleItem.deleteMany({ where: { eventId: event.id } });
      if (schedule.length) await tx.scheduleItem.createMany({ data: schedule.map(s => ({ eventId: event.id, kind: s.kind, label: s.label, startsAt: new Date(s.startsAt), endsAt: s.endsAt ? new Date(s.endsAt) : null, artistId: s.artistId })) });
    }
    const after = await restampAdvance(tx, event.id, actor, 'Day sheet edited');
    return { id: adv.id, status: after.status, revision: after.revision };
  });
}

/** Make (or replace) the tour manager's link. Draft goes to sent; a resend keeps the revision and invalidates the old link. */
export async function sendAdvance(_: any, { input }: any, context: any) {
  const actor = need(context, 'canManageAdvance');
  const idempotencyKey = keyOf(input);
  const r = await command(context, { operation: 'sendAdvance', idempotencyKey, lock: `event:${input.eventId}`, params: { eventId: input.eventId } }, async tx => {
    const adv = await tx.eventAdvance.findFirst({ where: { eventId: input.eventId }, include: { event: { select: { status: true } } } });
    if (!adv) throw new Error('Fill in the day sheet before sending it');
    if (OVER.includes(adv.event?.status)) throw new Error('This show is over; its day sheet is closed');
    if (!(await tx.scheduleItem.count({ where: { eventId: input.eventId } }))) throw new Error('Add the running order (at least one time) before sending');
    const linkNonce = opaqueToken();
    const data = { publicTokenHash: digest(linkToken('advance', adv.id, linkNonce)), sentAt: new Date() };
    if (adv.status === 'draft') await transition(tx, 'eventAdvance', adv.id, 'draft', 'sent', actor, '', data);
    else { await tx.eventAdvance.update({ where: { id: adv.id }, data }); await audit(tx, actor, 'advance.resent', 'EventAdvance', adv.id, { revision: adv.revision }); }
    // Only the nonce is kept in the idempotency reply; the link is derived outside the transaction.
    return { id: adv.id, status: adv.status === 'draft' ? 'sent' : adv.status, revision: adv.revision, linkNonce };
  });
  const { linkNonce, ...rest } = r;
  return { ...rest, path: `/advance/${linkToken('advance', r.id, linkNonce)}` };
}

async function advanceByToken(prisma: any, token: string) {
  if (!token || typeof token !== 'string' || token.length < 20) return null;
  return prisma.eventAdvance.findUnique({ where: { publicTokenHash: digest(token) }, include: { event: { include: { room: true } } } });
}
const INVALID = 'This link is no longer valid. Ask the venue for the latest day sheet.';

/** What the tour manager's link shows: the night, the running order, house details and rider titles. */
export async function viewAdvance(_: any, { token }: any, context: any) {
  const adv = await advanceByToken(context.prisma, token);
  if (!adv) throw new Error(INVALID);
  const [items, riders, store] = await Promise.all([
    context.prisma.scheduleItem.findMany({ where: { eventId: adv.eventId }, orderBy: { startsAt: 'asc' }, include: { artist: { select: { name: true } } } }),
    context.prisma.document.findMany({ where: { eventId: adv.eventId, kind: 'rider' }, select: { title: true, filename: true }, orderBy: { createdAt: 'asc' } }),
    context.prisma.storeSettings.findFirst({ orderBy: { createdAt: 'asc' }, select: { name: true } }),
  ]);
  return {
    status: adv.status, revision: adv.revision, contentHash: adv.contentHash, confirmedByName: adv.confirmedByName, confirmedRevision: adv.confirmedRevision,
    confirmedAt: adv.confirmedAt ? new Date(adv.confirmedAt).toISOString() : null,
    venue: store?.name || 'Openfront Venue',
    event: { title: adv.event?.title || '', showAt: adv.event?.showAt, doorsAt: adv.event?.doorsAt, curfewAt: adv.event?.curfewAt, room: adv.event?.room?.name || '', timezone: adv.event?.room?.timezone || 'UTC' },
    fields: Object.fromEntries(ADVANCE_FIELDS.map(k => [k, adv[k]])),
    schedule: items.map((i: any) => ({ kind: i.kind, label: i.label, startsAt: i.startsAt, endsAt: i.endsAt, artist: i.artist?.name || null })),
    riders,
  };
}

/** The tour manager confirms by typed name. The revision on screen must still be the current one. */
export async function confirmAdvance(_: any, { token, name, contentHash, idempotencyKey }: any, context: any) {
  if (!idempotencyKey) throw new Error('Idempotency key required');
  const typed = String(name || '').trim().slice(0, 160);
  if (typed.length < 2) throw new Error('Type your full name to confirm');
  const adv = await advanceByToken(context.prisma, token);
  if (!adv) throw new Error(INVALID);
  return command(context, { operation: 'confirmAdvance', idempotencyKey, lock: `event:${adv.eventId}`, params: { advanceId: adv.id, name: typed, contentHash: contentHash || null } }, async tx => {
    const fresh = await tx.eventAdvance.findUnique({ where: { id: adv.id } });
    if (fresh.publicTokenHash !== digest(token)) throw new Error(INVALID);
    if (!contentHash || contentHash !== fresh.contentHash) throw new Error('The venue changed the day sheet after you opened it. Reload and read it again.');
    if (fresh.status === 'confirmed') throw new Error(`Revision ${fresh.revision} is already confirmed`);
    if (fresh.status !== 'sent') throw new Error('This day sheet is not open for confirmation');
    await transition(tx, 'eventAdvance', fresh.id, 'sent', 'confirmed', null, `Confirmed by ${typed}`, { confirmedByName: typed, confirmedAt: new Date(), confirmedRevision: fresh.revision });
    return { status: 'confirmed', revision: fresh.revision };
  });
}

/* ------------------------------------------------------------------------------------------------ insurance */

const dayText = (v: unknown, label: string) => {
  const s = String(v ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(+new Date(`${s}T00:00:00Z`))) throw new Error(`${label} must be a date (YYYY-MM-DD)`);
  return s;
};
const centsOf = (v: unknown, label: string, required = true) => {
  if ((v === null || v === undefined || v === '') && !required) return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${label} must be a whole number of cents`);
  return n;
};

/** File a certificate of insurance for a promoter (or a named vendor), with the certificate and endorsement files uploaded first. */
export async function recordInsuranceCertificate(_: any, { input }: any, context: any) {
  const actor = need(context, 'canManageInsurance');
  const idempotencyKey = keyOf(input);
  const d = input?.data || {};
  const promoterId = input?.promoterId ? String(input.promoterId) : null;
  const vendorName = String(d.vendorName || '').trim().slice(0, 200);
  if (!promoterId && !vendorName) throw new Error('Choose the promoter or name the vendor');
  const insurer = String(d.insurer || '').trim().slice(0, 200);
  if (!insurer) throw new Error('Insurer required');
  const validFrom = dayText(d.validFrom, 'Valid from');
  const validTo = dayText(d.validTo, 'Valid to');
  if (validTo < validFrom) throw new Error('The certificate ends before it starts');
  const params = {
    promoterId, vendorName, insurer, policyNumber: String(d.policyNumber || '').trim().slice(0, 100),
    perOccurrenceCents: centsOf(d.perOccurrenceCents, 'Per-occurrence limit')!, aggregateCents: centsOf(d.aggregateCents, 'Aggregate limit', false),
    validFrom, validTo, additionalInsured: Boolean(d.additionalInsured),
    endorsementId: d.endorsementId ? String(d.endorsementId) : null, certificateId: d.certificateId ? String(d.certificateId) : null,
  };
  if (params.perOccurrenceCents < 1) throw new Error('Per-occurrence limit required');
  return command(context, { operation: 'recordInsuranceCertificate', idempotencyKey, lock: `insurance:${promoterId || vendorName}`, params }, async tx => {
    if (promoterId && !(await tx.promoter.findUnique({ where: { id: promoterId }, select: { id: true } }))) throw new Error('Promoter not found');
    for (const [id, label] of [[params.endorsementId, 'endorsement'], [params.certificateId, 'certificate']] as const) {
      if (!id) continue;
      const doc = await tx.document.findUnique({ where: { id }, select: { id: true, promoterId: true } });
      if (!doc) throw new Error(`The ${label} file was not found`);
      if (promoterId && doc.promoterId && doc.promoterId !== promoterId) throw new Error(`The ${label} file belongs to another promoter`);
    }
    const row = await tx.insuranceCertificate.create({ data: { ...params, validFrom: new Date(`${validFrom}T00:00:00Z`), validTo: new Date(`${validTo}T00:00:00Z`), recordedById: actor } });
    await audit(tx, actor, 'insurance.recorded', 'InsuranceCertificate', row.id, { ...params });
    return { id: row.id };
  });
}

/** Withdraw a certificate filed in error or cancelled by the insurer. It stays on record and stops counting. */
export async function voidInsuranceCertificate(_: any, { input }: any, context: any) {
  const actor = need(context, 'canManageInsurance');
  const idempotencyKey = keyOf(input);
  const reason = String(input?.reason || '').trim().slice(0, 500);
  if (reason.length < 3) throw new Error('Give the reason');
  const id = String(input?.certificateId || input?.data?.certificateId || '');
  return command(context, { operation: 'voidInsuranceCertificate', idempotencyKey, lock: `certificate:${id}`, params: { id, reason } }, async tx => {
    const done = await tx.insuranceCertificate.updateMany({ where: { id, voidedAt: null }, data: { voidedAt: new Date(), voidReason: reason } });
    if (done.count !== 1) throw new Error('Certificate not found or already withdrawn');
    await audit(tx, actor, 'insurance.voided', 'InsuranceCertificate', id, { voided: true }, reason);
    return { id, voided: true };
  });
}

export async function insuranceCheck(_: any, { eventId }: any, context: any) {
  need(context, 'canManageInsurance', 'canManageEvents', 'canScanTickets', 'canManageVenueDeals', 'canApproveAdjustments');
  const id = String(eventId || '');
  const [v, open] = await Promise.all([
    readInsurance(context.prisma, id),
    // The night's open override request, so the event page shows "waiting" or "approved" to whoever asked.
    context.prisma.managerApproval.findFirst({ where: { actionType: 'insurance_override', targetId: id, status: { in: ['pending', 'approved'] }, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, reason: true, expiresAt: true } }),
  ]);
  return { ...v, override: open };
}

const OVERRIDE_TTL_MS = 12 * 60 * 60 * 1000;
/**
 * Ask to open doors on a rental without a valid certificate. A manager (canApproveAdjustments) asking is the approval:
 * it is recorded approved by them. Anyone else's request waits for a manager to approve it in the box office or on the event.
 */
export async function requestInsuranceOverride(_: any, { input }: any, context: any) {
  const actor = need(context, 'canManageEvents');
  const manager = permissions.canApproveAdjustments({ session: context.session });
  const eventId = String(input?.eventId || '');
  const v = await readInsurance(context.prisma, eventId);
  if (!v.required) throw new Error('This night does not need a certificate');
  if (v.ok) throw new Error('The certificate on file covers this night; no approval is needed');
  const payload = insuranceOverridePayload(eventId, v.day || '', input?.reason);
  const fingerprint = insuranceOverrideFingerprint(payload);
  return context.prisma.$transaction(async (tx: any) => {
    const existing = await tx.managerApproval.findFirst({ where: { requestFingerprint: fingerprint, requestedById: actor, status: { in: ['pending', 'approved'] }, expiresAt: { gt: new Date() } } });
    if (existing) return { id: existing.id, status: existing.status, expiresAt: existing.expiresAt };
    const row = await tx.managerApproval.create({ data: {
      actionType: payload.actionType, targetId: eventId, reason: payload.reason, requestFingerprint: fingerprint, requestPayload: { ...payload, gaps: v.gaps },
      status: manager ? 'approved' : 'pending', requestedById: actor, ...(manager ? { approvedById: actor, approvedAt: new Date() } : {}), expiresAt: new Date(Date.now() + OVERRIDE_TTL_MS),
    } });
    await appendAuditEvent(tx, actor, { action: manager ? 'approval.approved' : 'approval.requested', targetList: 'ManagerApproval', targetId: row.id, after: { ...payload, gaps: v.gaps, self: manager }, reason: payload.reason });
    return { id: row.id, status: row.status, expiresAt: row.expiresAt };
  });
}

/**
 * The doors gate (D13), run inside advanceEvent's transaction. A rental needs a certificate valid on the day; without one
 * an approved, unexpired insurance override for this event and day is consumed, once.
 */
export async function assertInsuranceForDoors(tx: any, eventId: string, actor: string, approvalId?: string | null) {
  const v = await readInsurance(tx, eventId);
  if (!v.required || v.ok) return { checked: v.required, override: null };
  const refusal = `This rental cannot open doors: ${v.gaps.join('; ')}. File a valid certificate, or a manager can approve opening without one.`;
  if (!approvalId) throw new Error(refusal);
  const a = await tx.managerApproval.findUnique({ where: { id: approvalId } });
  if (!a || a.actionType !== 'insurance_override' || a.targetId !== eventId) throw new Error('That approval is not for opening doors on this night');
  if ((a.requestPayload as any)?.day !== v.day) throw new Error('That approval was for another date');
  if (a.requestedById !== actor && a.approvedById !== actor) throw new Error('Approval was requested by someone else');
  if (a.status !== 'approved' || !a.approvedById) throw new Error(a.status === 'pending' ? 'A manager has not approved this yet' : `Approval is ${a.status}`);
  if (new Date(a.expiresAt) <= new Date()) throw new Error('Approval has expired');
  const used = await tx.managerApproval.updateMany({ where: { id: a.id, status: 'approved', expiresAt: { gt: new Date() } }, data: { status: 'consumed', consumedAt: new Date(), consumedEntityType: 'Event', consumedEntityId: eventId } });
  if (used.count !== 1) throw new Error('Approval was already used');
  await appendAuditEvent(tx, actor, { action: 'insurance.override', targetList: 'Event', targetId: eventId, after: { approvalId: a.id, approvedById: a.approvedById, gaps: v.gaps }, reason: a.reason });
  return { checked: true, override: { approvalId: a.id, reason: a.reason } };
}

/* ------------------------------------------------------------------------------------------------ staff */

const roleList = (v: unknown) => {
  const list = Array.isArray(v) ? v.map(String) : [];
  for (const r of list) if (!(STAFF_ROLES as readonly string[]).includes(r)) throw new Error(`Unknown role ${r}`);
  return [...new Set(list)];
};

/** Add or edit a person who works shifts. A crowd-manager certificate date is required for the crowd_manager role. */
export async function saveStaffMember(_: any, { input }: any, context: any) {
  const actor = need(context, 'canManageStaff');
  const idempotencyKey = keyOf(input);
  const d = input?.data || {};
  const name = String(d.name || '').trim().slice(0, 160);
  if (!name) throw new Error('Name required');
  const email = String(d.email || '').trim().slice(0, 200);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter an email address');
  const roles = roleList(d.roles);
  if (!roles.length) throw new Error('Choose at least one role this person works');
  const cert = d.crowdManagerCertifiedUntil ? dayText(d.crowdManagerCertifiedUntil, 'Crowd manager certificate') : null;
  const params = { id: input?.data?.id || null, name, email, phone: String(d.phone || '').trim().slice(0, 40), roles, hourlyRateCents: centsOf(d.hourlyRateCents ?? 0, 'Hourly rate')!, crowdManagerCertifiedUntil: cert, active: d.active !== false, userId: d.userId ? String(d.userId) : null };
  return command(context, { operation: 'saveStaffMember', idempotencyKey, lock: `staff:${params.id || name}`, params }, async tx => {
    if (params.userId && !(await tx.user.findUnique({ where: { id: params.userId }, select: { id: true } }))) throw new Error('Login not found');
    const data = { name, email, phone: params.phone, roles, hourlyRateCents: params.hourlyRateCents, crowdManagerCertifiedUntil: cert ? new Date(`${cert}T00:00:00Z`) : null, active: params.active, userId: params.userId };
    const row = params.id ? await tx.staffMember.update({ where: { id: params.id }, data }) : await tx.staffMember.create({ data });
    await audit(tx, actor, params.id ? 'staff.updated' : 'staff.created', 'StaffMember', row.id, params);
    return { id: row.id };
  });
}

async function settlementFrozen(tx: any, eventId: string | null) {
  return !!eventId && (await tx.settlement.count({ where: { eventId, party: 'promoter', status: { in: FROZEN_SETTLEMENT } } })) > 0;
}
const at = (v: unknown, label: string) => { const d = new Date(String(v ?? '')); if (!v || Number.isNaN(+d)) throw new Error(`${label} needs a date and time`); return d; };

/** Schedule a person on a night (or change a scheduled shift). The role must be one they work; one person cannot be in two places. */
export async function saveShift(_: any, { input }: any, context: any) {
  const actor = need(context, 'canManageStaff');
  const idempotencyKey = keyOf(input);
  const d = input?.data || {};
  const shiftId = d.shiftId ? String(d.shiftId) : null;
  const startsAt = at(d.startsAt, 'Start'); const endsAt = at(d.endsAt, 'End');
  if (endsAt <= startsAt) throw new Error('A shift ends after it starts');
  if (+endsAt - +startsAt > 24 * 3600000) throw new Error('A shift is at most 24 hours');
  const role = String(d.role || '');
  if (!(STAFF_ROLES as readonly string[]).includes(role)) throw new Error('Choose the role for this shift');
  const staffMemberId = String(d.staffMemberId || '');
  const params = { shiftId, eventId: input?.eventId || null, staffMemberId, role, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), rateCents: d.rateCents == null || d.rateCents === '' ? null : centsOf(d.rateCents, 'Rate'), billableToDeal: d.billableToDeal !== false, note: String(d.note || '').trim().slice(0, 300) };
  return command(context, { operation: 'saveShift', idempotencyKey, lock: `staff:${staffMemberId}`, params }, async tx => {
    const person = await tx.staffMember.findUnique({ where: { id: staffMemberId } });
    if (!person) throw new Error('Staff member not found');
    if (!person.active) throw new Error(`${person.name} is not active`);
    if (!(person.roles || []).includes(role)) throw new Error(`${person.name} does not work ${role.replace(/_/g, ' ')}`);
    const existing = shiftId ? await tx.shift.findUnique({ where: { id: shiftId } }) : null;
    if (shiftId && !existing) throw new Error('Shift not found');
    if (existing && existing.status !== 'scheduled') throw new Error(`A ${existing.status.replace(/_/g, ' ')} shift cannot be changed`);
    if (existing && existing.staffMemberId !== staffMemberId) throw new Error('Cancel this shift and schedule the other person instead');
    const eventId = existing ? existing.eventId : params.eventId;
    if (!eventId) throw new Error('Choose the night');
    const event = await tx.event.findUnique({ where: { id: eventId }, select: { id: true, status: true } });
    if (!event) throw new Error('Event not found');
    if (event.status === 'cancelled') throw new Error('This show is cancelled');
    if (await settlementFrozen(tx, eventId)) throw new Error('The promoter settlement is signed; shifts on this night are frozen');
    const clash = await tx.shift.findFirst({ where: { staffMemberId, status: { in: ['scheduled', 'clocked_in'] }, startsAt: { lt: endsAt }, endsAt: { gt: startsAt }, ...(shiftId ? { id: { not: shiftId } } : {}) }, include: { event: { select: { title: true } } } });
    if (clash) throw new Error(`${person.name} is already on a ${clash.role.replace(/_/g, ' ')} shift then${clash.event?.title ? ` (${clash.event.title})` : ''}`);
    const data = { staffMemberId, eventId, role, startsAt, endsAt, rateCents: params.rateCents ?? person.hourlyRateCents ?? 0, billableToDeal: params.billableToDeal, note: params.note };
    const row = existing ? await tx.shift.update({ where: { id: existing.id }, data }) : await tx.shift.create({ data: { ...data, status: 'scheduled' } });
    await audit(tx, actor, existing ? 'shift.updated' : 'shift.scheduled', 'Shift', row.id, { ...params, rateCents: data.rateCents });
    // Scheduling a lapsed crowd manager is allowed (the check does not count them); the screen says so.
    const lapsed = role === 'crowd_manager' && (!person.crowdManagerCertifiedUntil || dayOf(person.crowdManagerCertifiedUntil) < startsAt.toISOString().slice(0, 10));
    return { id: row.id, status: row.status, warning: lapsed ? `${person.name}'s crowd manager certificate is not valid on the day; this shift will not count toward the staffing check` : null };
  });
}

/** Shift transitions: cancel, clock in, clock out, no-show. The person may clock themselves in and out from their own login. */
function shiftCommand(operation: string, run: (tx: any, shift: any, input: any, actor: string, manager: boolean) => Promise<any>) {
  return async (_: any, { input }: any, context: any) => {
    if (!context.session?.itemId) throw new Error('Please sign in');
    const actor = String(context.session.itemId);
    const manager = permissions.canManageStaff({ session: context.session });
    const idempotencyKey = keyOf(input);
    const shiftId = String(input?.data?.shiftId || input?.shiftId || '');
    const pre = await context.prisma.shift.findUnique({ where: { id: shiftId }, select: { staffMemberId: true, staffMember: { select: { userId: true } } } });
    if (!pre) throw new Error('Shift not found');
    if (!manager && pre.staffMember?.userId !== actor) throw new Error(permissionRefusal('canManageStaff'));
    return command(context, { operation, idempotencyKey, lock: `staff:${pre.staffMemberId}`, params: { shiftId, reason: input?.reason || '', at: input?.data?.at || null, clockIn: input?.data?.clockIn || null, clockOut: input?.data?.clockOut || null } }, async tx => {
      const shift = await tx.shift.findUnique({ where: { id: shiftId } });
      if (await settlementFrozen(tx, shift.eventId)) throw new Error('The promoter settlement is signed; shifts on this night are frozen');
      return run(tx, shift, input, actor, manager);
    });
  };
}
const EARLY_CLOCK_IN_MS = 2 * 3600000;
export const clockIn = shiftCommand('clockIn', async (tx, shift, _input, actor) => {
  const now = new Date();
  if (shift.status !== 'scheduled') throw new Error(shift.status === 'clocked_in' ? 'Already clocked in' : `A ${shift.status.replace(/_/g, ' ')} shift cannot clock in`);
  if (+now < +new Date(shift.startsAt) - EARLY_CLOCK_IN_MS) throw new Error('Clock-in opens two hours before the shift starts');
  if (+now > +new Date(shift.endsAt)) throw new Error('This shift has ended; a manager can correct the times');
  await transition(tx, 'shift', shift.id, 'scheduled', 'clocked_in', actor, '', { clockIn: now });
  return { id: shift.id, status: 'clocked_in', clockIn: now.toISOString() };
});
export const clockOut = shiftCommand('clockOut', async (tx, shift, _input, actor) => {
  const now = new Date();
  if (shift.status !== 'clocked_in') throw new Error('Clock in first');
  await transition(tx, 'shift', shift.id, 'clocked_in', 'completed', actor, '', { clockOut: now });
  return { id: shift.id, status: 'completed', clockOut: now.toISOString() };
});
export const cancelShift = shiftCommand('cancelShift', async (tx, shift, input, actor, manager) => {
  if (!manager) throw new Error(permissionRefusal('canManageStaff'));
  if (shift.status !== 'scheduled') throw new Error(`A ${shift.status.replace(/_/g, ' ')} shift cannot be cancelled`);
  await transition(tx, 'shift', shift.id, 'scheduled', 'cancelled', actor, String(input?.reason || '').slice(0, 300));
  return { id: shift.id, status: 'cancelled' };
});
export const markShiftNoShow = shiftCommand('markShiftNoShow', async (tx, shift, input, actor, manager) => {
  if (!manager) throw new Error(permissionRefusal('canManageStaff'));
  if (shift.status !== 'scheduled') throw new Error(`A ${shift.status.replace(/_/g, ' ')} shift cannot be marked no-show`);
  if (+new Date() < +new Date(shift.startsAt)) throw new Error('The shift has not started yet');
  await transition(tx, 'shift', shift.id, 'scheduled', 'no_show', actor, String(input?.reason || '').slice(0, 300));
  return { id: shift.id, status: 'no_show' };
});
/** A manager fixes clock times (a forgotten clock-out, a late clock-in), with a reason. The shift ends completed. */
export const correctShiftTimes = shiftCommand('correctShiftTimes', async (tx, shift, input, actor, manager) => {
  if (!manager) throw new Error(permissionRefusal('canManageStaff'));
  const reason = String(input?.reason || '').trim().slice(0, 300);
  if (reason.length < 3) throw new Error('Give the reason for the correction');
  if (!['scheduled', 'clocked_in', 'completed', 'no_show'].includes(shift.status)) throw new Error('A cancelled shift cannot be corrected');
  const inAt = at(input?.data?.clockIn, 'Clock in'); const outAt = at(input?.data?.clockOut, 'Clock out');
  if (outAt <= inAt) throw new Error('Clock out comes after clock in');
  if (+outAt - +inAt > 24 * 3600000) throw new Error('A shift is at most 24 hours');
  if (+outAt > Date.now()) throw new Error('Clock out cannot be in the future');
  await tx.shift.update({ where: { id: shift.id }, data: { clockIn: inAt, clockOut: outAt, status: 'completed' } });
  await appendAuditEvent(tx, actor, { action: 'shift.corrected', targetList: 'Shift', targetId: shift.id, before: { status: shift.status, clockIn: shift.clockIn, clockOut: shift.clockOut }, after: { status: 'completed', clockIn: inAt, clockOut: outAt }, reason });
  return { id: shift.id, status: 'completed' };
});

export async function staffingCheck(_: any, { eventId }: any, context: any) {
  need(context, 'canManageStaff', 'canReadStaff', 'canManageEvents', 'canScanTickets');
  return readStaffing(context.prisma, String(eventId || ''));
}

/** Expected attendance for the staffing check; empty clears it back to the configuration's capacity. */
export async function setExpectedAttendance(_: any, { input }: any, context: any) {
  const actor = need(context, 'canManageStaff', 'canManageEvents');
  const idempotencyKey = keyOf(input);
  const raw = input?.quantity;
  const value = raw === null || raw === undefined || raw === '' ? null : Number(raw);
  if (value !== null && (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000)) throw new Error('Expected attendance must be a whole number');
  return command(context, { operation: 'setExpectedAttendance', idempotencyKey, lock: `event:${input.eventId}`, params: { eventId: input.eventId, value } }, async tx => {
    const done = await tx.event.updateMany({ where: { id: input.eventId }, data: { expectedAttendance: value } });
    if (done.count !== 1) throw new Error('Event not found');
    await audit(tx, actor, 'event.expected_attendance', 'Event', input.eventId, { expectedAttendance: value });
    return { id: input.eventId, expectedAttendance: value };
  });
}

export const operationsMutations = { saveAdvance, sendAdvance, recordInsuranceCertificate, voidInsuranceCertificate, requestInsuranceOverride, saveStaffMember, saveShift, clockIn, clockOut, cancelShift, markShiftNoShow, correctShiftTimes, setExpectedAttendance };
