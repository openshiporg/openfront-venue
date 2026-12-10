import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crowdManagersRequired, bartendersRequired, staffingCheck, expectedAttendance, staffingRules, hoursCsv, workedMinutes } from './staffing';
import { certificateGaps, insuranceVerdict, insuranceOverridePayload, insuranceOverrideFingerprint } from './insurance';
import { validateAdvance, validateSchedule, advanceContentHash, afterEdit, daySheetDoc } from './advance';
import { statementPdf } from './statement-export';

test('16 (pure). crowd managers: 200 → 1, 251 → 2, 1,000 → 4, 40 → 0, 49 → 0, 50 → 1, 250 → 1; ratio 300 changes the count', () => {
  assert.deepEqual([200, 251, 1000, 40, 49, 50, 250, 0].map(n => crowdManagersRequired(n)), [1, 2, 4, 0, 0, 1, 1, 0]);
  const r300 = staffingRules({ crowdManagerRatio: 300 });
  assert.equal(crowdManagersRequired(1000, r300), 4);
  assert.equal(crowdManagersRequired(900, r300), 3);
  assert.equal(crowdManagersRequired(600, r300), 2, '600 is 3 at 250 and 2 at 300');
  assert.equal(crowdManagersRequired(600), 3);
  assert.equal(crowdManagersRequired(60, staffingRules({ crowdManagerAssemblyThreshold: 100 })), 0, 'assembly threshold is a setting');
  assert.deepEqual(staffingRules({ crowdManagerRatio: 0, guestsPerBartender: -1 }), { assemblyThreshold: 50, crowdManagerRatio: 250, guestsPerBartender: 40 }, 'nonsense settings fall back');
});

test('bartenders: 1 per 40 guests by default', () => {
  assert.deepEqual([0, 1, 40, 41, 80, 120, 121].map(n => bartendersRequired(n)), [0, 1, 1, 2, 2, 3, 4]);
  assert.equal(bartendersRequired(120, { guestsPerBartender: 30 }), 4);
});

test('staffing check: an expired crowd-manager certificate does not count; cancelled shifts do not count', () => {
  const shifts = [
    { role: 'crowd_manager', status: 'scheduled', name: 'Ana', certifiedUntil: '2027-03-01' },
    { role: 'crowd_manager', status: 'scheduled', name: 'Ben', certifiedUntil: '2026-12-01' },
    { role: 'crowd_manager', status: 'cancelled', name: 'Cy', certifiedUntil: '2030-01-01' },
    { role: 'crowd_manager', status: 'scheduled', name: 'Dee', certifiedUntil: null },
    { role: 'security', status: 'scheduled', name: 'Ed' },
  ];
  const c = staffingCheck({ expected: 251, day: '2027-01-15', shifts });
  assert.equal(c.crowdManagers.required, 2);
  assert.equal(c.crowdManagers.scheduled, 1, 'only Ana is certified on the day');
  assert.deepEqual(c.crowdManagers.lapsed, ['Ben', 'Dee']);
  assert.equal(c.ok, false);
  assert.match(c.problems.join(' '), /2 certified crowd managers needed for 251; 1 scheduled/);
  assert.equal(staffingCheck({ expected: 200, day: '2027-01-15', shifts }).ok, true);
  assert.equal(staffingCheck({ expected: 200, day: '2026-11-30', shifts }).crowdManagers.scheduled, 2, 'Ben is valid on an earlier day, inclusive of the expiry day');
  const bar = staffingCheck({ expected: 60, guests: 90, day: '2027-01-15', shifts: [...shifts, { role: 'bartender', status: 'scheduled' }, { role: 'bartender', status: 'no_show' }] });
  assert.deepEqual(bar.bartenders, { required: 3, scheduled: 1 });
});

