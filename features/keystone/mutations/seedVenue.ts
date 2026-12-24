import { randomUUID } from 'node:crypto';
import { DEFAULT_STORE_LOGO_COLOR, DEFAULT_STORE_LOGO_ICON } from '../../platform/store-settings/lib/store-logo';
import { permissions, permissionRefusal, permissionNames } from '../access';
import { checkedClient, lockTransactionKey } from '../lib/transaction';
import { appendAuditEvent } from '../lib/audit';

const DAY = 86400000;
/** Wall-clock `hour` on the calendar day `days` from now in `timeZone`, returned as the UTC instant. */
function zoned(days: number, hour: number, timeZone: string) {
  const parts = (d: Date) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(d).map((p) => [p.type, Number(p.value)]));
  const offset = (instant: number) => { const p: any = parts(new Date(instant)); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - instant; };
  const day: any = parts(new Date(Date.now() + days * DAY));
  const wall = Date.UTC(day.year, day.month - 1, day.day, hour);
  let instant = wall - offset(wall);
  instant = wall - offset(instant);
  return new Date(instant);
}
const at = (days: number, hour = 20) => { const d = new Date(Date.now() + days * DAY); d.setUTCHours(hour, 0, 0, 0); return d; };

/** Onboarding setup. Each call is one ordered, rerunnable phase; records are matched by name. */
export default async function seedVenue(_: any, { section, data }: { section: string; data: any }, context: any) {
  if (!permissions.canManageOnboarding({ session: context.session })) throw new Error(permissionRefusal('canManageOnboarding'));
  const actor = context.session.itemId;
  return context.prisma.$transaction(async (raw: any) => {
    const tx = checkedClient(raw);
    await lockTransactionKey(tx, 'onboarding:venue');
    const one = async (model: string, where: any, create: any) => (await tx[model].findFirst({ where })) || tx[model].create({ data: create });
    if (section === 'settings') {
      // As in E-commerce onboarding: the store always gets a registry logo and hue; seed values win when present.
      const row = await one('storeSettings', {}, { name: data.name, currencyCode: data.currencyCode, refundApprovalThresholdCents: data.refundApprovalThresholdCents, logoIcon: data.logoIcon || DEFAULT_STORE_LOGO_ICON, logoColor: data.logoColor || DEFAULT_STORE_LOGO_COLOR });
      return { id: row.id };
    }
    if (section === 'role') {
      const flags = Object.fromEntries(permissionNames.map(n => [n, data.all ? true : (data.permissions || []).includes(n)]));
      const row = await one('role', { name: data.name }, { name: data.name, ...flags });
      return { id: row.id };
    }
    if (section === 'room') {
      const room = await one('room', { name: data.name }, { name: data.name, city: data.city, timezone: data.timezone, address: data.address, contact: data.contact, capacity: data.capacity, taxBps: data.taxBps, defaultFacilityFeeCents: data.defaultFacilityFeeCents, description: data.description || '', accessibilityNotes: data.accessibilityNotes || '', loadInNotes: data.loadInNotes || '' });
      await lockTransactionKey(tx, 'chart-create-room:' + room.id);
      const charts = await tx.seatingChart.findMany({ where: { roomId: room.id }, select: { name: true }, take: 10001 });
      if (charts.length > 10000) throw new Error('Room chart history requires review');
      if (charts.some((c: any) => c.name === data.chart.name)) return { id: room.id };
      if (charts.some((c: any) => c.name.trim().toLowerCase() === data.chart.name.trim().toLowerCase())) {
        throw new Error('Chart name conflicts with an existing layout');
      }
      const chart = await tx.seatingChart.create({ data: { roomId: room.id, name: data.chart.name, version: 1, status: 'draft' } });
      let sort = 0;
      for (const s of data.chart.sections) {
        const reserved = s.kind === 'reserved';
        const section = await tx.chartSection.create({ data: { chartId: chart.id, name: s.name, kind: s.kind, sort: sort++, capacity: reserved ? s.rows * s.seatsPerRow : s.capacity } });
        if (!reserved) continue;
        const seats: any[] = [];
        for (let r = 0; r < s.rows; r++) for (let n = 1; n <= s.seatsPerRow; n++) {
          const row = String.fromCharCode(65 + (r % 26)) + (r >= 26 ? String(Math.floor(r / 26)) : '');
          const killed = r === 0 && n === 1 && s.name === 'Orchestra';
          seats.push({ chartSectionId: section.id, row, number: String(n), label: `${s.name.slice(0, 4).toUpperCase()} ${row}-${n}`, x: n, y: r, accessible: n <= 2 && r === s.rows - 1, companion: n === 3 && r === s.rows - 1, obstructed: false, status: killed ? 'killed' : 'sellable' });
        }
        await tx.seat.createMany({ data: seats });
      }
      await tx.seatingChart.update({ where: { id: chart.id }, data: { status: 'published' } });
      return { id: room.id };
    }
    if (section === 'agency') { const row = await one('agency', { name: data.name }, { name: data.name, contacts: data.contacts }); return { id: row.id }; }
    if (section === 'artist') {
      const agency = await tx.agency.findFirst({ where: { name: data.agency } });
      const row = await one('artist', { name: data.name }, { name: data.name, genreTags: data.genreTags, agentName: data.agentName, agentEmail: data.agentEmail, agencyId: agency?.id });
      return { id: row.id };
    }
    if (section === 'promo') {
      const event = data.eventTitle ? await tx.event.findFirst({ where: { title: data.eventTitle } }) : null;
      const row = await one('promoCode', { code: data.code }, { code: data.code, discountType: data.discountType, value: data.value, maxUses: data.maxUses, status: 'active', eventId: event?.id });
      return { id: row.id };
    }
    if (section === 'provider') {
      const row = await one('paymentProvider', { code: data.code }, { name: data.name, code: data.code, isInstalled: true, createPaymentFunction: 'stripe', capturePaymentFunction: 'stripe', refundPaymentFunction: 'stripe', getPaymentStatusFunction: 'stripe', generatePaymentLinkFunction: 'stripe', handleWebhookFunction: 'stripe' });
      return { id: row.id };
    }
    if (section === 'event') return seedEvent(tx, data, actor);
    if (section === 'dateHold') {
      const room = await tx.room.findFirst({ where: { name: data.room } });
      const artist = await tx.artist.findFirst({ where: { name: data.artist } });
      const date = at(data.days, 0);
      const rankKey = `${room.id}:${date.toISOString().slice(0, 10)}:${data.rank}`;
      const existing = await tx.dateHold.findUnique({ where: { rankKey } });
      if (existing) return { id: existing.id };
      const event = data.confirmedTitle ? await tx.event.findFirst({ where: { title: data.confirmedTitle } }) : null;
      const row = await tx.dateHold.create({ data: { roomId: room.id, artistId: artist?.id, date, rank: data.rank, rankKey, status: event ? 'confirmed' : data.rank > 1 ? 'challenged' : 'held', expiresAt: at(14), eventId: event?.id } });
      return { id: row.id };
    }
    throw new Error('Unknown setup section');
  }, { isolationLevel: 'ReadCommitted', timeout: 120000 });
}

