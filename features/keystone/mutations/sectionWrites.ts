import type { Prisma } from '@prisma/client';
import { findIdempotencyAttempt, getOrCreateIdempotencyAttempt, idempotencyFingerprint, updateIdempotencyAttempt } from '../utils/idempotency';
import { permissions } from '../access';
import { appendAuditEvent } from '../lib/audit';
import { checkedClient, lockTransactionKey } from '../lib/transaction';

type Review = {
  managerId: string; roomId: string; chartId: string; sectionId: string;
  revision: string; name: string; kind: string; capacity: number; sort: number;
};
type Place = {
  row: string; number: string; label: string; x: number; y: number; accessible: boolean;
  companion: boolean; obstructed: boolean; status: string;
};
type Edit = { name: string; capacity?: number | null };
type Batch = { seats: Place[]; source?: Review | null };
const text = (s: unknown): s is string => typeof s === 'string' && !!s.trim();
const manager = (session: any) => permissions.canAccessDashboard({ session }) && permissions.canManageRooms({ session });
const stale = () => new Error('Section changed. Reload the draft and review the new plan.');
const key = (s: Pick<Place, 'row' | 'number'>) => JSON.stringify([s.row, s.number]);
const columns = { row: true, number: true, label: true, x: true, y: true, accessible: true, companion: true, obstructed: true, status: true } as const;

// R6 generates labels from the reviewed name. Copies may carry legacy labels;
// only an exact seat from a separately reviewed same-room source may use those.
async function checkBatch(tx: Prisma.TransactionClient, review: Review, { seats, source }: Batch) {
  if (review.kind !== 'reserved' || !Array.isArray(seats) || !seats.length || seats.length > 100) {
    throw new Error('Choose a reserved section and one to 100 seats.');
  }
  const positions = new Set<string>(), labels = new Set<string>();
  for (const s of seats) {
    if (!text(s.row) || !text(s.number) || !text(s.label) || !Number.isInteger(s.x) || !Number.isInteger(s.y) ||
        ![s.accessible, s.companion, s.obstructed].every(v => typeof v === 'boolean') ||
        !['sellable', 'killed'].includes(s.status)) throw new Error('Invalid seat details');
    if (!source && s.label !== review.name.trim() + ' ' + s.row + '-' + s.number) throw stale();
    positions.add(key(s)); labels.add(s.label.trim());
  }
  if (positions.size !== seats.length || labels.size !== seats.length) throw new Error('Duplicate seat in batch');
  if (source) {
    if (source.chartId === review.chartId || source.roomId !== review.roomId || source.managerId !== review.managerId ||
        source.name !== review.name || source.kind !== review.kind || source.sort !== review.sort) throw stale();
    await reviewedSection(tx, source, false);
    const originals = await tx.seat.findMany({ where: { chartSectionId: source.sectionId,
      OR: seats.map(({ row, number }) => ({ row, number })) }, select: columns, take: seats.length + 1 });
    const byPosition = new Map(originals.map(s => [key(s), s]));
    if (originals.length !== seats.length || seats.some(s => {
      const original = byPosition.get(key(s));
      return !original || !(Object.keys(columns) as (keyof Place)[]).every(k => original[k] === s[k]);
    })) throw stale();
  }
  // Compare trimmed labels too (the existing unique index covers only row and number).
  let cursor: string | undefined;
  for (;;) {
    const page: { id: string; row: string; number: string; label: string }[] = await tx.seat.findMany({ where: { chartSectionId: review.sectionId },
      orderBy: { id: 'asc' }, take: 500, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, row: true, number: true, label: true } });
    for (const s of page) if (positions.has(key(s)) || labels.has(s.label.trim())) throw new Error('Seat already exists');
    if (page.length < 500) break;
    cursor = page[page.length - 1].id;
  }
}

async function reviewedSection(tx: Prisma.TransactionClient, r: Review, target: boolean) {
  const s = await tx.chartSection.findUnique({ where: { id: r.sectionId }, select: {
    id: true, name: true, kind: true, capacity: true, sort: true, updatedAt: true,
    chart: { select: { id: true, status: true, room: { select: { id: true, capacity: true } } } },
    _count: { select: { seat_chartSection: true } },
  } });
  if (!s || s.id !== r.sectionId || !s.chart?.room || s.chart.id !== r.chartId || s.chart.room.id !== r.roomId ||
      (target && s.chart.status !== 'draft') || !text(s.name) || s.name !== r.name || !s.kind || s.kind !== r.kind ||
      !['ga', 'reserved'].includes(s.kind) || s.capacity !== r.capacity || s.sort !== r.sort ||
      s.updatedAt.toISOString() !== r.revision) throw stale();
  return { ...s, roomCapacity: s.chart.room.capacity };
}

