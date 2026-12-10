import { list } from '@keystone-6/core';
import { text, integer, select, relationship, timestamp, checkbox, calendarDay, multiselect } from '@keystone-6/core/fields';
import { trackingFields } from './trackingFields';
import { readAccess } from '../access';
import { STAFF_ROLES, SHIFT_STATUSES } from '../lib/staffing';
import { ADVANCE_STATUSES, SCHEDULE_KINDS, MERCH_SELLERS } from '../lib/advance';

const fixed = { access: { create: () => false, update: () => false } };
const opts = (values: readonly string[]) => values.map(value => ({ label: value.replace(/_/g, ' '), value }));
/** Read by the roles named; every write is a server command (lock, idempotency key, audit). */
const commandOnly = (...readers: Parameters<typeof readAccess>) => ({ operation: { ...readAccess(...readers).operation, create: () => false, update: () => false, delete: () => false } });

/**
 * D9 / §4.14 the day sheet for one night: draft → sent → confirmed. A change after sending raises the revision, and a
 * change after confirmation returns it to sent so the tour manager confirms again. The link token is only a hash here.
 */
export const EventAdvance = list({
  access: commandOnly('canManageAdvance', 'canManageEvents', 'canScanTickets', 'canManageStaff'),
  fields: {
    event: relationship({ ref: 'Event.advance', many: false, db: { foreignKey: true }, ...fixed }),
    status: select({ type: 'string', options: opts(ADVANCE_STATUSES), defaultValue: 'draft', validation: { isRequired: true }, ...fixed }),
    revision: integer({ defaultValue: 1, ...fixed }),
    securityCount: integer({ ...fixed }),
    credentials: text({ ui: { displayMode: 'textarea' }, ...fixed }),
    guestListAllowance: integer({ ...fixed }),
    merchLocation: text({ ...fixed }),
    merchSeller: select({ type: 'string', options: opts(MERCH_SELLERS), ...fixed }),
    merchCommissionBps: integer({ ...fixed }),
    settlementContact: text({ ...fixed }),
    settlementMethod: text({ ...fixed }),
    houseRules: text({ ui: { displayMode: 'textarea' }, ...fixed }),
    notes: text({ ui: { displayMode: 'textarea' }, ...fixed }),
    contentHash: text({ ...fixed }),
    publicTokenHash: text({ isIndexed: 'unique', db: { isNullable: true }, graphql: { omit: true }, ...fixed }),
    sentAt: timestamp({ ...fixed }),
    confirmedByName: text({ ...fixed }),
    confirmedAt: timestamp({ ...fixed }),
    confirmedRevision: integer({ ...fixed }),
    ...trackingFields,
  },
});

/** One line of the night's running order. */
export const ScheduleItem = list({
  access: commandOnly('canManageAdvance', 'canManageEvents', 'canScanTickets', 'canManageStaff'),
  fields: {
    event: relationship({ ref: 'Event.scheduleItem_event', many: false, ...fixed }),
    kind: select({ type: 'string', options: opts(SCHEDULE_KINDS), defaultValue: 'other', validation: { isRequired: true }, ...fixed }),
    label: text({ ...fixed }),
    startsAt: timestamp({ validation: { isRequired: true }, ...fixed }),
    endsAt: timestamp({ ...fixed }),
    artist: relationship({ ref: 'Artist.scheduleItem_artist', many: false, ...fixed }),
    ...trackingFields,
  },
});

/** A person who works shifts: with or without a dashboard login. */
export const StaffMember = list({
  access: commandOnly('canManageStaff', 'canReadStaff'),
  fields: {
    name: text({ validation: { isRequired: true }, ...fixed }),
    user: relationship({ ref: 'User.staffMember_user', many: false, ...fixed }),
    phone: text({ ...fixed }),
    email: text({ ...fixed }),
    roles: multiselect({ type: 'string', options: opts(STAFF_ROLES), defaultValue: [], ...fixed }),
    hourlyRateCents: integer({ defaultValue: 0, ...fixed }),
    crowdManagerCertifiedUntil: calendarDay({ ...fixed }),
    active: checkbox({ defaultValue: true, ...fixed }),
    shift_staffMember: relationship({ ref: 'Shift.staffMember', many: true, ...fixed }),
    ...trackingFields,
  },
});

/** §4.15 scheduled → clocked_in → completed, plus cancelled and no_show. After Restaurant's Shift. */
export const Shift = list({
  access: commandOnly('canManageStaff', 'canReadStaff', 'canManageSettlements', 'canManageVenueDeals'),
  fields: {
    staffMember: relationship({ ref: 'StaffMember.shift_staffMember', many: false, ...fixed }),
    event: relationship({ ref: 'Event.shift_event', many: false, ...fixed }),
    role: select({ type: 'string', options: opts(STAFF_ROLES), validation: { isRequired: true }, ...fixed }),
    startsAt: timestamp({ validation: { isRequired: true }, ...fixed }),
    endsAt: timestamp({ validation: { isRequired: true }, ...fixed }),
    rateCents: integer({ defaultValue: 0, validation: { isRequired: true }, ...fixed }),
    status: select({ type: 'string', options: opts(SHIFT_STATUSES), defaultValue: 'scheduled', validation: { isRequired: true }, ...fixed }),
    clockIn: timestamp({ ...fixed }),
    clockOut: timestamp({ ...fixed }),
    billableToDeal: checkbox({ defaultValue: true, ...fixed }),
    note: text({ ...fixed }),
    ...trackingFields,
  },
});

/** D13 / §4.17: no status; `validOn(day)` is computed from the dates, the limit and the endorsement. */
export const InsuranceCertificate = list({
  access: commandOnly('canManageInsurance', 'canManageEvents', 'canManageVenueDeals', 'canApproveAdjustments'),
  fields: {
    promoter: relationship({ ref: 'Promoter.insuranceCertificate_promoter', many: false, ...fixed }),
    vendorName: text({ ...fixed }),
    insurer: text({ validation: { isRequired: true }, ...fixed }),
    policyNumber: text({ ...fixed }),
    perOccurrenceCents: integer({ validation: { isRequired: true }, ...fixed }),
    aggregateCents: integer({ ...fixed }),
    validFrom: calendarDay({ validation: { isRequired: true }, ...fixed }),
    validTo: calendarDay({ validation: { isRequired: true }, ...fixed }),
    additionalInsured: checkbox({ defaultValue: false, ...fixed }),
    endorsement: relationship({ ref: 'Document.insuranceCertificate_endorsement', many: false, ...fixed }),
    certificate: relationship({ ref: 'Document.insuranceCertificate_certificate', many: false, ...fixed }),
    recordedBy: relationship({ ref: 'User.insuranceCertificate_recordedBy', many: false, ...fixed }),
    voidedAt: timestamp({ ...fixed }),
    voidReason: text({ ...fixed }),
    ...trackingFields,
  },
});
