import type { IncomingMessage } from 'node:http';
import { keystoneContext } from '@/features/keystone/context';
import { permissions } from '@/features/keystone/access';
import { hoursCsv } from '@/features/keystone/lib/staffing';

/** Hours Export (W9): CSV of shifts between `from` and `to` (YYYY-MM-DD, default the last 14 days), optionally one `eventId`. No payroll. */
export async function GET(req: Request) {
  const context = await keystoneContext.withRequest({ headers: { cookie: req.headers.get('cookie') || '' }, method: 'GET', url: '/api/shifts/hours' } as IncomingMessage);
  if (!context.session?.itemId) return Response.json({ error: 'Please sign in.' }, { status: 401 });
  const s = { session: context.session } as any;
  if (!(permissions.canManageStaff(s) || permissions.canReadStaff(s) || permissions.canManageSettlements(s))) return Response.json({ error: 'Your role does not allow you to see staff hours.' }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const to = day(q.get('to')) || new Date().toISOString().slice(0, 10);
  const from = day(q.get('from')) || new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
  if (from > to) return Response.json({ error: 'The start date is after the end date.' }, { status: 400 });
  const eventId = q.get('eventId');
  const prisma = context.sudo().prisma;
  const rows = await prisma.shift.findMany({
    where: { startsAt: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(+new Date(`${to}T00:00:00Z`) + 86400000) }, ...(eventId ? { eventId } : {}) },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 5000,
    include: { staffMember: { select: { name: true, email: true } }, event: { select: { title: true, room: { select: { timezone: true } } } } },
  });
  const store = await prisma.storeSettings.findFirst({ orderBy: { createdAt: 'asc' }, select: { name: true } });
  const body = hoursCsv(rows as any, { venue: store?.name || 'Openfront Venue', from, to });
  return new Response(body, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="hours-${from}-to-${to}.csv"`, 'Cache-Control': 'private, no-store' } });
}
