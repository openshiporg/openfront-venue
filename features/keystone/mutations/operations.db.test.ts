import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { runHoldCommand } from './calendar';
import { checkedClient } from '../lib/transaction';
import { operator } from './operators';
import { saveAdvance, sendAdvance, viewAdvance, confirmAdvance, recordInsuranceCertificate, voidInsuranceCertificate, insuranceCheck, requestInsuranceOverride, saveStaffMember, saveShift, clockIn, clockOut, cancelShift, staffingCheck, setExpectedAttendance, correctShiftTimes } from './operations';
import { decideRefundApproval } from './approvals';
import { localDay } from '../lib/venue-time';

/**
 * §10 tests 16 (staffing) and 17 (insurance doors gate), plus the advance link (W5) and clock in/out (W9), through the
 * real resolvers against a migrated Postgres schema named by VENUE_TEST_DATABASE_URL (scratch database, schema
 * `dbtest`). Skipped without it, never faked.
 */
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex');
const url = process.env.VENUE_TEST_DATABASE_URL || '';
const enabled = /^postgres(ql)?:\/\//.test(url) && /[?&]schema=dbtest\b/.test(url);
const suite = enabled ? test : test.skip;
let prisma: PrismaClient;
const ROLE = { canAccessDashboard: true, canManageEvents: true, canManageAdvance: true, canManageStaff: true, canManageInsurance: true, canManageVenueDeals: true };
const MANAGER = { ...ROLE, canApproveAdjustments: true };
let staff: any, manager: any, worker: any, workerUserId = '';
const key = () => randomUUID();
const user = async (name: string) => (await prisma.user.create({ data: { name, email: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`, password: 'x' } })).id;
const ctx = (id: string, role: any) => ({ prisma, session: { itemId: id, data: { role } }, sudo: () => ({ prisma }) });

before(async () => {
  if (!enabled) return;
  prisma = new PrismaClient({ datasourceUrl: url, log: [] });
  staff = ctx(await user('Ops'), ROLE);
  manager = ctx(await user('Manager'), MANAGER);
  workerUserId = await user('Worker');
  worker = ctx(workerUserId, { canAccessDashboard: true });
});
after(async () => { if (enabled) await prisma.$disconnect(); });

let dayOffset = 900 + Math.floor(Math.random() * 300);
/** A confirmed night in a 600-capacity room, show in `hoursFromNow` (doors open within 12 hours of the show), on sale. */
async function night(opts: { kind?: 'rental' | 'show'; capacity?: number; hoursFromNow?: number } = {}) {
  const room = await prisma.room.create({ data: { name: `Room ${Math.random().toString(36).slice(2, 8)}`, city: 'Chicago', timezone: 'America/Chicago', capacity: opts.capacity ?? 600 } });
  const chart = await prisma.seatingChart.create({ data: { name: 'Standing', roomId: room.id, status: 'published', version: 1 } });
  await prisma.chartSection.create({ data: { name: 'Floor', kind: 'ga', capacity: opts.capacity ?? 600, chartId: chart.id } });
  const promoter = await prisma.promoter.create({ data: { company: `Lantern Live ${Math.random().toString(36).slice(2, 6)}`, email: 'book@lantern.example' } });
  const day = new Date(Date.now() + (dayOffset++) * 86400000).toISOString().slice(0, 10);
  const hold = await prisma.$transaction(raw => runHoldCommand('placeDateHold', checkedClient(raw), { roomId: room.id, date: day, rank: 1, kind: opts.kind ?? 'rental', promoterId: promoter.id }, staff.session.itemId));
  const done = await prisma.$transaction(raw => runHoldCommand('confirmHold', checkedClient(raw), { holdId: hold.id, title: 'Ops night', seatingChartId: chart.id, doorsTime: '19:00', showTime: '20:00' }, staff.session.itemId));
  const eventId = done.eventId as string;
  const showAt = new Date(Date.now() + (opts.hoursFromNow ?? 3) * 3600000);
  await prisma.event.update({ where: { id: eventId }, data: { status: 'on_sale', showAt, doorsAt: new Date(+showAt - 3600000) } });
  return { eventId, promoterId: promoter.id, roomId: room.id, day: localDay(showAt, 'America/Chicago') };
}
const openDoors = (c: any, eventId: string, approvalId?: string) => operator('advanceEvent')(null, { input: { idempotencyKey: key(), eventId, status: 'doors', ...(approvalId ? { approvalId } : {}) } }, c) as Promise<any>;
const person = async (name: string, roles: string[], certifiedUntil: string | null, userId?: string) =>
  (await saveStaffMember(null, { input: { idempotencyKey: key(), data: { name: `${name} ${Math.random().toString(36).slice(2, 6)}`, roles, hourlyRateCents: 2400, crowdManagerCertifiedUntil: certifiedUntil, userId } } }, staff)).id as string;
const shift = (eventId: string, staffMemberId: string, role: string, startOffsetH = -1, lengthH = 6) => {
  const s = new Date(Date.now() + startOffsetH * 3600000 + Math.floor(Math.random() * 1000) * 1000 - 500000);
  return saveShift(null, { input: { idempotencyKey: key(), eventId, data: { staffMemberId, role, startsAt: s.toISOString(), endsAt: new Date(+s + lengthH * 3600000).toISOString() } } }, staff) as Promise<any>;
};
const day = (offsetDays: number) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

suite('16. staffing check: 200 → 1, 251 → 2, 1,000 → 4, 40 → 0; an expired certificate does not count; a ratio of 300 changes the count', async () => {
  const n = await night({ kind: 'show' });
  const check = async () => staffingCheck(null, { eventId: n.eventId }, staff) as Promise<any>;
  const expect = async (q: number | null) => setExpectedAttendance(null, { input: { idempotencyKey: key(), eventId: n.eventId, quantity: q } }, staff);
  assert.equal((await check()).expected, 600, 'with nothing entered the configuration capacity is planned for');
  assert.equal((await check()).basis, 'capacity');
  for (const [q, required] of [[200, 1], [251, 2], [1000, 4], [40, 0]] as const) {
    await expect(q);
    assert.equal((await check()).crowdManagers.required, required, `${q} expected`);
  }
  await expect(251);
  const certified = await person('Ana', ['crowd_manager', 'security'], day(400));
  const expired = await person('Ben', ['crowd_manager'], day(-30));
  await shift(n.eventId, certified, 'crowd_manager');
  const lapsed = await shift(n.eventId, expired, 'crowd_manager');
  assert.match(lapsed.warning, /not valid on the day/);
  let c = await check();
  assert.equal(c.crowdManagers.scheduled, 1, 'the expired certificate does not count');
  assert.equal(c.crowdManagers.lapsed.length, 1);
  assert.equal(c.ok, false);
  const third = await person('Cy', ['crowd_manager'], day(400));
  const s3 = await shift(n.eventId, third, 'crowd_manager');
  assert.equal((await check()).ok, true, 'two certified for 251');
  // Ratio setting: 600 expected needs 3 at 250 and 2 at 300.
  await expect(600);
  assert.equal((await check()).crowdManagers.required, 3);
  const settings = await prisma.storeSettings.findFirst({ orderBy: { createdAt: 'asc' } }) || await prisma.storeSettings.create({ data: { name: 'Openfront Venue' } });
  const before = settings.crowdManagerRatio;
  await prisma.storeSettings.update({ where: { id: settings.id }, data: { crowdManagerRatio: 300 } });
  try {
    c = await check();
    assert.equal(c.crowdManagers.required, 2, 'ratio 300');
    assert.equal(c.ok, true);
  } finally { await prisma.storeSettings.update({ where: { id: settings.id }, data: { crowdManagerRatio: before } }); }
  // A cancelled shift stops counting; a person cannot be on two overlapping shifts.
  await cancelShift(null, { input: { idempotencyKey: key(), data: { shiftId: s3.id }, reason: 'Sick' } }, staff);
  assert.equal((await check()).crowdManagers.scheduled, 1);
  await assert.rejects(shift(n.eventId, certified, 'security', -1, 2), /already on a crowd manager shift/);
  await assert.rejects(shift(n.eventId, expired, 'bartender'), /does not work bartender/);
});

suite('W9. clock in and out: the person on their own login, rate × minutes for the house expense, hours export rows; a manager corrects with a reason', async () => {
  const n = await night({ kind: 'show' });
  const pid = await person('Dee', ['bartender'], null, workerUserId);
  const s = await shift(n.eventId, pid, 'bartender', -0.5, 4);
  const other = await person('Eve', ['bartender'], null);
  const s2 = await shift(n.eventId, other, 'bartender', -0.5, 4);
  await assert.rejects(clockIn(null, { input: { idempotencyKey: key(), data: { shiftId: s2.id } } }, worker), /does not allow you to manage staff/, 'not their shift');
  const inn = await clockIn(null, { input: { idempotencyKey: key(), data: { shiftId: s.id } } }, worker);
  assert.equal(inn.status, 'clocked_in');
  await assert.rejects(clockIn(null, { input: { idempotencyKey: key(), data: { shiftId: s.id } } }, worker), /Already clocked in/);
  const out = await clockOut(null, { input: { idempotencyKey: key(), data: { shiftId: s.id } } }, worker);
  assert.equal(out.status, 'completed');
  const row = await prisma.shift.findUnique({ where: { id: s.id } });
  assert.ok(row!.clockIn && row!.clockOut && row!.rateCents === 2400);
  await assert.rejects(correctShiftTimes(null, { input: { idempotencyKey: key(), data: { shiftId: s.id, clockIn: new Date(Date.now() - 3 * 3600000).toISOString(), clockOut: new Date(Date.now() - 3600000).toISOString() } } }, staff), /reason/);
  await correctShiftTimes(null, { input: { idempotencyKey: key(), reason: 'Forgot to clock out', data: { shiftId: s2.id, clockIn: new Date(Date.now() - 3 * 3600000).toISOString(), clockOut: new Date(Date.now() - 3600000).toISOString() } } }, staff);
  const fixed = await prisma.shift.findUnique({ where: { id: s2.id } });
  assert.equal(fixed!.status, 'completed');
  assert.equal(Math.round((+fixed!.clockOut! - +fixed!.clockIn!) / 60000), 120);
  assert.ok(await prisma.auditEvent.findFirst({ where: { targetList: 'Shift', targetId: s2.id, action: 'shift.corrected' } }));
});

suite('17. a rental cannot open doors without a certificate valid on the date with the endorsement; a manager approval lets it through once, audited', async () => {
  const n = await night({ kind: 'rental' });
  await assert.rejects(openDoors(staff, n.eventId), /This rental cannot open doors: no certificate on file/);
  // An expired certificate, and one with no endorsement, do not count.
  const endorsement = (promoterId: string) => prisma.document.create({ data: { title: 'AI endorsement', kind: 'insurance', filename: 'ai.pdf', mimeType: 'application/pdf', sizeBytes: 3, sha256: 'x', content: 'eHl6', promoterId } });
  const doc = await endorsement(n.promoterId);
  await recordInsuranceCertificate(null, { input: { idempotencyKey: key(), promoterId: n.promoterId, data: { insurer: 'Hiscox', policyNumber: 'P-1', perOccurrenceCents: 100_000_000, validFrom: day(-400), validTo: day(-1), additionalInsured: true, endorsementId: doc.id } } }, staff);
  await recordInsuranceCertificate(null, { input: { idempotencyKey: key(), promoterId: n.promoterId, data: { insurer: 'Hiscox', policyNumber: 'P-2', perOccurrenceCents: 100_000_000, validFrom: day(-10), validTo: day(300), additionalInsured: true } } }, staff);
  let v: any = await insuranceCheck(null, { eventId: n.eventId }, staff);
  assert.equal(v.required, true); assert.equal(v.ok, false);
  assert.match(v.gaps.join(' '), /no additional-insured endorsement on file/);
  await assert.rejects(openDoors(staff, n.eventId), /cannot open doors/);
  // Manager override: a staff request waits; the manager approves; it opens doors once and is consumed and audited.
  const asked: any = await requestInsuranceOverride(null, { input: { eventId: n.eventId, reason: 'Endorsement emailed by the broker, original to follow' } }, staff);
  assert.equal(asked.status, 'pending');
  await assert.rejects(openDoors(staff, n.eventId, asked.id), /has not approved/);
  await assert.rejects(decideRefundApproval(null, { input: { approvalId: asked.id, decision: 'approve' } }, staff), /does not allow you to approve adjustments/);
  await decideRefundApproval(null, { input: { approvalId: asked.id, decision: 'approve' } }, manager);
  const opened = await openDoors(staff, n.eventId, asked.id);
  assert.equal(opened.status, 'doors');
  assert.equal(opened.insuranceOverride.approvalId, asked.id);
  const a = await prisma.managerApproval.findUnique({ where: { id: asked.id } });
  assert.equal(a!.status, 'consumed'); assert.equal(a!.consumedEntityId, n.eventId);
  const audit = await prisma.auditEvent.findFirst({ where: { targetList: 'Event', targetId: n.eventId, action: 'insurance.override' } });
  assert.ok(audit, 'the override is audited on the event');
  assert.match(String(audit!.reason), /Endorsement emailed/);
  // An approval is for one night: it cannot open another rental.
  const m = await night({ kind: 'rental' });
  await assert.rejects(openDoors(staff, m.eventId, asked.id), /not for opening doors on this night/);
  await assert.rejects(recordInsuranceCertificate(null, { input: { idempotencyKey: key(), promoterId: m.promoterId, data: { insurer: 'Hiscox', perOccurrenceCents: 200_000_000, validFrom: day(-10), validTo: day(300), additionalInsured: true, endorsementId: doc.id } } }, staff), /belongs to another promoter/);
  const docM = await endorsement(m.promoterId);
  // A valid certificate with the endorsement opens doors with no approval.
  await recordInsuranceCertificate(null, { input: { idempotencyKey: key(), promoterId: m.promoterId, data: { insurer: 'Hiscox', perOccurrenceCents: 200_000_000, validFrom: day(-10), validTo: day(300), additionalInsured: true, endorsementId: docM.id } } }, staff);
  v = await insuranceCheck(null, { eventId: m.eventId }, staff);
  assert.equal(v.ok, true, JSON.stringify(v.gaps));
  assert.equal((await openDoors(staff, m.eventId)).status, 'doors');
  // A manager asking is the approval; withdrawn certificates stop counting.
  const k = await night({ kind: 'rental' });
  const cert: any = await recordInsuranceCertificate(null, { input: { idempotencyKey: key(), promoterId: k.promoterId, data: { insurer: 'Hiscox', perOccurrenceCents: 100_000_000, validFrom: day(-10), validTo: day(300), additionalInsured: true, endorsementId: (await endorsement(k.promoterId)).id } } }, staff);
  assert.equal(((await insuranceCheck(null, { eventId: k.eventId }, staff)) as any).ok, true);
  await voidInsuranceCertificate(null, { input: { idempotencyKey: key(), certificateId: cert.id, reason: 'Policy cancelled by insurer' } }, staff);
  assert.equal(((await insuranceCheck(null, { eventId: k.eventId }, staff)) as any).ok, false);
  const self: any = await requestInsuranceOverride(null, { input: { eventId: k.eventId, reason: 'Fire marshal walked the room; certificate re-issued tomorrow' } }, manager);
  assert.equal(self.status, 'approved');
  assert.equal((await openDoors(manager, k.eventId, self.id)).status, 'doors');
  // A show (not a rental) has no insurance gate.
  const show = await night({ kind: 'show' });
  assert.equal(((await insuranceCheck(null, { eventId: show.eventId }, staff)) as any).required, false);
  assert.equal((await openDoors(staff, show.eventId)).status, 'doors');
});

suite('W5. advance link: send, confirm by typed name; any change after confirmation raises the revision and asks again; old links stop', async () => {
  const n = await night({ kind: 'show', hoursFromNow: 48 });
  const at = (h: number) => new Date(Date.now() + h * 3600000).toISOString();
  await assert.rejects(sendAdvance(null, { input: { idempotencyKey: key(), eventId: n.eventId } }, staff), /Fill in the day sheet/);
  await saveAdvance(null, { input: { idempotencyKey: key(), eventId: n.eventId, data: { securityCount: 6, guestListAllowance: 20, merchSeller: 'artist', merchCommissionBps: 2000, settlementContact: 'Tour manager', schedule: [{ kind: 'load_in', startsAt: at(40) }, { kind: 'doors', startsAt: at(46) }, { kind: 'curfew', startsAt: at(51) }] } } }, staff);
  const sent: any = await sendAdvance(null, { input: { idempotencyKey: key(), eventId: n.eventId } }, staff);
  assert.equal(sent.status, 'sent'); assert.match(sent.path, /^\/advance\/[\w-]{20,}$/);
  const token = sent.path.split('/').pop();
  const row = await prisma.idempotencyKey.findFirst({ where: { requestPath: 'sendAdvance' }, orderBy: { createdAt: 'desc' } });
  assert.ok(!JSON.stringify(row).includes(token), 'the link is not stored');
  const anon = { prisma, session: undefined, sudo: () => ({ prisma }) };
  const view: any = await viewAdvance(null, { token }, anon);
  assert.equal(view.schedule.length, 3); assert.equal(view.fields.securityCount, 6); assert.equal(view.revision, 1);
  await assert.rejects(confirmAdvance(null, { token, name: 'X', idempotencyKey: key() }, anon), /full name/);
  const ok: any = await confirmAdvance(null, { token, name: 'Rae Tour', contentHash: view.contentHash, idempotencyKey: key() }, anon);
  assert.deepEqual(ok, { status: 'confirmed', revision: 1 });
  // A change after confirmation: revision 2, back to sent, the same link asks again; a stale screen is refused.
  await saveAdvance(null, { input: { idempotencyKey: key(), eventId: n.eventId, data: { securityCount: 8, guestListAllowance: 20, merchSeller: 'artist', merchCommissionBps: 2000, settlementContact: 'Tour manager' } } }, staff);
  const adv = await prisma.eventAdvance.findFirst({ where: { eventId: n.eventId } });
  assert.equal(adv!.status, 'sent'); assert.equal(adv!.revision, 2); assert.equal(adv!.confirmedRevision, 1);
  await assert.rejects(confirmAdvance(null, { token, name: 'Rae Tour', contentHash: view.contentHash, idempotencyKey: key() }, anon), /changed the day sheet/);
  const again: any = await viewAdvance(null, { token }, anon);
  assert.equal((await confirmAdvance(null, { token, name: 'Rae Tour', contentHash: again.contentHash, idempotencyKey: key() }, anon) as any).revision, 2);
  // Saving the same content does not raise the revision.
  await saveAdvance(null, { input: { idempotencyKey: key(), eventId: n.eventId, data: { securityCount: 8, guestListAllowance: 20, merchSeller: 'artist', merchCommissionBps: 2000, settlementContact: 'Tour manager' } } }, staff);
  assert.equal((await prisma.eventAdvance.findFirst({ where: { eventId: n.eventId } }))!.status, 'confirmed');
  // Resending replaces the link.
  const resent: any = await sendAdvance(null, { input: { idempotencyKey: key(), eventId: n.eventId } }, staff);
  await assert.rejects(viewAdvance(null, { token }, anon), /no longer valid/);
  assert.equal(((await viewAdvance(null, { token: resent.path.split('/').pop() }, anon)) as any).status, 'confirmed');
});
