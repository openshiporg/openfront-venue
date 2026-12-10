import { list, graphql } from '@keystone-6/core';
import { text, integer, checkbox, json, select, relationship, timestamp, virtual } from '@keystone-6/core/fields';
import { trackingFields } from './trackingFields';
import { commandAccess, catalogAccessFor, permissions } from '../access';

export const Artist = list({
 access: catalogAccessFor('canManageContacts'),
 
 fields: {
  name: text({}),
  genreTags: text({}),
  agentName: text({}),
  agentEmail: text({}),
  manager: text({}),
  bio: text({}),
  image: text({}),
  socials: json(),
  agency: relationship({ ref: 'Agency.artist_agency', many: false }),
  eventArtist_artist: relationship({ ref: 'EventArtist.artist', many: true }),
  dateHold_artist: relationship({ ref: 'DateHold.artist', many: true }),
  offer_artist: relationship({ ref: 'Offer.artist', many: true }),
  scheduleItem_artist: relationship({ ref: 'ScheduleItem.artist', many: true, access: { create: () => false, update: () => false } }),
  ...trackingFields,
 }
});
