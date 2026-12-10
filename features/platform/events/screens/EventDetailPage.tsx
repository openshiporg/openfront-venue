import Link from 'next/link';
import { notFound } from 'next/navigation';
import { gql } from '../../lib/gql';
import { roleFlags } from '../../lib/guard';
import { grossReaders } from '@/features/keystone/access';
import { money, when, label } from '../../lib/format';
import { EventActions } from '../components/EventActions';
import { IssuerPicker, ExternalImport, VoidExternal, GuestListEditor, RemoveGuest } from '../components/TicketSources';
import { PriceLevelEditor, PhaseEditor, LevelStatusActions } from '../components/PricingEditors';
import { ExpenseEditor, MerchEditor, DepositEditor } from '../components/SettlementInputs';
import { ActionButton } from '../../components/ActionButton';
import { OfferEditor } from '../../deals/components/OfferEditor';
import { OfferActions } from '../../deals/components/OfferActions';
import { Page, Row, Rows, Stat, StatusLabel } from '../../components/ui-bits';
import { AdvanceEditor, SendAdvance, RiderUpload, ShiftEditor, ShiftActions, ExpectedAttendance, InsuranceOverride } from '../components/OperationsEditors';
import { cn } from '@/lib/utils';

const TABS = ['overview', 'tickets', 'advance', 'staffing', 'billing', 'pricing', 'seating', 'orders', 'expenses', 'settlement'];
const PRICING_OPEN = ['hold', 'announced', 'presale', 'on_sale', 'sold_out', 'postponed', 'doors'];
const OFFER_FIELDS = 'id status version dealType guaranteeCents percentageBps promoterProfitBps expenseCapCents merchSplitBps hardMerchSplitBps hospitalityRiderCents depositCents depositDueAt radiusClause breakevenBasis notes acceptedTerms artist { id name }';
const SEAT_COLOR: Record<string, string> = { open: 'bg-emerald-500', held: 'bg-amber-500', sold: 'bg-zinc-800 dark:bg-zinc-200', killed: 'bg-red-500', comp: 'bg-sky-500', reserved_hold: 'bg-violet-500' };

