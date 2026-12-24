import { list, graphql } from '@keystone-6/core';
import { text, integer, checkbox, json, select, relationship, timestamp, virtual } from '@keystone-6/core/fields';
import { trackingFields } from './trackingFields';
import { validateChartMutation } from '../lib/chart-validation';
import { commandAccess, catalogAccessFor, permissions } from '../access';

export const SeatingChart = list({
 ui: { hideDelete: true, itemView: { defaultFieldMode: 'read' }, createView: { defaultFieldMode: 'hidden' }, },
 // Version identity belongs to the command, never to raw or nested CRUD.
 access: { operation: { ...catalogAccessFor('canManageRooms').operation, create: () => false } },
 hooks: { validate: args => validateChartMutation(args, 'chart') },
 fields: {
  name: text({ access: { update: () => false } }),
  version: integer({ defaultValue: 1, access: { update: () => false } }),
  status: select({ type: 'string', options: ['draft', 'published', 'retired'], defaultValue: 'draft', access: { update: () => false } }),
  room: relationship({ ref: 'Room.seatingChart_room', many: false, access: { update: () => false } }),
  chartSection_chart: relationship({ ref: 'ChartSection.chart', many: true, access: { create: () => false, update: () => false } }),
  event_seatingChart: relationship({ ui: { itemView: { fieldMode: ({ session, item }) => permissions.canManageRooms({ session }) && item?.status === 'draft' ? 'edit' : 'read' } }, ref: 'Event.seatingChart', many: true }),
  ...trackingFields,
 }
});
