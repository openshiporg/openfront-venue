import { GraphQLError } from 'graphql'

type Rule = { code: string; message: string; fields?: string[] }
const AMOUNT = 'VENUE_INVALID_AMOUNT'
const CURRENCY = { code: 'VENUE_INVALID_CURRENCY', message: 'Currency must be a three-letter code, such as USD.' }
const TIME = 'VENUE_INVALID_TIME_RANGE'

/** Database rules (migrations/*_venue_invariants and later migrations that add rules) and what a person should read when one refuses a write. */
export const CONSTRAINT_MESSAGES: Record<string, Rule> = {
  PriceLevel_counts_valid: { code: 'VENUE_CAPACITY_EXCEEDED', message: 'Sold, held and blocked tickets can’t exceed a price level’s capacity.' },
  PriceLevel_amounts_valid: { code: AMOUNT, message: 'Ticket price and fees can’t be negative, and an order must allow at least one ticket.' },
  PriceLevel_sale_window: { code: TIME, message: 'Ticket sales must end after they start.' },
  PriceLevel_currency_code: CURRENCY,
  PriceLevelPhase_counts_valid: { code: 'VENUE_CAPACITY_EXCEEDED', message: 'A phase can’t sell more than its quantity, and quantities and prices can’t be negative.' },
  PriceLevelPhase_currency_code: CURRENCY,
  ProductionHold_quantity_positive: { code: 'VENUE_INVALID_QUANTITY', message: 'A production hold must cover at least one ticket.' },
  InventoryHold_quantity_positive: { code: 'VENUE_INVALID_QUANTITY', message: 'A hold must cover at least one ticket.' },
  ChartSection_capacity_non_negative: { code: 'VENUE_INVALID_CAPACITY', message: 'Capacity can’t be negative.' },
  Event_time_order: { code: TIME, message: 'Doors must open before the show, curfew must fall after it, and announce, presale and on-sale must be in that order.' },
  PromoCode_window: { code: TIME, message: 'A promo must not end before it starts.' },
  Room_amounts_valid: { code: AMOUNT, message: 'Capacity and facility fees can’t be negative, and tax must be between 0% and 100%.' },
  Room_currency_code: CURRENCY,
  Room_timezone_valid: { code: 'VENUE_INVALID_TIMEZONE', message: 'That isn’t a recognised time zone (leave it blank to use UTC). Use a name such as America/Chicago.' },
  StoreSettings_amounts_valid: { code: AMOUNT, message: 'The refund approval threshold can’t be negative.' },
  StoreSettings_currency_code: CURRENCY,
  TicketOrder_amounts_balance: { code: AMOUNT, message: 'An order total must equal subtotal + fees + tax − discount, and a refund can’t exceed it.' },
  TicketOrder_currency_code: CURRENCY,
  TicketOrderLine_amounts_valid: { code: AMOUNT, message: 'Ticket quantities must be at least one and amounts can’t be negative.' },
  TicketOrderLine_currency_code: CURRENCY,
  Payment_amounts_valid: { code: AMOUNT, message: 'A payment must be positive, and refunds can’t exceed it.' },
  Payment_currency_code: CURRENCY,
  Refund_amount_positive: { code: AMOUNT, message: 'A refund must be a positive amount.' },
  Refund_currency_code: CURRENCY,
  Refund_within_payment: { code: 'VENUE_REFUND_EXCEEDS_PAYMENT', message: 'Refunds can’t exceed what was paid, and must be in the payment’s currency.' },
  PromoCode_value_valid: { code: AMOUNT, message: 'A promo value can’t be negative, and a percentage can’t pass 100%.' },
  PromoCode_uses_valid: { code: 'VENUE_PROMO_LIMIT', message: 'A promo can’t be used more times than its limit allows.' },
  PromoRedemption_amount_non_negative: { code: AMOUNT, message: 'A promo discount can’t be negative.' },
  CashDrawer_amounts_valid: { code: AMOUNT, message: 'Drawer amounts can’t be negative.' },
  CashDrawer_currency_code: CURRENCY,
  Offer_terms_valid: { code: 'VENUE_INVALID_TERMS', message: 'Deal amounts can’t be negative, and percentages and splits must be between 0% and 100%.' },
  Offer_currency_code: CURRENCY,
  EventExpense_amounts_valid: { code: AMOUNT, message: 'Expense amounts can’t be negative.' },
  EventExpense_currency_code: CURRENCY,
  MerchSales_amounts_valid: { code: AMOUNT, message: 'Merch amounts can’t be negative, and splits must be between 0% and 100%.' },
  MerchSales_currency_code: CURRENCY,
  BarSales_amounts_valid: { code: AMOUNT, message: 'Bar sales can’t be negative, and the promoter share must be between 0% and 100%.' },
  BarSales_currency_code: CURRENCY,
  Settlement_amounts_valid: { code: AMOUNT, message: 'Settlement amounts and the balance due can’t be negative.' },
  Settlement_currency_code: CURRENCY,
  SettlementLine_currency_code: CURRENCY,
  ArtistPayment_amount_positive: { code: AMOUNT, message: 'An artist payment must be a positive amount.' },
  ArtistPayment_currency_code: CURRENCY,
  Settlement_event_version_key: { code: 'VENUE_DUPLICATE_SETTLEMENT_VERSION', message: 'That settlement version already exists. Reload and try again.', fields: ['event', 'version'] },
  Offer_event_artist_version_key: { code: 'VENUE_DUPLICATE_OFFER_VERSION', message: 'That offer version already exists. Reload and try again.', fields: ['artist', 'event', 'version'] },
  Offer_one_draft_per_event_artist: { code: 'VENUE_DUPLICATE_DRAFT', message: 'This artist already has a draft offer for this event.', fields: ['artist', 'event'] },
  EventArtist_event_artist_key: { code: 'VENUE_DUPLICATE_BILLING', message: 'That artist is already on this bill.', fields: ['artist', 'event'] },
  EventArtist_event_position_key: { code: 'VENUE_DUPLICATE_BILLING', message: 'Another act already holds that place on the bill. Reload and try again.', fields: ['event', 'position'] },
  MerchSales_event_key: { code: 'VENUE_DUPLICATE_SALES_SHEET', message: 'Merch sales are already recorded for this event.', fields: ['event'] },
  BarSales_event_key: { code: 'VENUE_DUPLICATE_SALES_SHEET', message: 'Bar sales are already recorded for this event.', fields: ['event'] },
  ScanEvent_one_admission_per_ticket: { code: 'VENUE_DUPLICATE_ADMISSION', message: 'That ticket has already been admitted.', fields: ['ticket'] },
  Seat_chartSection_row_number_key: { code: 'VENUE_DUPLICATE_SEAT', message: 'That seat already exists in this section.', fields: ['chartSection', 'row', 'number'] },
  Agency_name_key: { code: 'VENUE_DUPLICATE_NAME', message: 'An agency with that name already exists.', fields: ['name'] },
  DateHold_one_confirmed_per_day: { code: 'VENUE_DATE_TAKEN', message: 'That room already has a confirmed booking on this date.', fields: ['date'] },
  venue_inquiry_status: { code: 'VENUE_INVALID_STATUS', message: 'That inquiry status is not recognised.' },
  venue_inquiry_kind: { code: 'VENUE_INVALID_STATUS', message: 'An inquiry is for a show or a private event.' },
  venue_datehold_kind: { code: 'VENUE_INVALID_STATUS', message: 'A hold is for a show, a rental, a private event or the house.' },
  venue_deal_status: { code: 'VENUE_INVALID_STATUS', message: 'That venue deal status is not recognised.' },
  venue_deal_type: { code: 'VENUE_INVALID_DEAL', message: 'The deal type, rent, co-pro or bar terms are not recognised.' },
  venue_deal_amounts: { code: 'VENUE_INVALID_AMOUNT', message: 'Deal amounts must be 0 or more and percentages between 0% and 100%.' },
  venue_deal_sent_has_terms: { code: 'VENUE_INVALID_DEAL', message: 'A sent deal must keep the terms the promoter was shown.' },
  venue_deal_accepted_by: { code: 'VENUE_INVALID_DEAL', message: 'An accepted deal needs the name of the person who accepted it.' },
  VenueDeal_event_version_key: { code: 'VENUE_DUPLICATE_VERSION', message: 'That deal version already exists; reload and revise the latest.' },
  VenueDeal_one_live_per_event: { code: 'VENUE_DEAL_EXISTS', message: 'This event already has a live venue deal; revise it.' },
  venue_promoter_payment_valid: { code: 'VENUE_INVALID_AMOUNT', message: 'A promoter payment needs an amount above zero; a payout goes out and a deposit or balance comes in.' },
  venue_deal_bar_tier_method: { code: 'VENUE_INVALID_TERMS', message: 'A bar split pays by bracket or on all net bar.' },
  venue_document_valid: { code: 'VENUE_INVALID_FILE', message: 'Files can be at most 10 MB.' },
  venue_event_issuer: { code: 'VENUE_INVALID_ISSUER', message: 'A connected seller needs its connection and event; another seller needs a name.' },
  venue_scan_valid: { code: 'VENUE_INVALID_SCAN', message: 'A scan from a connected seller is admitted only when the seller admitted it.' },
  ScanEvent_one_admission_per_external_ticket: { code: 'VENUE_ALREADY_ADMITTED', message: 'That outside ticket was already admitted.' },
  venue_connection_valid: { code: 'VENUE_INVALID_CONNECTION', message: 'That connection is not in a valid state.' },
  venue_external_ticket_valid: { code: 'VENUE_INVALID_TICKET', message: 'An outside ticket is valid, checked in or void.' },
  ExternalTicket_event_barcodeHash_key: { code: 'VENUE_DUPLICATE_BARCODE', message: 'That barcode is already imported for this event.' },
  venue_external_batch_counts: { code: 'VENUE_INVALID_IMPORT', message: 'An import needs a seller name.' },
  venue_guest_list_valid: { code: 'VENUE_INVALID_GUEST', message: 'A guest-list entry needs a name, 0 to 20 plus-ones, and admits at most one per place.' },
  SecretBox_key_key: { code: 'VENUE_DUPLICATE_SECRET', message: 'That secret is already stored.' },
  venue_secret_box_valid: { code: 'VENUE_INVALID_SECRET', message: 'A stored secret is incomplete.' },
  venue_bar_net: { code: 'VENUE_INVALID_AMOUNT', message: 'Bar net must equal gross less comps, voids and tax, and none may be negative.' },
  VenueDeal_publicTokenHash_key: { code: 'VENUE_RETRY', message: 'That link could not be issued. Send the deal again.' },
  PromoterPayment_idempotencyKey_key: { code: 'VENUE_DUPLICATE_PAYMENT', message: 'That payment is already recorded.' },
  BarSales_report_key: { code: 'VENUE_DUPLICATE_REPORT', message: 'That POS report is already attached to another night.' },
  venue_settlement_party: { code: 'VENUE_INVALID_STATUS', message: 'A settlement is for the artist or the promoter.' },
  Room_name_city_key: { code: 'VENUE_DUPLICATE_NAME', message: 'A room with that name already exists in that city.', fields: ['city', 'name'] },
  EventAdvance_event_key: { code: 'VENUE_DUPLICATE', message: 'This night already has a day sheet.' },
  EventAdvance_publicTokenHash_key: { code: 'VENUE_DUPLICATE', message: 'That advance link is already in use. Send it again.' },
  venue_advance_valid: { code: 'VENUE_INVALID_ADVANCE', message: 'A day sheet needs a known status, a revision of 1 or more, a link once sent, a typed name to confirm, counts of 0 or more and a merch commission from 0% to 100%.' },
  venue_schedule_item_valid: { code: 'VENUE_INVALID_SCHEDULE', message: 'A running-order line needs a known kind and must not end before it starts.' },
  venue_shift_valid: { code: 'VENUE_INVALID_SHIFT', message: 'A shift must end after it starts, at a rate of 0 or more, and clock out after clocking in.' },
  venue_staff_valid: { code: 'VENUE_INVALID_STAFF', message: 'A staff member needs a name and an hourly rate of 0 or more.' },
  venue_certificate_valid: { code: 'VENUE_INVALID_CERTIFICATE', message: 'A certificate needs a promoter or vendor, an insurer, a limit above zero and must end on or after it starts.' },
  venue_approval_action: { code: 'VENUE_INVALID_APPROVAL', message: 'An approval is for a refund or an insurance override.' },
  venue_staffing_settings: { code: 'VENUE_INVALID_SETTINGS', message: 'Staffing rules must be 1 or more and the insurance limit 0 or more.' },
}

