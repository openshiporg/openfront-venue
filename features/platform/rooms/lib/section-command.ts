import { sameSeat, withoutSection, type Chart, type Seat, type Section } from './chart-plan';

/** Section recovery protocol v1: one immutable record per edit or seat batch, and the proof that settles it. No network here. */
export type SectionReview = { managerId: string; roomId: string; chartId: string; sectionId: string; revision: string; name: string; kind: string; capacity: number; sort: number };
type Place = Omit<Seat, 'id'>;
export type SectionChange = { edit: { name: string; capacity?: number } } | { batch: { seats: Place[]; source?: SectionReview } };
type Operation = 'editDraftSection' | 'appendDraftSeats';
/** What the draft held before this write: its seat IDs, and digests of those seats and of everything outside the section. */
type Baseline = { chart: string; ids: string[]; seats: string; rest: string };
export type SectionCommand = { operation: Operation; intent: string; review: SectionReview; change: SectionChange; baseline: Baseline };
export type SectionProof = { state: 'COMMITTED'; revision: string; ids: string[] } | { state: 'FENCED' } | { state: 'UNKNOWN' };

const INTENT = /^section-v1:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const RECEIPT_KEYS = ['outcome', 'intent', 'operation', 'managerId', 'roomId', 'chartId', 'sectionId', 'previousRevision', 'fingerprint', 'revision', 'ids'];
const filled = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v);
/** The server's canonical UTC timestamp to the millisecond, kept as the exact string. */
export const isRevision = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, x]) => [k, canonical(x)]))
  : v;