export async function EventDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { id } = await params; const { tab = 'overview' } = await searchParams;
  if (!TABS.includes(tab)) notFound();
  // Each action shows only to a role its command accepts; values a role cannot read are not shown at all.
  const can = await roleFlags(...new Set(['canManageEvents', 'canManageDeals', 'canManageSettlements', 'canManageAdvance', 'canManageStaff', 'canReadStaff', 'canManageInsurance', 'canApproveAdjustments', 'canScanTickets', ...grossReaders]));
  const seesGross = grossReaders.some((p) => can[p]);
  const data = await gql(`query($id: ID!) { event(where: { id: $id }) {
    id title status showAt doorsAt curfewAt ageRestriction onSaleAt description sold held kills open ${seesGross ? 'gross' : ''} room { name city timezone } seatingChart { name version chartSection_chart(orderBy: [{ sort: asc }]) { id name kind capacity } }
    eventArtist_event(orderBy: [{ position: asc }]) { id billing position setMinutes artist { name } }
    offer_event(orderBy: [{ version: desc }]) { ${OFFER_FIELDS} }
    priceLevel_event(orderBy: [{ priceCents: desc }]) { id name status priceCents feeCents facilityFeeCents perOrderLimit capacity sold held productionHeld sections { id name } priceLevelPhase_priceLevel(orderBy: [{ sort: asc }]) { id name priceCents quantity sold sort startsAt } }
    eventExpense_event(orderBy: [{ createdAt: asc }]) { id category budgetCents actualCents isCapped vendor notes }
    merchSales_event { id softGrossCents hardGrossCents sellerFeeCents venueShareCents countIn countOut }
    settlement_event(orderBy: [{ version: desc }]) { id version status artistTotalCents balanceDueArtistCents artistPayment_settlement { id kind amountCents status method reference } }
  } }`, { id });
  const e = data.event; if (!e) notFound();
  const artists = tab === 'billing' ? (await gql(`query { artists(orderBy: [{ name: asc }], take: 500) { id name } }`)).artists.map((a: any) => ({ value: a.id, label: a.name })) : [];
  const sections = e.seatingChart?.chartSection_chart || [];
  const pricingOpen = PRICING_OPEN.includes(e.status);
  const frozen = e.settlement_event.some((s: any) => ['signed_promoter', 'signed_artist', 'final'].includes(s.status));
  const inputsOpen = !frozen && !['cancelled', 'settled'].includes(e.status);
  const deposits = e.settlement_event.flatMap((s: any) => s.artistPayment_settlement).filter((p: any) => p.kind === 'deposit');
  const depositPaid = deposits.filter((p: any) => p.status === 'paid').reduce((n: number, p: any) => n + p.amountCents, 0);
  const liveDeal = e.offer_event.filter((o: any) => ['accepted', 'contracted'].includes(o.status));
  const depositAgreed = liveDeal.reduce((n: number, o: any) => n + (o.acceptedTerms?.depositCents || 0), 0);
  const merch = e.merchSales_event[0];
  const totals = e.eventExpense_event.reduce((t: any, x: any) => ({ budget: t.budget + x.budgetCents, actual: t.actual + x.actualCents, capped: t.capped + (x.isCapped ? x.actualCents : 0) }), { budget: 0, actual: 0, capped: 0 });
  const orders = tab === 'orders' ? (await gql(`query($id: ID!) { ticketOrders(where: { hiddenAt: { equals: null }, event: { id: { equals: $id } } }, orderBy: [{ createdAt: desc }], take: 100) { id orderNumber status totalCents guestName } }`, { id })).ticketOrders : [];
  const seats = tab === 'seating' ? (await gql(`query($id: ID!) { seatInventories(where: { event: { id: { equals: $id } } }, take: 2000, orderBy: [{ id: asc }]) { id status seat { label row chartSection { name } } } }`, { id })).seatInventories : [];
  // The tickets tab: who sells, total issued from every seller (D15), outside barcodes and the guest list.
  const sources = tab === 'tickets' ? await gql(`query($id: ID!) { event(where: { id: $id }) { issuer externalSellerName externalUrl externalEventTitle connection { id siblingName status } }
    issued: eventIssued(eventId: $id)
    batches: externalTicketBatches(where: { event: { id: { equals: $id } } }, orderBy: [{ importedAt: desc }], take: 20) { id sellerName filename importedAt rowCount addedCount skippedCount voidedCount }
    outside: externalTickets(where: { event: { id: { equals: $id } } }, orderBy: [{ holderName: asc }], take: 200) { id holderName ticketType barcodeLast4 status voidReason }
    outsideCount: externalTicketsCount(where: { event: { id: { equals: $id } } })
    guests: guestListEntries(where: { event: { id: { equals: $id } }, status: { not: { equals: "removed" } } }, orderBy: [{ name: asc }], take: 500) { id name plusOnes admittedCount addedFor note status }
    connections: channelConnections(where: { status: { equals: "connected" } }) { id kind siblingName issuer status } }`, { id }).catch(() => null) : null;
  const advReader = can.canManageAdvance || can.canManageEvents || can.canScanTickets || can.canManageStaff;
  const fileReader = ['canManageEvents', 'canManageVenueDeals', 'canManageSettlements', 'canManageAdvance', 'canManageInsurance', 'canApproveAdjustments'].some((p) => can[p]);
  const insuranceReader = ['canManageInsurance', 'canManageEvents', 'canScanTickets', 'canManageVenueDeals', 'canApproveAdjustments'].some((p) => can[p]);
  // Advance tab (W5): the day sheet, its running order and riders. Staffing tab (W9, D14): shifts and the check. The overview shows both checks and the insurance gate (D13).
  const ops = ['overview', 'advance', 'staffing'].includes(tab) ? await gql(`query($id: ID!) {
    ${advReader ? `adv: eventAdvances(where: { event: { id: { equals: $id } } }, take: 1) { id status revision securityCount credentials guestListAllowance merchLocation merchSeller merchCommissionBps settlementContact settlementMethod houseRules notes sentAt confirmedByName confirmedAt confirmedRevision }` : ''}
    ${advReader && tab === 'advance' ? 'schedule: scheduleItems(where: { event: { id: { equals: $id } } }, orderBy: [{ startsAt: asc }], take: 60) { id kind label startsAt endsAt artist { id name } }' : ''}
    ${fileReader && tab === 'advance' ? 'riders: documents(where: { event: { id: { equals: $id } }, kind: { equals: "rider" } }, orderBy: [{ createdAt: asc }], take: 20) { id title filename sizeBytes }' : ''}
    ${(can.canManageStaff || can.canReadStaff || can.canManageEvents) ? 'staffing: staffingCheck(eventId: $id)' : ''}
    ${insuranceReader ? 'insurance: insuranceCheck(eventId: $id)' : ''}
    ${tab === 'staffing' && (can.canManageStaff || can.canReadStaff) ? `shifts: shifts(where: { event: { id: { equals: $id } } }, orderBy: [{ startsAt: asc }], take: 200) { id role status startsAt endsAt rateCents clockIn clockOut billableToDeal staffMember { id name crowdManagerCertifiedUntil } }
    people: staffMembers(where: { active: { equals: true } }, orderBy: [{ name: asc }], take: 300) { id name roles hourlyRateCents }` : ''}
    ev: event(where: { id: $id }) { expectedAttendance }
  }`, { id }) : null;
  const advArtists = tab === 'advance' ? (await gql(`query($id: ID!) { eventArtists(where: { event: { id: { equals: $id } } }, orderBy: [{ position: asc }], take: 50) { artist { id name } } }`, { id })).eventArtists.map((x: any) => ({ value: x.artist?.id, label: x.artist?.name })).filter((x: any) => x.value) : [];
  const zone = e.room?.timezone || 'UTC';
  const adv = ops?.adv?.[0] || null;
  const staffing = ops?.staffing || null;
  const insurance = ops?.insurance || null;
  const bySection: Record<string, any[]> = {};
  for (const s of seats) (bySection[s.seat?.chartSection?.name || 'Seats'] ||= []).push(s);
  const base = `/dashboard/platform/events/${id}`;
  return (
    <Page title={e.title} crumbs={[{ label: 'Events', href: '/platform/events' }]} action={can.canManageEvents ? <EventActions eventId={e.id} status={e.status} /> : null}>
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"><StatusLabel status={e.status} /><span>{e.room?.name}, {e.room?.city}</span><span>{when(e.showAt, e.room?.timezone)}</span></div>
      <div className="w-full max-w-full overflow-x-auto"><div className="inline-flex gap-1 rounded-lg bg-muted p-1">
        {TABS.map((t) => <Link key={t} href={`${base}?tab=${t}`} className={cn('whitespace-nowrap rounded-md px-3 py-1.5 text-sm capitalize', tab === t ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground')}>{t}</Link>)}
      </div></div>
      {tab === 'overview' && <div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><Stat name="Sold" value={e.sold} /><Stat name="Held" value={e.held} /><Stat name="Open" value={e.open} />{seesGross ? <Stat name="Gross" value={money(e.gross)} /> : null}
        <Stat name="Doors" value={when(e.doorsAt, e.room?.timezone)} /><Stat name="Curfew" value={when(e.curfewAt, e.room?.timezone)} /><Stat name="Age" value={label(e.ageRestriction)} /><Stat name="Chart" value={e.seatingChart ? `${e.seatingChart.name} v${e.seatingChart.version}` : ''} />
        <Stat name="Advance" value={adv ? `${label(adv.status)} r${adv.revision}` : 'not started'} />
        {staffing ? <Stat name="Crowd managers" value={`${staffing.crowdManagers.scheduled} of ${staffing.crowdManagers.required}`} /> : null}
        <Stat name="Insurance" value={insurance ? (!insurance.required ? 'not required' : insurance.ok ? 'valid on the day' : 'missing') : ''} /></div>}
      {tab === 'overview' && insurance?.required && !insurance.ok && <section className="space-y-2 rounded-lg border border-amber-500/50 p-4">
        <h2 className="text-sm font-medium">This rental cannot open doors yet</h2>
        <p className="text-sm text-muted-foreground">{insurance.gaps.join('; ')}. File a certificate under <Link className="underline" href="/dashboard/platform/insurance">Insurance</Link>{can.canManageEvents ? ', or ask a manager to approve opening without one.' : '.'}</p>
        {can.canManageEvents && ['on_sale', 'sold_out'].includes(e.status) ? <InsuranceOverride eventId={e.id} approval={insurance.override || null} /> : null}
      </section>}
      {tab === 'overview' && staffing && !staffing.ok && <p className="rounded-lg border border-amber-500/50 p-3 text-sm">Staffing: {staffing.problems.join('; ')}.</p>}
      {tab === 'advance' && ops && <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <StatusLabel status={adv?.status || 'draft'} />
          <span>{adv ? `Revision ${adv.revision}` : 'Not started'}</span>
          {adv?.status === 'confirmed' ? <span>Confirmed by {adv.confirmedByName} on {String(adv.confirmedAt).slice(0, 10)}</span> : adv?.confirmedRevision ? <span className="text-muted-foreground">Revision {adv.confirmedRevision} was confirmed; changed since</span> : null}
          <a className="underline" href={`/api/events/${e.id}/day-sheet?format=pdf`}>Export day sheet (PDF)</a>
          <a className="underline" href={`/api/events/${e.id}/day-sheet?format=csv`}>CSV</a>
        </div>
        {can.canManageAdvance && adv ? <SendAdvance eventId={e.id} sent={adv.status !== 'draft'} /> : null}
        <AdvanceEditor eventId={e.id} zone={zone} advance={adv} schedule={ops.schedule || []} artists={advArtists} disabled={!can.canManageAdvance || ['completed', 'settling', 'settled', 'cancelled'].includes(e.status)} />
        <section className="space-y-2"><h2 className="text-sm font-medium">Riders</h2>
          <Rows empty="No riders attached.">{(ops.riders || []).map((d: any) => <Row key={d.id} title={<a className="underline" href={`/api/documents/${d.id}`}>{d.title}</a>} meta={d.filename} />)}</Rows>
          {can.canManageAdvance ? <RiderUpload eventId={e.id} /> : null}
        </section>
      </div>}
      {tab === 'staffing' && ops && <div className="space-y-4">
        {staffing ? <section className="space-y-2 rounded-lg border p-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><Stat name="Expected" value={`${staffing.expected} (${staffing.basis})`} /><Stat name="Crowd managers" value={`${staffing.crowdManagers.scheduled} of ${staffing.crowdManagers.required}`} /><Stat name="Issued" value={staffing.issued} /><Stat name="Rule" value={`1 from ${staffing.rules.assemblyThreshold}, 1 per ${staffing.rules.crowdManagerRatio}`} /></div>
          {staffing.problems.length ? <ul className="list-disc pl-5 text-sm">{staffing.problems.map((p: string) => <li key={p}>{p}</li>)}</ul> : <p className="text-sm">Staffing check passes.</p>}
          {can.canManageStaff || can.canManageEvents ? <ExpectedAttendance eventId={e.id} value={ops.ev?.expectedAttendance ?? null} /> : null}
        </section> : null}
        <div className="flex flex-wrap gap-3 text-sm"><a className="underline" href={`/api/shifts/hours?eventId=${e.id}&from=${String(e.showAt || '').slice(0, 10) && new Date(+new Date(e.showAt) - 2 * 86400000).toISOString().slice(0, 10)}&to=${e.showAt ? new Date(+new Date(e.showAt) + 2 * 86400000).toISOString().slice(0, 10) : ''}`}>Export hours (CSV)</a><Link className="underline" href="/dashboard/platform/staff">Staff</Link></div>
        {ops.shifts ? <Rows empty="No shifts on this night.">{ops.shifts.map((s: any) => <Row key={s.id} title={`${s.staffMember?.name || 'Unknown'} · ${label(s.role)}`} status={s.status} meta={`${when(s.startsAt, zone)} to ${when(s.endsAt, zone)}${s.clockIn ? ` · in ${when(s.clockIn, zone)}` : ''}${s.clockOut ? ` · out ${when(s.clockOut, zone)}` : ''} · ${money(s.rateCents)}/h${s.billableToDeal ? '' : ' · not billed'}`} right={can.canManageStaff ? <ShiftActions shift={s} zone={zone} /> : null} />)}</Rows> : <p className="text-sm text-muted-foreground">Shifts are visible to staff managers.</p>}
        {can.canManageStaff && ops.people && e.status !== 'cancelled' ? <ShiftEditor eventId={e.id} zone={zone} people={ops.people} defaultStart={e.doorsAt ? new Date(+new Date(e.doorsAt) - 3600000).toISOString() : e.showAt} defaultEnd={e.curfewAt || (e.showAt ? new Date(+new Date(e.showAt) + 4 * 3600000).toISOString() : '')} /> : null}
      </div>}
      {tab === 'tickets' && sources && <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-6"><Stat name="Sold here" value={sources.issued.ownSold} /><Stat name="Comps" value={sources.issued.comps} /><Stat name="Connected seller" value={sources.issued.connectedSold} /><Stat name="Imported" value={sources.issued.imported} /><Stat name="Guest list" value={sources.issued.guestList} /><Stat name="Issued / capacity" value={`${sources.issued.total} / ${sources.issued.capacity || '–'}`} /></div>
        {sources.issued.over ? <p role="alert" className="rounded-lg border-2 border-amber-600 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">Issued is {sources.issued.overBy} over the capacity of this configuration. Every seller’s tickets count against the same room.</p> : null}
        {!sources.issued.fresh ? <p className="text-sm text-muted-foreground">{sources.issued.message}</p> : null}
        <p className="text-sm">Sold by <span className="font-medium">{sources.event.issuer === 'own' ? 'our box office' : sources.event.externalSellerName}</span>{sources.event.externalEventTitle ? ` as “${sources.event.externalEventTitle}”` : ''}{sources.event.externalUrl ? <> · <a className="underline" href={sources.event.externalUrl} target="_blank" rel="noreferrer">their page</a></> : null}{sources.event.connection && sources.event.connection.status !== 'connected' ? ' · connection needs reconnecting' : ''}</p>
        {can.canManageEvents && !['completed', 'settling', 'settled', 'cancelled'].includes(e.status) ? <IssuerPicker eventId={e.id} issuer={sources.event.issuer} connections={sources.connections} /> : null}
        {can.canManageEvents && !['settled', 'cancelled'].includes(e.status) ? <ExternalImport eventId={e.id} sellerName={sources.event.issuer === 'other' ? sources.event.externalSellerName : ''} /> : null}
        {sources.batches.length ? <Rows>{sources.batches.map((b: any) => <Row key={b.id} title={`${b.sellerName} · ${b.filename || 'import'}`} meta={`${b.rowCount} rows · ${b.addedCount} added · ${b.skippedCount} skipped · ${b.voidedCount} voided`} right={when(b.importedAt, e.room?.timezone)} />)}</Rows> : null}
        {sources.outside.length ? <><h2 className="text-sm font-medium">Outside tickets ({sources.outsideCount})</h2><Rows>{sources.outside.map((t: any) => <Row key={t.id} title={t.holderName || `…${t.barcodeLast4}`} status={t.status === 'checked_in' ? 'confirmed' : t.status} meta={[t.ticketType, `…${t.barcodeLast4}`, t.voidReason].filter(Boolean).join(' · ')} right={can.canManageEvents && t.status === 'valid' ? <VoidExternal id={t.id} /> : null} />)}</Rows></> : null}
        <h2 className="text-sm font-medium">Guest list</h2>
        {can.canManageEvents && !['completed', 'settling', 'settled', 'cancelled'].includes(e.status) ? <GuestListEditor eventId={e.id} /> : null}
        <Rows empty="Nobody on the guest list.">{sources.guests.map((g: any) => <Row key={g.id} title={`${g.name}${g.plusOnes ? ` +${g.plusOnes}` : ''}`} status={g.status === 'checked_in' ? 'confirmed' : g.status} meta={[label(g.addedFor), g.note, `${g.admittedCount} of ${1 + g.plusOnes} in`].filter(Boolean).join(' · ')} right={can.canManageEvents && g.admittedCount === 0 ? <RemoveGuest id={g.id} /> : null} />)}</Rows>
      </div>}
      {tab === 'billing' && <div className="space-y-4">
        <Rows empty="No billing.">{e.eventArtist_event.map((a: any) => <Row key={a.id} title={a.artist.name} meta={`${label(a.billing)} · ${a.setMinutes || 0} min`} right={`#${a.position}`} />)}</Rows>
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-medium">Offers</h2>{can.canManageDeals && !['completed', 'settling', 'settled', 'cancelled'].includes(e.status) ? <OfferEditor eventId={e.id} artists={artists} /> : null}</div>
        <Rows empty="No offers.">{e.offer_event.map((o: any) => <Row key={o.id} title={`${o.artist?.name} · v${o.version}`} status={o.status} meta={<div className="space-y-2"><div>{label(o.dealType)} · guarantee {money(o.guaranteeCents)}{o.percentageBps ? ` · ${o.percentageBps / 100}%` : ''} · cap {money(o.expenseCapCents)} · deposit {money(o.depositCents)}</div>
          <div className="flex flex-wrap items-start gap-2">{can.canManageDeals ? <OfferActions offerId={o.id} status={o.status} /> : null}{can.canManageDeals && ['draft', 'sent', 'accepted', 'declined'].includes(o.status) && !frozen ? <OfferEditor offer={o} /> : null}</div></div>} />)}</Rows>
      </div>}
      {tab === 'pricing' && <div className="space-y-4">
        {pricingOpen && can.canManageEvents ? <PriceLevelEditor eventId={e.id} sections={sections} /> : !pricingOpen ? <p className="text-sm text-muted-foreground">Pricing is closed for a {label(e.status)} event.</p> : null}
        <Rows empty="No price levels.">{e.priceLevel_event.map((l: any) => <Row key={l.id} title={l.name} status={l.status} meta={<div className="space-y-2">
          <div>{l.sections.map((s: any) => s.name).join(', ') || 'No sections'} · limit {l.perOrderLimit} per order</div>
          {l.priceLevelPhase_priceLevel.length ? <div className="divide-y rounded-md border">{l.priceLevelPhase_priceLevel.map((p: any) => <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"><span>{p.name} · {money(p.priceCents)} · {p.sold}/{p.quantity} sold</span>{pricingOpen && can.canManageEvents && l.status !== 'closed' ? <PhaseEditor levelId={l.id} phase={p} nextSort={p.sort} /> : null}</div>)}</div> : <div>Single price</div>}
          {pricingOpen && can.canManageEvents && l.status !== 'closed' ? <div className="flex flex-wrap items-start gap-2"><PriceLevelEditor eventId={e.id} sections={sections} level={l} /><PhaseEditor levelId={l.id} nextSort={(l.priceLevelPhase_priceLevel.at(-1)?.sort ?? -1) + 1} /><LevelStatusActions levelId={l.id} status={l.status} /></div> : null}
        </div>} right={<>{money(l.priceCents)} + {money(l.feeCents)} fee{l.facilityFeeCents ? ` + ${money(l.facilityFeeCents)} facility` : ''} · {l.sold} sold · {l.held} held · {l.productionHeld} blocked · cap {l.capacity}</>} />)}</Rows>
      </div>}
      {tab === 'seating' && (seats.length ? <div className="space-y-4">{Object.entries(bySection).map(([name, list]) => <div key={name} className="space-y-2"><h2 className="text-sm font-medium">{name}</h2><div className="flex flex-wrap gap-1">{list.map((s) => <span key={s.id} title={`${s.seat?.label} · ${s.status}`} className={cn('size-3 rounded-sm', SEAT_COLOR[s.status])} />)}</div></div>)}
        <div className="flex flex-wrap gap-3 text-sm text-muted-foreground">{Object.keys(SEAT_COLOR).map((k) => <span key={k} className="inline-flex items-center gap-1.5"><span className={cn('size-3 rounded-sm', SEAT_COLOR[k])} />{label(k)}</span>)}</div></div> : <p className="rounded-lg border p-6 text-sm text-muted-foreground">General admission or unpublished: no seat grid.</p>)}
      {tab === 'orders' && <Rows empty="No orders.">{orders.map((o: any) => <Row key={o.id} href="/dashboard/platform/box-office" title={o.orderNumber} status={o.status} meta={o.guestName} right={money(o.totalCents)} />)}</Rows>}
      {tab === 'expenses' && <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><Stat name="Budget" value={money(totals.budget)} /><Stat name="Actual" value={money(totals.actual)} /><Stat name="Variance" value={money(totals.budget - totals.actual)} /><Stat name="Capped actual" value={money(totals.capped)} /></div>
        {inputsOpen && can.canManageSettlements ? <ExpenseEditor eventId={e.id} /> : inputsOpen ? null : <p className="text-sm text-muted-foreground">{frozen ? 'Settlement is signed; correct it with an approved adjustment.' : `Expenses are closed for a ${label(e.status)} event.`}</p>}
        <Rows empty="No expenses.">{e.eventExpense_event.map((x: any) => <Row key={x.id} title={label(x.category)} meta={<div className="space-y-2"><div>{[x.vendor, x.isCapped ? 'capped' : 'uncapped', x.notes].filter(Boolean).join(' · ')}</div>{inputsOpen && can.canManageSettlements ? <ExpenseEditor eventId={e.id} expense={x} /> : null}</div>} right={<>{money(x.actualCents)} of {money(x.budgetCents)}{x.budgetCents && x.actualCents > x.budgetCents ? ` · over ${money(x.actualCents - x.budgetCents)}` : ''}</>} />)}</Rows>
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-medium">Merch</h2>{inputsOpen && can.canManageSettlements && liveDeal.length ? <MerchEditor eventId={e.id} current={merch} /> : null}</div>
        {merch ? <div className="space-y-2 rounded-lg border p-4 text-sm"><div className="flex flex-wrap justify-between gap-2"><span>Soft {money(merch.softGrossCents)} · hard {money(merch.hardGrossCents)}{merch.sellerFeeCents ? ` · seller fee ${money(merch.sellerFeeCents)}` : ''}</span><span className="font-medium tabular-nums">Venue share {money(merch.venueShareCents)}</span></div>
          {merch.countIn ? <div className="divide-y rounded-md border">{Object.keys(merch.countIn).map((k) => <div key={k} className="flex flex-wrap justify-between gap-2 px-3 py-2"><span>{k}</span><span className="tabular-nums text-muted-foreground">in {merch.countIn[k]} · out {merch.countOut?.[k] ?? 0} · sold {merch.countIn[k] - (merch.countOut?.[k] ?? 0)}</span></div>)}</div> : null}</div>
          : <p className="rounded-lg border p-6 text-sm text-muted-foreground">{liveDeal.length ? 'No merch recorded.' : 'Merch needs an accepted deal for the venue split.'}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-medium">Artist deposits</h2>{inputsOpen && can.canManageSettlements && depositAgreed > depositPaid ? <DepositEditor eventId={e.id} leftCents={depositAgreed - depositPaid} /> : null}</div>
        <p className="text-sm text-muted-foreground">{money(depositPaid)} paid of {money(depositAgreed)} agreed.</p>
        <Rows empty="No deposits recorded.">{deposits.map((p: any) => <Row key={p.id} title={`${({ wire: 'Wire', ach: 'ACH', check: 'Check', cash: 'Cash' } as Record<string, string>)[p.method] || label(p.method)} ${p.reference}`} status={p.status} right={money(p.amountCents)} />)}</Rows>
      </div>}
      {tab === 'settlement' && can.canManageSettlements && ['completed', 'settling'].includes(e.status) && !frozen ? <ActionButton command="computeSettlement" variant="default" input={{ eventId: e.id }}>{e.settlement_event.length ? 'Recompute settlement' : 'Compute settlement'}</ActionButton> : null}
      {tab === 'settlement' && <Rows empty={can.canManageSettlements ? 'No settlement yet.' : 'Settlements are visible to settlement managers.'}>{e.settlement_event.map((s: any) => <Row key={s.id} href={`/dashboard/platform/settlements/${s.id}`} title={`Version ${s.version}`} status={s.status} right={<>{money(s.artistTotalCents)} artist · {money(s.balanceDueArtistCents)} due</>} />)}</Rows>}
    </Page>
  );
}
