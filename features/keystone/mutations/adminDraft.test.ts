import assert from 'node:assert/strict';
import { test } from 'node:test';
import { idempotencyFingerprint } from '../utils/idempotency';
import { confirmDraftRename } from './adminDraft';

const input = { managerId: 'staff', roomId: 'hall', name: 'East', expectedVersion: 2, intent: '12345678-1234-4234-8234-000000000001' };
const side = (name: unknown) => ({ name, roomId: input.roomId, version: input.expectedVersion });
const edge = (from: unknown, to: unknown) => ({ before: side(from), after: side(to) });

// Exercise the real creation receipt check and rename resolver, with read-only delegates.
function confirm(history: unknown[]) {
  const role = { canAccessDashboard: true, canManageRooms: true };
  const record = {
    idempotencyKey: 'venue:chart-draft:v1:' + input.intent, requestPath: 'createRoomChartDraft', requestMethod: 'POST',
    requestParams: { ...input, _fingerprint: idempotencyFingerprint(input) }, lockedAt: null,
    responseCode: 200, recoveryPoint: 'completed', responseBody: { ...input, outcome: 'COMMITTED', chartId: 'chart' },
  };
  const tx = {
    $queryRaw: async () => [],
    user: { findUnique: () => ({ id: input.managerId, role, hiddenAt: null }) },
    room: { findUnique: () => ({ id: input.roomId }) },
    idempotencyKey: { findUnique: () => record },
  };
  const prisma = {
    $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx),
    seatingChart: { findUnique: () => ({ id: 'chart', ...side('West') }) },
    auditEvent: { findMany: ({ where, take }: { where: unknown; take: number }) => {
      assert.deepEqual(where, { targetList: 'SeatingChart', targetId: 'chart', action: 'draft.chart.renamed' });
      return history.slice(0, take);
    } },
  };
  return confirmDraftRename(null, { input, chartId: 'chart', name: 'West' }, {
    session: { listKey: 'User', itemId: input.managerId, data: { role } }, prisma,
  });
}

test('rename proof requires both identities and an exact, unambiguous chain', async () => {
  const first = edge('East', 'Middle'), last = edge('Middle', 'West');
  assert.equal(await confirm([edge('East', 'West')]), true);
  assert.equal(await confirm([first, last]), true);
  for (const broken of [
    [], [first], [last], [last, first], [first, first, last], [first, edge('Other', 'West')],
    [edge('East', 'East'), first, last], [first, edge('Middle', 'Middle'), last], [first, last, edge('West', 'West')],
    [first, edge('Middle', 'East'), edge('East', 'West')], [first, null, last],
    [{ ...first, before: { name: 'East' } }, last],
    [{ ...first, after: { roomId: 'hall', version: 2 } }, { ...last, before: { roomId: 'hall', version: 2 } }],
  ]) assert.equal(await confirm(broken), false);
  for (const name of [undefined, null, false, 1, {}, [], '', '  ', ' Middle', 'Middle ', 'x'.repeat(201)]) {
    assert.equal(await confirm([edge('East', name), edge(name, 'West')]), false);
  }
  for (const i of [0, 1]) for (const key of ['before', 'after'] as const) {
    for (const invalid of [{ roomId: 'elsewhere' }, { roomId: undefined }, { version: 1 }, { version: '2' }, { version: undefined }, { extra: true }]) {
      const rows = structuredClone([first, last]);
      Object.assign(rows[i][key], invalid);
      assert.equal(await confirm(rows), false, JSON.stringify({ i, key, invalid }));
    }
  }
});

test('rename proof refuses a truncated history even when the first 1000 edges reach the target', async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => edge(i ? String(i) : 'East', i === 999 ? 'West' : String(i + 1)));
  assert.equal(await confirm(rows), true);
  assert.equal(await confirm([...rows, edge('West', 'Elsewhere')]), false);
});
