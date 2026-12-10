import type { IncomingMessage } from 'node:http';
import { keystoneContext } from '@/features/keystone/context';
import { permissions } from '@/features/keystone/access';
import { daySheetDoc, daySheetCsv, ADVANCE_FIELDS } from '@/features/keystone/lib/advance';
import { statementPdf } from '@/features/keystone/lib/statement-export';
import { readStaffing } from '@/features/keystone/lib/staffing';
import { readInsurance } from '@/features/keystone/lib/insurance';

/** Day sheet Export button (W5): `?format=pdf` (default) or `?format=csv`. Staff who advance shows, run events, staff or the door. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await keystoneContext.withRequest({ headers: { cookie: req.headers.get('cookie') || '' }, method: 'GET', url: '/api/events/day-sheet' } as IncomingMessage);
  if (!context.session?.itemId) return Response.json({ error: 'Please sign in.' }, { status: 401 });
  const s = { session: context.session } as any;
  if (!(permissions.canManageAdvance(s) || permissions.canManageEvents(s) || permissions.canManageStaff(s) || permissions.canScanTickets(s))) return Response.json({ error: 'Your role does not allow you to see day sheets.' }, { status: 403 });
  const { id } = await params;
  const prisma = context.sudo().prisma;
  const event = await prisma.event.findUnique({ where: { id }, include: { room: true, advance: true } });
  if (!event) return Response.json({ error: 'Event not found' }, { status: 404 });
  const [items, riders, store, staffing, insurance] = await Promise.all([
    prisma.scheduleItem.findMany({ where: { eventId: id }, orderBy: { startsAt: 'asc' }, include: { artist: { select: { name: true } } } }),
    prisma.document.findMany({ where: { eventId: id, kind: 'rider' }, select: { title: true, filename: true }, orderBy: { createdAt: 'asc' } }),
    prisma.storeSettings.findFirst({ orderBy: { createdAt: 'asc' }, select: { name: true } }),
    readStaffing(prisma, id).catch(() => null),
    readInsurance(prisma, id).catch(() => null),
  ]);
  const a: any = event.advance;
  const schedule = items.map((i: any) => ({ kind: i.kind, label: i.label, startsAt: new Date(i.startsAt).toISOString(), endsAt: i.endsAt ? new Date(i.endsAt).toISOString() : null, artistId: i.artistId, artist: i.artist?.name || null }));
  const zone = event.room?.timezone || 'UTC';
  const doc = daySheetDoc({
    venue: store?.name || 'Openfront Venue',
    event: { title: event.title || 'Show', showAt: event.showAt, room: event.room?.name || '', timezone: zone },
    advance: a ? { ...Object.fromEntries(ADVANCE_FIELDS.map(k => [k, a[k] ?? null])) as any, status: a.status, revision: a.revision, confirmedByName: a.confirmedByName, confirmedAt: a.confirmedAt } : null,
    schedule, riders: riders.map((r: any) => ({ title: r.title, filename: r.filename || '' })), staffing, insurance,
  });
  const format = new URL(req.url).searchParams.get('format') === 'csv' ? 'csv' : 'pdf';
  const day = event.showAt ? new Date(event.showAt).toISOString().slice(0, 10) : 'undated';
  const name = `day-sheet-${(event.title || 'show').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${day}${a ? `-r${a.revision}` : ''}.${format}`;
  const body = format === 'csv' ? daySheetCsv(doc, schedule, zone) : new Uint8Array(statementPdf(doc));
  return new Response(body, { headers: { 'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'private, no-store' } });
}