async function sha256(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('This browser can’t check saved changes securely. Open this site over HTTPS in a current browser.');
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const digest = (value: unknown) => sha256(JSON.stringify(canonical(value)));
const seatsDigest = (seats: Seat[]) => digest([...seats].sort((a, b) => String(a.id) < String(b.id) ? -1 : 1));

export const reviewOf = (c: Chart, s: Section): SectionReview => ({ managerId: c.managerId, roomId: c.room.id, chartId: c.id, sectionId: s.id, revision: s.revision, name: s.name, kind: s.kind, capacity: s.capacity, sort: s.sort });

const pickReview = (r: SectionReview): SectionReview => ({ managerId: r.managerId, roomId: r.roomId, chartId: r.chartId, sectionId: r.sectionId, revision: r.revision, name: r.name, kind: r.kind, capacity: r.capacity, sort: r.sort });
const pickSeat = (s: Place): Place => ({ row: s.row, number: s.number, label: s.label, x: s.x, y: s.y, accessible: s.accessible, companion: s.companion, obstructed: s.obstructed, status: s.status });
const pickChange = (c: SectionChange): SectionChange => 'batch' in c
  ? { batch: { seats: c.batch.seats.map(pickSeat), ...(c.batch.source ? { source: pickReview(c.batch.source) } : {}) } }
  : { edit: { name: c.edit.name, ...(c.edit.capacity === undefined ? {} : { capacity: c.edit.capacity }) } };

/** One fresh intent for one reviewed change. It is never reused for a different change or sent twice. */
export async function newSectionCommand(seen: Chart, section: Section, change: SectionChange): Promise<SectionCommand> {
  const baseline = { chart: `${seen.name} v${seen.version}`, ids: section.seats.map((s) => String(s.id)), seats: await seatsDigest(section.seats), rest: await sha256(withoutSection(seen, section.id)) };
  return { operation: 'batch' in change ? 'appendDraftSeats' : 'editDraftSection', intent: `section-v1:${crypto.randomUUID()}`, review: reviewOf(seen, section), change: pickChange(change), baseline };
}

export const writeSectionHold = ({ operation, intent, review, change, baseline: b }: SectionCommand) =>
  JSON.stringify({ kind: 'chart-section', v: 1, operation, intent, review: pickReview(review), ...pickChange(change), baseline: { chart: b.chart, ids: b.ids, seats: b.seats, rest: b.rest } });

const validReview = (r: any, roomId: string) => [r.managerId, r.chartId, r.sectionId, r.name].every(filled) && r.roomId === roomId && isRevision(r.revision) && ['ga', 'reserved'].includes(r.kind) && [r.capacity, r.sort].every(Number.isInteger);
const validSeat = (s: any) => [s.row, s.number, s.label].every(filled) && [s.x, s.y].every(Number.isInteger) && [s.accessible, s.companion, s.obstructed].every((v) => typeof v === 'boolean') && ['sellable', 'killed'].includes(s.status);

/** Null for anything but an exact v1 record, including every older opaque hold. Those can't be looked up or withdrawn. */
export function readSectionHold(hold: string | undefined, roomId: string): SectionCommand | null {
  try {
    const { operation, intent, review, edit, batch, baseline } = JSON.parse(hold || '');
    if (Boolean(edit) === Boolean(batch) || operation !== (batch ? 'appendDraftSeats' : 'editDraftSection') || !INTENT.test(intent) || !validReview(review, roomId)) return null;
    if (batch) {
      if (review.kind !== 'reserved' || batch.seats.length < 1 || batch.seats.length > 100 || !batch.seats.every(validSeat)) return null;
      if (batch.source && (!validReview(batch.source, roomId) || batch.source.managerId !== review.managerId)) return null;
    } else if (!filled(edit.name) || edit.name !== edit.name.trim() || (review.kind === 'ga' ? !(Number.isSafeInteger(edit.capacity) && edit.capacity > 0) : edit.capacity !== undefined)) return null;
    if (!filled(baseline.chart) || !baseline.ids.every(isId) || !DIGEST.test(baseline.seats) || !DIGEST.test(baseline.rest)) return null;
    const command: SectionCommand = { operation, intent, review, change: batch ? { batch } : { edit }, baseline };
    // Rebuilding it must give back the same text, so nothing unknown is carried or dropped.
    return writeSectionHold(command) === hold ? command : null;
  } catch { return null; }
}

/** The same variables send this command, look it up or withdraw it. */
export const sectionVariables = ({ intent, review, change }: SectionCommand) => ({ intent, review, ...change });

const EDIT_ARGS = ['$intent: String!, $review: DraftSectionReview!, $edit: DraftSectionEdit!', 'intent: $intent, review: $review, edit: $edit'];
const BATCH_ARGS = ['$intent: String!, $review: DraftSectionReview!, $batch: DraftSeatBatch!', 'intent: $intent, review: $review, batch: $batch'];
const documentsFor = (operation: Operation, [declared, passed]: string[]) => ({
  send: `mutation Send(${declared}) { ${operation}(${passed}) }`,
  check: `query Check(${declared}) { draftSectionOutcome(${passed}) }`,
  withdraw: `mutation Withdraw(${declared}) { fenceDraftSection(${passed}) }`,
});
export const SECTION_DOCUMENTS = { editDraftSection: documentsFor('editDraftSection', EDIT_ARGS), appendDraftSeats: documentsFor('appendDraftSeats', BATCH_ARGS) };

/** Anything incomplete, unexpected or bound to another command is UNKNOWN. */
export async function sectionProof(receipt: any, command: SectionCommand): Promise<SectionProof> {
  const unknown: SectionProof = { state: 'UNKNOWN' };
  const { operation, intent, review, change, baseline } = command;
  if (!receipt || typeof receipt !== 'object' || Object.keys(receipt).length !== RECEIPT_KEYS.length || !RECEIPT_KEYS.every((k) => Object.hasOwn(receipt, k))) return unknown;
  const expected = { intent, operation, managerId: review.managerId, roomId: review.roomId, chartId: review.chartId, sectionId: review.sectionId, previousRevision: review.revision };
  if (!Object.entries(expected).every(([k, v]) => receipt[k] === v) || !Array.isArray(receipt.ids)) return unknown;
  if (receipt.fingerprint !== await digest({ intent, operation, review, ...change })) return unknown;
  const { outcome, revision, ids } = receipt;
  if (outcome === 'FENCED') return revision === null && !ids.length ? { state: 'FENCED' } : unknown;
  const count = 'batch' in change ? change.batch.seats.length : 0;
  const before = new Set(baseline.ids);
  const exact = outcome === 'COMMITTED' && isRevision(revision) && Date.parse(revision) > Date.parse(review.revision) &&
    ids.length === count && new Set(ids).size === count && ids.every((id: unknown) => isId(id) && !before.has(id));
  return exact ? { state: 'COMMITTED', revision, ids } : unknown;
}

/** True only when the section is its old self plus exactly this change. The receipt alone never proves what is there now. */
export async function sectionIsExact(chart: Chart, { review, change, baseline }: SectionCommand, proof: { revision: string; ids: string[] }): Promise<boolean> {
  const now = chart.sections.find((s) => s.id === review.sectionId);
  const { name, capacity } = 'edit' in change ? { capacity: review.capacity, ...change.edit } : review;
  if (!now || now.gaps || now.name !== name || now.capacity !== capacity || now.kind !== review.kind || now.sort !== review.sort || now.revision !== proof.revision) return false;
  const seats = 'batch' in change ? change.batch.seats : [];
  const byId = new Map(now.seats.map((s) => [s.id, s]));
  if (now.seats.length !== baseline.ids.length + seats.length || byId.size !== now.seats.length) return false;
  if (!seats.every((s, i) => { const at = byId.get(proof.ids[i]); return Boolean(at && sameSeat(at, s)); })) return false;
  const added = new Set(proof.ids);
  return await seatsDigest(now.seats.filter((s) => !added.has(String(s.id)))) === baseline.seats;
}

/** Whether the chart, its room and its other sections are still what they were before this write. */
export const restIsExact = async (chart: Chart, { review, baseline }: SectionCommand) => await sha256(withoutSection(chart, review.sectionId)) === baseline.rest;

/** For the operator, such as “add 100 seats to Balcony in Seated v2”. */
export function describeSection({ review, change, baseline }: SectionCommand): string {
  if ('batch' in change) return `add ${change.batch.seats.length} ${change.batch.seats.length === 1 ? 'seat' : 'seats'} to ${review.name} in ${baseline.chart}`;
  const { name, capacity } = change.edit;
  return `change ${review.name} in ${baseline.chart} to ${name}${capacity === undefined ? '' : `, ${capacity} places`}`;
}