async function checkGrowth(tx: Prisma.TransactionClient, chartId: string, capacity: number | null, extra: number) {
  if (extra <= 0) return;
  const ga = await tx.chartSection.aggregate({ where: { chartId, kind: 'ga' }, _sum: { capacity: true } });
  const reserved = await tx.seat.count({ where: { status: 'sellable', chartSection: { is: { chartId, kind: 'reserved' } } } });
  const total = (ga._sum.capacity ?? 0) + reserved + extra;
  if (capacity == null || !Number.isSafeInteger(capacity) || !Number.isSafeInteger(total) || total > capacity) throw new Error('Room capacity exceeded');
}

type Request = { intent: string; review: Review; edit?: Edit; batch?: Batch };
type Mode = 'editDraftSection' | 'appendDraftSeats' | 'lookup' | 'fence';
const unknown = { outcome: 'UNKNOWN' } as const;
const canonicalId = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v);
const revision = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

// Both command kinds share one intent namespace. Lookup and withdrawal must supply
// exactly the original input, including ordered seats and the optional copy source.
function commandBinding(args: Request) {
  const { intent, review, edit, batch } = args;
  if (typeof intent !== 'string' || !/^section-v1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(intent) ||
      !revision(review.revision) || (!!edit === !!batch) || edit === null || batch === null) throw new Error('Invalid section command');
  if (batch && (!Array.isArray(batch.seats) || !batch.seats.length || batch.seats.length > 100)) throw new Error('Use one to 100 seats');
  if (batch?.source && (batch.source.managerId !== review.managerId || batch.source.roomId !== review.roomId ||
      !revision(batch.source.revision))) throw stale();
  const operation = batch ? 'appendDraftSeats' : 'editDraftSection';
  const params = { intent, operation, review, ...(batch ? { batch } : { edit }) };
  const request = { key: 'venue:section:v1:' + intent, requestPath: operation, requestParams: params };
  const digest = idempotencyFingerprint(params);
  const bound = (row: any) => row.idempotencyKey === request.key && row.requestMethod === 'POST' &&
    row.requestPath === operation && row.requestParams?._fingerprint === digest;
  const base = { intent, operation, managerId: review.managerId, roomId: review.roomId, chartId: review.chartId,
    sectionId: review.sectionId, previousRevision: review.revision, fingerprint: digest };
  // The generic helper verifies stored parameters. Require the recorded digest too,
  // and verify the complete terminal result before returning any historical proof.
  function receipt(row: any) {
    const body = row.responseBody;
    if (!canonicalId(row.id) || !bound(row) || row.lockedAt !== null || row.recoveryPoint !== 'completed' || row.responseCode !== 200 ||
        !body || Object.keys(body).length !== Object.keys(base).length + 4 || !Object.entries(base).every(([k, v]) => body[k] === v) || !Array.isArray(body.ids)) return unknown;
    const { outcome, revision: next, ids } = body;
    if (outcome === 'FENCED') {
      if (next !== null || ids.length) return unknown;
    } else if (outcome !== 'COMMITTED' || !revision(next) || Date.parse(next) <= Date.parse(review.revision) ||
        ids.length !== (batch?.seats.length ?? 0) || new Set(ids).size !== ids.length || !ids.every(canonicalId)) return unknown;
    const result = { ...base, outcome, revision: next, ids };
    return body.resultFingerprint === idempotencyFingerprint(result) ? result : unknown;
  }
  return { request, base, bound, receipt };
}

