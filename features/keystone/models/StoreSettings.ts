import { list, graphql } from '@keystone-6/core';
import { text, integer, checkbox, json, select, relationship, timestamp, virtual } from '@keystone-6/core/fields';
import { trackingFields } from './trackingFields';
import { storeLogoFields } from "./storeLogoFields";
import { commandAccess, catalogAccess, permissions } from '../access';

export const StoreSettings = list({
 graphql: { plural: 'StoreSettingsRecords' },
 access: catalogAccess,
 
 fields: {
  name: text({}),
  refundApprovalThresholdCents: integer({ defaultValue: 0 }),
  manager: relationship({ ref: 'User.storeSettings_manager', many: false }),
  // Shown to customers in the storefront footer and in every email.
  supportEmail: text({ validation: { match: { regex: /^$|^[^@\s]+@[^@\s]+\.[^@\s]+$/, explanation: 'Enter an email address' } } }),
  supportPhone: text({}),
  refundPolicy: text({ ui: { displayMode: 'textarea' } }),
  currencyCode: text({ defaultValue: 'USD', validation: { match: { regex: /^[A-Z]{3}$/, explanation: 'ISO 4217 currency code' } } }),
  // Calendar (holds and challenges).
  challengeBusinessDays: integer({ defaultValue: 1, validation: { min: 0, max: 30 } }),
  challengeCountsWeekends: checkbox({ defaultValue: false }),
  holdExpiryDays: integer({ defaultValue: 7, validation: { min: 1, max: 365 } }),
  // D13 insurance defaults: the per-occurrence limit a rental's certificate must carry, and whether the additional-insured endorsement is required.
  insuranceRequiredLimitCents: integer({ defaultValue: 100000000, validation: { min: 0 } }),
  insuranceEndorsementRequired: checkbox({ defaultValue: true }),
  // D14 staffing check (NFPA 101 §12.7.6.1): one crowd manager from this attendance, then one per this many; the fire authority may allow a different ratio.
  crowdManagerAssemblyThreshold: integer({ defaultValue: 50, validation: { min: 1, max: 100000 } }),
  crowdManagerRatio: integer({ defaultValue: 250, validation: { min: 1, max: 100000 } }),
  guestsPerBartender: integer({ defaultValue: 40, validation: { min: 1, max: 10000 } }),
  ...storeLogoFields,
  ...trackingFields,
 }
});
