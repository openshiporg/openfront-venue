import type { Prisma } from '@prisma/client';
import { roomChartDraftOutcome } from './draft';
import { checkedClient, lockTransactionKey } from '../lib/transaction';
import { appendAuditEvent } from '../lib/audit';

type Target = { managerId: string; chartId: string; roomId: string; version: number; revision: string };
type Correction = { id: string; sectionId: string; sectionRevision: string; revision: string;
  label: string; row: string; number: string; x: number; y: number; accessible: boolean; companion: boolean; obstructed: boolean };
const stale = () => new Error('The draft has changed. Reload and review before saving.');
const allowed = (role: any) => role?.name === 'Admin' && role.canAccessDashboard === true && role.canManageRooms === true;
const advance = (date: Date) => new Date(Math.max(Date.now(), date.getTime() + 1));
const clean = (s: string) => !!s.trim() && s === s.trim();

// No arbitrary relationship, status, room or version setters. Both paths share the
// publish lock, and rename participates in the draft allocator's room lock.
export async function correctAdminDraft(_: unknown, { target, name, seat }: {
  target: Target; name?: string; seat?: Correction;
}, context: any) {
  const session = context.session;
  const { chartId, roomId, managerId, version } = target;
  if (!managerId || session?.listKey !== 'User' || session.itemId !== managerId || !allowed(session.data?.role)) throw new Error('Room administrator required');
  if (!chartId || !roomId || version < 1 || (name != null) === (seat != null)) throw stale();
  return context.prisma.$transaction(async (raw: any) => {
    const tx: Prisma.TransactionClient = checkedClient(raw);
    if (!seat) await lockTransactionKey(tx, 'chart-create-room:' + roomId);
    await lockTransactionKey(tx, 'chart:' + chartId);
    const user = await tx.user.findUnique({ where: { id: managerId }, select: {
      hiddenAt: true, role: { select: { name: true, canAccessDashboard: true, canManageRooms: true } },
    } });
    if (!user || user.hiddenAt !== null || !allowed(user.role)) throw new Error('Room administrator required');
    const chart = await tx.seatingChart.findUnique({ where: { id: chartId } });
    if (!chart || chart.status !== 'draft' || chart.roomId !== roomId || chart.version !== version || chart.updatedAt.toISOString() !== target.revision) throw stale();
    const where = { id: chartId, roomId, version, status: 'draft', updatedAt: chart.updatedAt };
    if (seat) {
      const { id, sectionId, sectionRevision, revision, ...data } = seat;
      if (![data.label, data.row, data.number].every(clean)) throw new Error('Enter a label, row and number');
      const section = await tx.chartSection.findUnique({ where: { id: sectionId } });
      const old = await tx.seat.findUnique({ where: { id } });
      if (!section || section.chartId !== chartId || section.kind !== 'reserved' || section.updatedAt.toISOString() !== sectionRevision ||
          !old || old.chartSectionId !== sectionId || old.updatedAt.toISOString() !== revision) throw stale();
      const others = await tx.seat.findMany({ where: { chartSectionId: sectionId, id: { not: id } }, select: { label: true, row: true, number: true }, take: 100001 });
      if (others.length > 100000 || others.some(s => s.label.trim() === data.label || (s.row === data.row && s.number === data.number))) throw new Error('Check the seat label and position');
      const bumped = await tx.chartSection.updateMany({ where: { id: sectionId, chartId, updatedAt: section.updatedAt, chart: { is: where } }, data: { updatedAt: advance(section.updatedAt) } });
      if (bumped.count !== 1) throw stale();
      const saved = await tx.seat.updateMany({ where: { id, chartSectionId: sectionId, updatedAt: old.updatedAt }, data: { ...data, updatedAt: advance(old.updatedAt) } });
      if (saved.count !== 1) throw stale();
      await appendAuditEvent(tx, managerId, { action: 'draft.seat.corrected', targetList: 'Seat', targetId: id, before: seat.revision, after: seat });
      return { id, chartId, version };
    }
    if (!name || !clean(name) || name.length > 200 || name === chart.name) throw new Error('Enter a different chart name');
    const siblings = await tx.seatingChart.findMany({ where: { roomId, id: { not: chartId } }, select: { name: true, version: true }, take: 10001 });
    if (siblings.length > 10000 || siblings.some(c => c.name.trim().toLowerCase() === name.toLowerCase() && (!c.version || c.version < 1 || c.version >= version))) throw new Error('This name and version conflict with another chart');
    const updatedAt = advance(chart.updatedAt);
    const saved = await tx.seatingChart.updateMany({ where, data: { name, updatedAt } });
    if (saved.count !== 1) throw stale();
    await appendAuditEvent(tx, managerId, { action: 'draft.chart.renamed', targetList: 'SeatingChart', targetId: chartId,
      before: { name: chart.name, roomId, version }, after: { name, roomId, version } });
    return { id: chartId, chartId, version };
  }, { isolationLevel: 'ReadCommitted', timeout: 15000 });
}

// An old creation receipt is immutable. Accept a changed display name only with
// that exact actor-bound receipt and a complete audited chain to the current name.
export async function confirmDraftRename(_: unknown, args: { input: Parameters<typeof roomChartDraftOutcome>[1]['input']; chartId: string; name: string }, context: any) {
  const { input, chartId, name } = args;
  const proof = await roomChartDraftOutcome(null, { input }, context);
  if (proof?.outcome !== 'COMMITTED' || proof.chartId !== chartId) return false;
  const db = checkedClient(context.prisma);
  const current = await db.seatingChart.findUnique({ where: { id: chartId } });
  if (current?.id !== chartId || current.name !== name || current.roomId !== input.roomId || current.version !== input.expectedVersion) return false;
  const history = await db.auditEvent.findMany({ where: { targetList: 'SeatingChart', targetId: chartId, action: 'draft.chart.renamed' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 1001, select: { before: true, after: true } });
  if (!Array.isArray(history) || !history.length || history.length > 1000) return false;
  const valid = (side: any) => side !== null && typeof side === 'object' && !Array.isArray(side) &&
    Object.keys(side).length === 3 && typeof side.name === 'string' && clean(side.name) && side.name.length <= 200 &&
    side.roomId === input.roomId && side.version === input.expectedVersion;
  // A repeated name makes the path ambiguous. Never skip, reorder or splice edges.
  const seen = new Set([input.name]);
  let prior = input.name;
  for (const row of history) {
    if (!valid(row?.before) || !valid(row?.after) || row.before.name !== prior || seen.has(row.after.name)) return false;
    prior = row.after.name;
    seen.add(prior);
  }
  return prior === name;
}
