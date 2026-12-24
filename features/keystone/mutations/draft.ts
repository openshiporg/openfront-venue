import { permissions } from '../access';
import { appendAuditEvent } from '../lib/audit';
import { checkedClient, lockTransactionKey } from '../lib/transaction';
import { findIdempotencyAttempt, getOrCreateIdempotencyAttempt, idempotencyFingerprint, updateIdempotencyAttempt } from '../utils/idempotency';

type Input = { managerId: string; roomId: string; name: string; expectedVersion: number; intent: string };
type Mode = 'create' | 'read' | 'fence';
const operation = 'createRoomChartDraft';
const unknown = { outcome: 'UNKNOWN' } as const;
const manager = (session: any) => permissions.canAccessDashboard({ session }) && permissions.canManageRooms({ session });

const intentKey = (intent: string) => 'venue:chart-draft:v1:' + intent;
const canonicalChartId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id);

// Legacy attempts can lack a recorded digest. Drafts cannot: require the
// exact string written by this command, not a digest inferred during replay.
function boundAttempt(row: any, binding: Input) {
  return row.idempotencyKey === intentKey(binding.intent) && row.requestPath === operation &&
    row.requestMethod === 'POST' && row.requestParams?._fingerprint === idempotencyFingerprint(binding) &&
    Object.entries(binding).every(([key, value]) => row.requestParams[key] === value);
}

// The receipt describes a past creation, not the chart's current contents or publication state.
function receipt(row: any, binding: Input) {
  const body = row.responseBody;
  if (row.lockedAt !== null || !boundAttempt(row, binding)) return unknown;
  if (row.recoveryPoint !== 'completed' || row.responseCode !== 200 || !body ||
      !Object.entries(binding).every(([key, value]) => body[key] === value)) return unknown;
  if (body.outcome === 'FENCED' && body.chartId === null) return { ...binding, outcome: 'FENCED', chartId: null };
  if (body.outcome === 'COMMITTED' && canonicalChartId(body.chartId)) {
    return { ...binding, outcome: 'COMMITTED', chartId: body.chartId };
  }
  return unknown;
}

// One key for all three operations. Only the winner may commit a chart or a
// permanent no-create tombstone. An absent read cannot settle a delayed request.
function draftOperation(mode: Mode) {
  return async (_: unknown, { input }: { input: Input }, context: any) => {
    const session = context.session;
    const actor = session?.itemId;
    if (!actor || session.listKey !== 'User' || !manager(session) || actor !== input.managerId) throw new Error('Room manager required');
    const { roomId, name, expectedVersion, intent } = input;
    if (typeof roomId !== 'string' || !roomId || roomId !== roomId.trim() || roomId.length > 128 ||
        typeof name !== 'string' || !name || name !== name.trim() || name.length > 200 ||
        !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion > 2147483647 ||
        typeof intent !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(intent)) {
      throw new Error('Invalid draft request');
    }
    const binding = { managerId: actor, roomId, name, expectedVersion, intent };
    const request = { key: intentKey(intent), requestPath: operation, requestParams: binding };
    return context.prisma.$transaction(async (raw: any) => {
      const tx = checkedClient(raw);
      // Across rooms too: a token must never change owner or payload. READ COMMITTED
      // takes a fresh statement snapshot after the previous lock holder commits.
      await lockTransactionKey(tx, request.key);
      if (mode === 'create') await lockTransactionKey(tx, 'chart-create-room:' + roomId);
      const current = await tx.user.findUnique({ where: { id: actor }, select: {
        id: true, hiddenAt: true, role: { select: { canAccessDashboard: true, canManageRooms: true } },
      } });
      if (current?.id !== actor || current.hiddenAt !== null || !manager({ data: current })) throw new Error('Room manager required');
      const room = await tx.room.findUnique({ where: { id: roomId }, select: { id: true } });
      if (room?.id !== roomId) throw new Error('Room unavailable');
      if (mode === 'read') {
        const prior = await findIdempotencyAttempt(tx, request);
        return prior ? receipt(prior, binding) : unknown;
      }
      const { attempt, replay } = await getOrCreateIdempotencyAttempt(tx, request);
      if (replay) return receipt(attempt, binding);
      if (!boundAttempt(attempt, binding)) throw new Error('Invalid draft binding');

      let chartId: string | null = null;
      if (mode === 'create') {
        // Match the Rooms name family, including published/retired versions. Never
        // silently upgrade a stale request to another version after a lost reply.
        const charts = await tx.seatingChart.findMany({ where: { roomId }, take: 10001, select: { name: true, version: true } });
        if (charts.length > 10000) throw new Error('Room chart history requires review');
        let max = 0;
        for (const c of charts) {
          if (c.name.trim().toLowerCase() !== name.toLowerCase()) continue;
          if (!Number.isInteger(c.version) || c.version < 1) throw new Error('Chart version requires review');
          max = Math.max(max, c.version);
        }
        if (expectedVersion === max + 1) {
          const chart = await tx.seatingChart.create({ data: { roomId, name, version: max + 1, status: 'draft' }, select: { id: true } });
          if (!canonicalChartId(chart?.id)) throw new Error('Missing chart identity');
          chartId = chart.id;
        }
      }
      const result = { ...binding, outcome: chartId ? 'COMMITTED' : 'FENCED', chartId };
      await appendAuditEvent(tx, actor, { action: chartId ? 'chart.draft.created' : 'chart.draft.fenced',
        targetList: chartId ? 'SeatingChart' : 'Room', targetId: chartId || roomId, requestId: intent,
        after: { roomId, expectedVersion, outcome: result.outcome }, reason: mode === 'fence' ? 'Withdrawn' : chartId ? '' : 'Version changed' });
      await updateIdempotencyAttempt(tx, attempt.id, 'completed', result, 200);
      return result;
    }, { isolationLevel: 'ReadCommitted', maxWait: 5000, timeout: 15000 });
  };
}

export const createRoomChartDraft = draftOperation('create');
export const roomChartDraftOutcome = draftOperation('read');
export const fenceRoomChartDraft = draftOperation('fence');