async function seedEvent(tx: any, e: any, actor: string) {
  const existing = await tx.event.findFirst({ where: { title: e.title } });
  if (existing) return { id: existing.id };
  // Setup defines inventory, never past operations. Leave existing records alone on retries.
  if (!Number.isInteger(e.showDays) || e.showDays < 0 || !['hold', 'announced', 'presale', 'on_sale', 'postponed'].includes(e.status)) {
    throw new Error('Setup requires upcoming events. Use the event workflow to record operations.');
  }
  const room = await tx.room.findFirst({ where: { name: e.room } });
  const chart = await tx.seatingChart.findFirst({ where: { roomId: room.id, name: e.chart }, include: { chartSection_chart: true } });
  const tz = room.timezone || 'America/Los_Angeles';
  const showAt = zoned(e.showDays, 20, tz);
  const event = await tx.event.create({ data: { title: e.title, roomId: room.id, seatingChartId: chart.id, bookedById: actor, doorsAt: zoned(e.showDays, 19, tz), showAt, curfewAt: zoned(e.showDays, 23, tz), ageRestriction: e.ageRestriction || 'all_ages', status: 'hold', announceAt: at(e.showDays - 60), onSaleAt: e.status === 'presale' ? at(7) : at(e.showDays - 55), presaleAt: e.presaleCode ? at(-3) : null, presaleCode: e.presaleCode || '', allowReentry: false, description: e.origin || '' } });
  const sectionByName = new Map<string, any>(chart.chartSection_chart.map((s: any) => [s.name, s]));
  const levels: any[] = [];
  for (const l of e.levels) {
    const level = await tx.priceLevel.create({ data: { eventId: event.id, name: l.name, priceCents: l.priceCents, feeCents: l.feeCents, facilityFeeCents: room.defaultFacilityFeeCents, capacity: l.capacity, status: 'active', perOrderLimit: 8, sections: { connect: l.sections.map((n: string) => ({ id: sectionByName.get(n).id })) } } });
    let sort = 0;
    for (const p of l.phases || []) await tx.priceLevelPhase.create({ data: { priceLevelId: level.id, name: p.name, priceCents: p.priceCents, quantity: p.quantity, sort: sort++, startsAt: at(-30) } });
    levels.push({ ...level, sectionNames: l.sections });
  }
  // Seat inventory is generated at publication, exactly as publishEvent does.
  if (e.status !== 'hold') {
    const rows: any[] = [];
    for (const level of levels) for (const name of level.sectionNames) {
      const section = sectionByName.get(name);
      if (section.kind !== 'reserved') continue;
      for (const seat of await tx.seat.findMany({ where: { chartSectionId: section.id }, orderBy: [{ y: 'asc' }, { x: 'asc' }] })) rows.push({ id: randomUUID(), eventId: event.id, seatId: seat.id, priceLevelId: level.id, eventSeatKey: `${event.id}:${seat.id}`, status: seat.status === 'killed' ? 'killed' : 'open' });
    }
    if (rows.length) await tx.seatInventory.createMany({ data: rows });
  }
  const headliner = await tx.artist.findFirst({ where: { name: e.artist } });
  const ea = await tx.eventArtist.create({ data: { eventId: event.id, artistId: headliner.id, billing: 'headliner', position: 1, setMinutes: 90, setTime: new Date(+showAt + 1800000) } });
  let position = 2;
  for (const name of e.support || []) { const a = await tx.artist.findFirst({ where: { name } }); await tx.eventArtist.create({ data: { eventId: event.id, artistId: a.id, billing: 'support', position: position++, setMinutes: 45, setTime: new Date(+showAt - 1800000) } }); }
  // Only draft terms belong in setup. Acceptance and payment require separate operator actions.
  const deal = e.deal || {};
  await tx.offer.create({ data: {
    eventId: event.id, artistId: headliner.id, eventArtistId: ea.id, version: 1, status: 'draft',
    depositDueAt: at(e.showDays - 30), dealType: deal.dealType, guaranteeCents: deal.guaranteeCents,
    percentageBps: deal.percentageBps, promoterProfitBps: deal.promoterProfitBps, expenseCapCents: deal.expenseCapCents,
    depositCents: deal.depositCents, merchSplitBps: deal.merchSplitBps, hardMerchSplitBps: deal.hardMerchSplitBps,
    breakevenBasis: deal.breakevenBasis, radiusClause: deal.radiusClause, hospitalityRiderCents: deal.hospitalityRiderCents,
    notes: deal.notes, currencyCode: deal.currencyCode,
  } });
  for (const x of e.expenses || []) await tx.eventExpense.create({ data: { eventId: event.id, category: x.category, budgetCents: x.budgetCents, actualCents: 0, isCapped: x.isCapped, vendor: x.vendor } });
  for (const h of e.productionHolds || []) {
    const level = levels.find(l => l.name === h.level);
    const hold = await tx.productionHold.create({ data: { eventId: event.id, priceLevelId: level.id, quantity: h.quantity, holdType: h.holdType, status: 'active', releaseAt: at(e.showDays - 7) } });
    const open = await tx.seatInventory.findMany({ where: { eventId: event.id, priceLevelId: level.id, status: 'open' }, orderBy: { id: 'asc' }, take: h.quantity });
    for (const s of open) await tx.seatInventory.update({ where: { id: s.id }, data: { status: 'reserved_hold', occupancyKey: `${event.id}:${s.seatId}` } });
    if (open.length) await tx.productionHold.update({ where: { id: hold.id }, data: { seats: { connect: open.map((s: any) => ({ id: s.id })) } } });
    await tx.priceLevel.update({ where: { id: level.id }, data: { productionHeld: { increment: h.quantity } } });
  }
  await tx.event.update({ where: { id: event.id }, data: { status: e.status, refundWindowEndsAt: e.status === 'postponed' ? at(30) : null } });
  await appendAuditEvent(tx, actor, { action: 'onboarding.event', targetList: 'Event', targetId: event.id, after: { status: e.status } });
  return { id: event.id };
}