test('expected attendance: entered wins, else capacity; never below what is already issued', () => {
  assert.deepEqual(expectedAttendance({ entered: 300, capacity: 500, issued: 20 }), { expected: 300, basis: 'entered' });
  assert.deepEqual(expectedAttendance({ entered: null, capacity: 500, issued: 20 }), { expected: 500, basis: 'capacity' });
  assert.deepEqual(expectedAttendance({ entered: 100, capacity: 500, issued: 140 }), { expected: 140, basis: 'entered' });
  assert.deepEqual(expectedAttendance({ entered: null, capacity: 0, issued: 7 }), { expected: 7, basis: 'issued' });
});

test('hours export: minutes floored, cost = minutes × rate / 60 floored, formulas guarded, totals', () => {
  assert.equal(workedMinutes('2027-01-15T01:00:00Z', '2027-01-15T05:30:59Z'), 270);
  assert.equal(workedMinutes('2027-01-15T01:00:00Z', null), 0);
  const csv = hoursCsv([
    { staffMember: { name: '=HYPERLINK("x")', email: 'a@x.example' }, event: { title: 'Night', room: { timezone: 'America/Chicago' } }, role: 'crowd_manager', status: 'completed', startsAt: '2027-01-15T01:00:00Z', endsAt: '2027-01-15T06:00:00Z', clockIn: '2027-01-15T01:00:00Z', clockOut: '2027-01-15T05:30:00Z', rateCents: 2333 },
    { staffMember: { name: 'Ben' }, event: { title: 'Night' }, role: 'security', status: 'scheduled', startsAt: '2027-01-15T01:00:00Z', endsAt: '2027-01-15T06:00:00Z', rateCents: 2000, billableToDeal: false },
  ], { venue: 'Openfront Venue', from: '2027-01-01', to: '2027-01-31' });
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[2], 'Name,Email,Night,Role,Status,Scheduled start,Scheduled end,Clock in,Clock out,Minutes,Hours,Rate (USD/h),Cost (USD),Billable to deal');
  assert.ok(lines[3].startsWith(`"'=HYPERLINK(""x"")"`), 'formula cell is quoted and prefixed');
  assert.match(lines[3], /2027-01-14 19:00,2027-01-15 00:00,2027-01-14 19:00,2027-01-14 23:30,270,4\.50,23\.33,104\.98,yes$/, 'room zone; 270 × 2333 / 60 = 10498.5 → 104.98');
  assert.match(lines[4], /,0,0\.00,20\.00,0\.00,no$/);
  assert.equal(lines.at(-1), 'Total,,,,,,,,,270,4.50,,104.98,');
});

const need = { limitCents: 100_000_000, endorsementRequired: true };
const cert = { id: 'c1', perOccurrenceCents: 100_000_000, validFrom: '2027-01-01', validTo: '2027-12-31', additionalInsured: true, endorsementId: 'd1' };
test('17 (pure). certificate valid on the date with the endorsement; expired, short limit or no endorsement does not count', () => {
  assert.deepEqual(certificateGaps(cert, '2027-06-01', need), []);
  assert.deepEqual(certificateGaps(cert, '2027-12-31', need), [], 'valid through the last day');
  assert.match(certificateGaps(cert, '2028-01-01', need)[0], /not valid on 2028-01-01/);
  assert.match(certificateGaps({ ...cert, perOccurrenceCents: 50_000_000 }, '2027-06-01', need)[0], /below the required \$1,000,000/);
  assert.deepEqual(certificateGaps({ ...cert, endorsementId: null }, '2027-06-01', need), ['no additional-insured endorsement on file']);
  assert.deepEqual(certificateGaps({ ...cert, endorsementId: null, additionalInsured: false }, '2027-06-01', { ...need, endorsementRequired: false }), [], 'endorsement setting off');
  const v = insuranceVerdict({ required: true, rental: true, day: '2028-02-01', need, holder: 'Lantern Live', certificates: [{ ...cert, id: 'old' }, { ...cert, id: 'new', validFrom: '2028-01-01', validTo: '2028-12-31' }] });
  assert.equal(v.ok, true); assert.equal(v.certificate?.id, 'new', 'the valid one is chosen');
  assert.match(insuranceVerdict({ required: true, rental: true, day: '2027-06-01', need, holder: 'Lantern Live', certificates: [] }).gaps[0], /no certificate on file for Lantern Live/);
  assert.equal(insuranceVerdict({ required: false, rental: false, day: '2027-06-01', need, holder: null, certificates: [] }).ok, true, 'not a rental: no gate');
  const p = insuranceOverridePayload('e1', '2027-06-01', 'Certificate emailed, original in the mail');
  assert.notEqual(insuranceOverrideFingerprint(p), insuranceOverrideFingerprint(insuranceOverridePayload('e1', '2027-06-02', p.reason)), 'bound to the day');
  assert.notEqual(insuranceOverrideFingerprint(p), insuranceOverrideFingerprint(insuranceOverridePayload('e2', '2027-06-01', p.reason)), 'bound to the event');
  assert.throws(() => insuranceOverridePayload('e1', '2027-06-01', ' '), /reason/);
});

