import { requireAnyPermission } from '../../lib/guard';
import Link from 'next/link';
import { gql } from '../../lib/gql';
import { money, when } from '../../lib/format';
import { OrderSearch } from '../components/BoxOfficeTools';
import { RefundPanel, RetryRefund } from '../components/RefundPanel';
import { ApprovalActions } from '../components/ApprovalActions';
import { DoorSalePanel } from '../components/DoorSalePanel';
import { CashDrawerPanel } from '../components/CashDrawerPanel';
import { Page, Row, Rows } from '../../components/ui-bits';

export async function BoxOfficePage({ searchParams }: { searchParams: Promise<{ q?: string; take?: string; refundPage?: string }> }) {
  await requireAnyPermission('canManageOrders', 'canIssueRefunds');
  const { q, take: takeParam, refundPage } = await searchParams;
  const page = Math.min(1000000, Math.max(1, Math.floor(Number(refundPage)) || 1));
  const take = Math.min(200, Math.max(20, Math.floor(Number(takeParam)) || 20));
  const where = q ? { hiddenAt: { equals: null }, OR: [{ orderNumber: { contains: q.toUpperCase() } }, { guestEmail: { contains: q.toLowerCase() } }, { guestName: { contains: q, mode: 'insensitive' } }] } : { hiddenAt: { equals: null } };
  const data = await gql(`query($where: TicketOrderWhereInput!, $take: Int!, $page: Int!) {
    ticketOrders(where: $where, orderBy: [{ createdAt: desc }], take: $take) { id orderNumber status totalCents refundedCents guestName guestEmail createdAt event { title } ticket_order { id ticketCode status } payments(where: { status: { in: ["succeeded", "partially_refunded"] } }) { id providerPaymentId } }
    events(where: { status: { in: ["presale", "on_sale", "doors", "in_progress"] } }, orderBy: [{ showAt: asc }], take: 20) { id title priceLevel_event(where: { status: { equals: "active" } }) { id name priceCents capacity sold held productionHeld sections { kind } } }
    storeSettingsRecords(take: 1) { refundApprovalThresholdCents }
    lateRefundDesk(page: $page)
    failedLate: refunds(where: { status: { equals: "failed" }, idempotencyKey: { startsWith: "late:" } }, orderBy: [{ createdAt: desc }], take: 50) { id amount currencyCode status order { orderNumber } }
    refunds(where: { status: { in: ["processing", "unknown"] } }, orderBy: [{ createdAt: desc }], take: 50) { id amount currencyCode status order { id orderNumber } }
    authenticatedItem { ... on User { id role { canManageOrders canReadPayments } } }
    cashDrawers(orderBy: [{ openedAt: desc }], take: 10) { id label status openingFloatCents cashSalesCents cashRefundsCents expectedCents countedCents varianceCents varianceReason openedAt closedAt openedBy { id name } }
    managerApprovals(where: { status: { in: ["pending", "approved"] }, expiresAt: { gt: "${new Date().toISOString()}" } }, orderBy: [{ createdAt: desc }], take: 50) { id actionType targetId amount reason status expiresAt requestedBy { id name } }
  }`, { where, take: take + 1, page }).catch(() => null);
  if (!data) return <Page title="Box office"><p className="rounded-lg border p-6 text-sm text-muted-foreground">Box office could not load.</p></Page>;
  const desk = data.lateRefundDesk;
  const refundLink = (n: number) => '/dashboard/platform/box-office?' + new URLSearchParams({ q: q || '', take: String(take), refundPage: String(n) });
  const threshold = data.storeSettingsRecords?.[0]?.refundApprovalThresholdCents ?? 0;
  const approvals = data.managerApprovals;
  const levels = (data.events || []).flatMap((e: any) => (e.priceLevel_event || []).filter((l: any) => l.sections?.length).map((l: any) => ({ id: l.id, name: l.name, priceCents: l.priceCents, room: l.capacity - l.sold - l.held - l.productionHeld, eventId: e.id, eventTitle: e.title, reserved: l.sections.some((s: any) => s.kind !== 'ga') }))).filter((l: any) => l.room > 0);
  const hasMore = data.ticketOrders.length > take;
  const orders = data.ticketOrders.slice(0, take);
  const pending = approvals.filter((a: any) => a.status === 'pending');
  const me = data.authenticatedItem?.id;
  const myDrawer = (data.cashDrawers || []).find((d: any) => d.status === 'open' && d.openedBy?.id === me) || null;
  const canSeeReport = Boolean(data.authenticatedItem?.role?.canManageOrders || data.authenticatedItem?.role?.canReadPayments);
  const closedDrawers = (data.cashDrawers || []).filter((d: any) => d.status === 'closed').slice(0, 5);
  return (
    <Page title="Box office">
      <div className="grid gap-4 md:grid-cols-2 md:items-start"><CashDrawerPanel drawer={myDrawer ? { id: myDrawer.id, label: myDrawer.label, openingFloatCents: myDrawer.openingFloatCents, openedAt: myDrawer.openedAt } : null} /><DoorSalePanel levels={levels} /></div>
      {closedDrawers.length ? (
        <section className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-medium">Recent drawer close-outs</h2>{canSeeReport ? <Link className="inline-flex min-h-11 items-center text-sm underline" href="/dashboard/platform/box-office/drawers">Drawer report by date</Link> : null}</div>
          <Rows>{closedDrawers.map((d: any) => <Row key={d.id} title={`${d.label} · ${d.openedBy?.name || ''}`} status={d.varianceCents === 0 ? 'balanced' : d.varianceCents > 0 ? 'over' : 'short'} meta={`Float ${money(d.openingFloatCents)} + cash sales ${money(d.cashSalesCents)} − cash refunds ${money(d.cashRefundsCents)}${d.varianceReason ? ` · ${d.varianceReason}` : ''} · closed ${when(d.closedAt)}`} right={<>Counted {money(d.countedCents)} of {money(d.expectedCents)}{d.varianceCents ? ` · ${d.varianceCents > 0 ? '+' : '−'}${money(Math.abs(d.varianceCents))}` : ''}</>} />)}</Rows>
        </section>
      ) : null}
      {closedDrawers.length || !canSeeReport ? null : <Link className="inline-flex min-h-11 items-center text-sm underline" href="/dashboard/platform/box-office/drawers">Drawer report by date</Link>}
      <OrderSearch initial={q} />
      {desk && (desk.items.length || page > 1) ? (
        <section className="space-y-2"><h2 className="text-sm font-medium">Expired hold refunds</h2>
          <p className="text-sm">For failed refunds, ask finance to reconcile before issuing another refund.</p>
          <Rows>{desk.items.map((r: any) => <Row key={r.refundId || r.orderNumber} title={r.orderNumber || 'Cancelled order'} status={r.status}
            meta="No tickets issued" right={r.refundId ? <RetryRefund refundId={r.refundId} label="" /> : null} />)}</Rows>
          {page > 1 ? <Link href={refundLink(page - 1)} className="mr-4 underline">Previous refunds</Link> : null}
          {desk.more ? <Link href={refundLink(page + 1)} className="underline">More refunds</Link> : null}
        </section>
      ) : null}
      {data.failedLate?.length ? (
        <section className="space-y-2"><h2 className="text-sm font-medium">Failed refunds for expired holds</h2>
          <p className="text-sm">Ask finance to reconcile these charges with Stripe before issuing another refund.</p>
          <Rows>{data.failedLate.map((r: any) => <Row key={r.id} title={r.order?.orderNumber || 'Refund'} status={r.status} meta={money(r.amount, r.currencyCode)} />)}</Rows>
        </section>
      ) : null}
      {data.refunds?.length ? (
        <section className="space-y-2"><h2 className="text-sm font-medium">Refunds not confirmed by Stripe</h2>
          <Rows>{data.refunds.map((r: any) => <Row key={r.id} title={r.order?.orderNumber || 'Refund'} status={r.status} meta={money(r.amount, r.currencyCode)} right={<RetryRefund refundId={r.id} label="" />} />)}</Rows>
        </section>
      ) : null}
      {pending.length ? (
        <section className="space-y-2"><h2 className="text-sm font-medium">Approvals waiting</h2>
          <Rows>{pending.map((a: any) => <Row key={a.id} title={a.actionType === "insurance_override" ? "Open a rental without a valid certificate" : money(a.amount)} status="pending" meta={`${a.reason} · requested by ${a.requestedBy?.name || 'unknown'}`} right={<ApprovalActions approvalId={a.id} />} />)}</Rows>
        </section>
      ) : null}
      <Rows empty="No orders found.">
        {orders.map((o: any) => {
          const refundable = ['paid', 'partially_refunded'].includes(o.status) && o.payments?.length ? o.totalCents - o.refundedCents : 0;
          return <Row key={o.id} title={<Link className="inline-flex min-h-11 items-center underline underline-offset-4" href={`/dashboard/platform/orders/${o.id}`}>{o.orderNumber}</Link>} status={o.status}
            meta={<>{`${o.event?.title} · ${o.guestName} · ${o.guestEmail} · ${when(o.createdAt)}`}<RefundPanel orderId={o.id} cash={Boolean(o.payments?.[0]) && !o.payments[0].providerPaymentId} refundableCents={refundable} thresholdCents={threshold} approvals={approvals.filter((a: any) => a.targetId === o.id).map(({ id, actionType, targetId, amount, reason, status }: any) => ({ id, actionType, targetId, amount, reason, status }))} /></>}
            right={<>{o.ticket_order.length} {o.ticket_order.length === 1 ? 'ticket' : 'tickets'} · {money(o.totalCents)}{o.refundedCents ? ` · refunded ${money(o.refundedCents)}` : ''}</>} />;
        })}
      </Rows>
      <p className="text-sm text-muted-foreground">{q ? 'Matching orders' : 'Most recent orders'}: showing {orders.length}.{hasMore ? <> <Link className="underline" href={`/dashboard/platform/box-office?${q ? `q=${encodeURIComponent(q)}&` : ''}take=${take + 20}`}>Load 20 more</Link></> : null}</p>
    </Page>
  );
}