async function resolveCommand(context: any, args: Request, mode: Mode) {
  const { review } = args;
  const session = context.session, actor = session?.itemId;
  if (!actor || session.listKey !== 'User' || !manager(session) || review.managerId !== actor) throw new Error('Room manager required');
  const { sectionId, chartId } = review;
  if (![sectionId, chartId, review.roomId].every(text)) throw stale();
  const { request, base, bound, receipt } = commandBinding(args);
  const change = args.batch ?? args.edit!;
  const writing = mode !== 'lookup' && mode !== 'fence';
  if (writing && mode !== base.operation) throw new Error('Wrong section command');
  return context.prisma.$transaction(async (raw: any) => {
    const tx: Prisma.TransactionClient = checkedClient(raw);
    // Same namespace as publishSeatingChart. Order both locks for reciprocal copies.
    await lockTransactionKey(tx, request.key);
    const charts = new Set([chartId]);
    if ('seats' in change && change.source) charts.add(change.source.chartId);
    for (const id of [...charts].sort()) await lockTransactionKey(tx, 'chart:' + id);
    const user = await tx.user.findUnique({ where: { id: actor }, select: { id: true, hiddenAt: true,
      role: { select: { canAccessDashboard: true, canManageRooms: true } } } });
    if (!user || user.id !== actor || user.hiddenAt !== null || !manager({ data: user })) throw new Error('Room manager required');
    // Check scope, not current contents: another valid command may already have
    // advanced the revision. A matching snapshot is never an admission record.
    const parent = await tx.chartSection.findUnique({ where: { id: sectionId },
      select: { id: true, chart: { select: { id: true, roomId: true } } } });
    if (parent?.id !== sectionId || parent.chart?.id !== chartId || parent.chart.roomId !== review.roomId) throw stale();
    if (mode === 'lookup') {
      const row = await findIdempotencyAttempt(tx, request);
      return row ? receipt(row) : unknown;
    }
    const { attempt, replay } = await getOrCreateIdempotencyAttempt(tx, request);
    if (replay) return receipt(attempt);
    if (!canonicalId(attempt.id) || !bound(attempt) || attempt.recoveryPoint !== 'started') throw new Error('Invalid section reservation');
    async function finish(result: Record<string, unknown>) {
      const body = { ...result, resultFingerprint: idempotencyFingerprint(result) };
      await updateIdempotencyAttempt(tx, attempt.id, 'completed', body, 200);
      const stored = await findIdempotencyAttempt(tx, request);
      if (!stored || stored.id !== attempt.id || receipt(stored).outcome === 'UNKNOWN' ||
          stored.responseBody.resultFingerprint !== body.resultFingerprint) throw new Error('Section receipt not verified');
      return result;
    }
    // Only an absent key can reach this branch. Never convert an existing attempt,
    // even a failed or expired one, to a no-write guarantee.
    if (mode === 'fence') {
      await appendAuditEvent(tx, actor, { action: 'section.command.fenced', requestId: args.intent,
        targetList: 'ChartSection', targetId: sectionId, after: base });
      return finish({ ...base, outcome: 'FENCED', revision: null, ids: [] });
    }
    const s = await reviewedSection(tx, review, true);
    // ChartSection.updatedAt is TIMESTAMP(3). Explicitly advance even in the same
    // millisecond, on a rename back to the old name, and on every appended batch.
    const updatedAt = new Date(Math.max(Date.now(), s.updatedAt.getTime() + 1));
    const data: { updatedAt: Date; name?: string; capacity?: number } = { updatedAt };
    if ('seats' in change) {
      await checkBatch(tx, review, change);
      await checkGrowth(tx, chartId, s.roomCapacity, change.seats.filter(x => x.status === 'sellable').length);
    } else {
      if (s._count.seat_chartSection !== 0) throw new Error('Seats already carry this section name');
      if (!text(change.name) || change.name.trim() !== change.name) throw new Error('Section name required');
      const others = await tx.chartSection.findMany({ where: { chartId, id: { not: sectionId } }, select: { name: true }, take: 10001 });
      if (others.length > 10000 || others.some(o => o.name.trim().toLowerCase() === change.name.toLowerCase())) {
        throw new Error('Check section names before saving');
      }
      data.name = change.name;
      if (s.kind === 'ga') {
        const n = change.capacity;
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw new Error('Positive GA capacity required');
        await checkGrowth(tx, chartId, s.roomCapacity, n - review.capacity);
        data.capacity = n;
      } else if (change.capacity != null) throw new Error('Reserved capacity is calculated at publication');
    }
    const changed = await tx.chartSection.updateMany({ where: { id: sectionId, chartId, updatedAt: s.updatedAt,
      name: s.name, kind: s.kind, capacity: s.capacity, sort: s.sort, chart: { is: { status: 'draft', roomId: review.roomId } } }, data });
    if (changed.count !== 1) throw stale();
    let ids: string[] = [];
    if ('seats' in change) {
      // GraphQL input exposes only scalar seat fields. Never accept a parent from an individual seat.
      const rows = await tx.seat.createManyAndReturn({ data: change.seats.map(({ row, number, label, x, y, accessible, companion, obstructed, status }) =>
        ({ chartSectionId: sectionId, row, number, label, x, y, accessible, companion, obstructed, status })),
        select: { id: true, row: true, number: true } });
      // PostgreSQL RETURNING order is not guaranteed. R6 verifies IDs in request order.
      const index = new Map<string, string>(rows.map(v => [key(v), v.id]));
      ids = change.seats.map(v => index.get(key(v))!);
      if (rows.length !== ids.length || new Set(ids).size !== ids.length || !ids.every(canonicalId)) throw new Error('Seat identities incomplete');
    }
    const result = { chartId, sectionId, previousRevision: review.revision, revision: updatedAt.toISOString(), ids };
    await appendAuditEvent(tx, actor, { action: ids.length ? 'section.seats.added' : 'section.edited',
      requestId: args.intent, targetList: 'ChartSection', targetId: sectionId, before: review, after: { ...result, ...data, updatedAt: result.revision } });
    return finish({ ...base, ...result, outcome: 'COMMITTED' });
  }, { isolationLevel: 'ReadCommitted', maxWait: 5000, timeout: 15000 });
}

export function editDraftSection(_: unknown, args: Request, context: any) {
  return resolveCommand(context, args, 'editDraftSection');
}
export function appendDraftSeats(_: unknown, args: Request, context: any) {
  return resolveCommand(context, args, 'appendDraftSeats');
}
export function draftSectionOutcome(_: unknown, args: Request, context: any) {
  return resolveCommand(context, args, 'lookup');
}
export function fenceDraftSection(_: unknown, args: Request, context: any) {
  return resolveCommand(context, args, 'fence');
}