test('advance: validation, schedule order, content hash and the revision rule', () => {
  assert.throws(() => validateAdvance({ securityCount: -1 }), /Security count/);
  assert.throws(() => validateAdvance({ merchSeller: 'promoter' }), /Merch/);
  assert.equal(validateAdvance({ securityCount: '6' }).securityCount, 6);
  const sched = validateSchedule([{ kind: 'doors', startsAt: '2027-01-15T01:00:00Z' }, { kind: 'load_in', startsAt: '2027-01-14T21:00:00Z', label: 'Band load in' }]);
  assert.deepEqual(sched.map(s => s.kind), ['load_in', 'doors']);
  assert.equal(sched[1].label, 'doors');
  assert.throws(() => validateSchedule([{ kind: 'set', startsAt: '2027-01-15T02:00:00Z', endsAt: '2027-01-15T01:00:00Z' }]), /ends before/);
  assert.throws(() => validateSchedule([{ kind: 'party', startsAt: '2027-01-15T02:00:00Z' }]), /unknown kind/);
  const f = validateAdvance({ securityCount: 6 });
  const h = advanceContentHash(f, sched, [{ sha256: 'a' }]);
  assert.equal(h, advanceContentHash(f, [...sched], [{ sha256: 'a' }]));
  assert.notEqual(h, advanceContentHash(f, sched, [{ sha256: 'a' }, { sha256: 'b' }]), 'a new rider changes it');
  assert.notEqual(h, advanceContentHash({ ...f, securityCount: 7 }, sched, [{ sha256: 'a' }]));
  assert.deepEqual(afterEdit('draft', true), { status: 'draft', bumpRevision: false });
  assert.deepEqual(afterEdit('sent', true), { status: 'sent', bumpRevision: true });
  assert.deepEqual(afterEdit('confirmed', true), { status: 'sent', bumpRevision: true }, 'a change after confirmation asks again');
  assert.deepEqual(afterEdit('confirmed', false), { status: 'confirmed', bumpRevision: false });
  const doc = daySheetDoc({ venue: 'Openfront Venue', event: { title: 'Night', showAt: '2027-01-15T02:00:00Z', room: 'Main', timezone: 'America/Chicago' }, advance: { ...f, status: 'confirmed', revision: 2, confirmedByName: 'Tour Manager', confirmedAt: '2027-01-10T00:00:00Z' }, schedule: sched, riders: [{ title: 'Hospitality rider', filename: 'rider.pdf' }] });
  assert.equal(doc.plain, true);
  assert.match(doc.subtitle[1], /Revision 2, confirmed by Tour Manager on 2027-01-10/);
  assert.match(doc.rows[0].label, /^3:00 PM\s+Band load in/);
  const pdf = statementPdf(doc).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4') && pdf.includes('(Security: 6)') && !pdf.includes('$0.00'), 'plain PDF has no money column');
});