type ErrorLink = {
  message?: unknown; meta?: { target?: unknown }; code?: unknown; originalError?: unknown; cause?: unknown
  // Keystone returns uncoded Prisma failures (CHECK and trigger violations) as "Prisma error" with the text here.
  extensions?: { debug?: { message?: unknown }; prisma?: { meta?: unknown } }
} | null | undefined

function chain(error: unknown) {
  const out: ErrorLink[] = []
  let current = error as ErrorLink
  for (let depth = 0; current && depth < 6; depth++) { out.push(current); current = (current.originalError ?? current.cause) as ErrorLink }
  return out
}

/** The readable, coded refusal for a known constraint violation anywhere in the error's cause chain, or null. */
export function constraintRefusal(error: unknown): { code: string; message: string } | null {
  for (const link of chain(error)) {
    const text = [
      link?.message, typeof link?.meta === 'object' ? JSON.stringify(link.meta) : '',
      link?.extensions?.debug?.message ?? '', link?.extensions?.prisma?.meta ? JSON.stringify(link.extensions.prisma.meta) : '',
    ].join(' ')
    for (const [name, rule] of Object.entries(CONSTRAINT_MESSAGES)) if (text.includes(name)) return rule
    // Prisma sometimes reports a unique violation by its fields instead of the index name.
    const listed = /Unique constraint failed on the fields: \((.*?)\)(?:\s|$)/.exec(String(link?.message || ''))?.[1]?.match(/`([^`]+)`/g)?.map(field => field.slice(1, -1))
    // Raw SQL writes surface Postgres's own detail instead: Key (event, artist)=(…) already exists.
    const keyed = /Key \((.*?)\)=\(.*\) already exists/.exec(text)?.[1]?.split(',').map(field => field.trim().replace(/^"|"$/g, ''))
    const unwrap = (field: unknown) => String(field).replace(/^lower\((.*)\)$/, '$1')
    const fields = (link?.code === 'P2002' && Array.isArray(link?.meta?.target) ? link.meta.target : listed ?? keyed)?.map(unwrap)
    if (fields?.length) {
      const target = [...fields].map(String).sort().join(',')
      const matches = Object.values(CONSTRAINT_MESSAGES).filter(rule => rule.fields && [...rule.fields].sort().join(',') === target)
      if (matches.length === 1) return matches[0]
      // Prisma names fields, not the index: when two rules share a field list, do not guess which one refused.
      if (matches.length > 1) return { code: 'VENUE_DUPLICATE_RECORD', message: 'That record already exists. Reload and check before adding it again.' }
    }
  }
  return null
}

export function constraintGraphQLError(error: GraphQLError, refusal: { code: string; message: string }): GraphQLError {
  return new GraphQLError(refusal.message, { nodes: error.nodes, source: error.source, positions: error.positions, path: error.path, extensions: { code: refusal.code } })
}
