'use client';
import { assertFits, assertNewName, chartCapacity, copyPlan, fingerprint, gapProblem, nextVersion, publishProblems, sameSection, seatsToAdd, sellable, withoutSection, type Chart, type ChartRef, type Seat, type Section } from './chart-plan';
import { describeSection, isRevision, newSectionCommand, readSectionHold, restIsExact, reviewOf, SECTION_DOCUMENTS, sectionIsExact, sectionProof, sectionVariables, writeSectionHold, type SectionChange, type SectionCommand } from './section-command';

/** Stopped before sending: nothing is in doubt. `chart` is what is saved now. */
export class Refused extends Error { constructor(message: string, readonly chart?: Chart) { super(message); } }
/** The server proved this exact request was withdrawn and can never be saved. Nothing may continue from its review. */
export class Withdrawn extends Refused {}
/** A write was sent and its result is not proven. `check` only reads, and returns a chart only when the write can be tied to it. */
export class Unconfirmed extends Error { constructor(message: string, readonly check: () => Promise<Chart | null>) { super(message); } }

const BATCH = 100;
const ROLE = 'authenticatedItem { ... on User { id role { canAccessDashboard canManageRooms } } }';
const CHART = `id name version status room { id name capacity } chartSection_chart(orderBy: [{ sort: asc }, { id: asc }]) { id name kind capacity sort updatedAt seat_chartSection(orderBy: [{ y: asc }, { x: asc }, { id: asc }]) { id row number label x y accessible companion obstructed status } }`;

/** The shared client ignores HTTP status, so rooms use their own: a bad status, any error or missing data is a failure. */
async function post(query: string, variables: Record<string, unknown>): Promise<any> {
  const response = await fetch('/api/graphql', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  const body = await response.json();
  if (body?.errors?.length) throw new Error(body.errors[0]?.message || 'The server reported an error.');
  if (response.ok === false || !body?.data || body.errors) throw new Error('The server did not give a clear answer. Try again in a moment.');
  return body.data;
}

function assertManager(data: any) {
  const role = data?.authenticatedItem?.role;
  if (role?.canAccessDashboard !== true || role?.canManageRooms !== true) throw new Refused('Your role does not allow you to manage rooms.');
}

const filled = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const seatComplete = (x: any) => [x.row, x.number, x.label].every(filled) && [x.x, x.y].every(Number.isInteger) && [x.accessible, x.companion, x.obstructed].every((v) => typeof v === 'boolean') && ['sellable', 'killed'].includes(x.status);
const complete = (s: any) => filled(s.name) && ['ga', 'reserved'].includes(s.kind) && [s.capacity, s.sort].every(Number.isInteger) && isRevision(s.updatedAt) && s.seat_chartSection.every(seatComplete);

function toChart(data: any): Chart {
  const c = data.seatingChart, managerId = data.authenticatedItem?.id;
  if (!filled(managerId)) throw new Error('Your account could not be read. Sign in again, then reload the page.');
  if (!c?.id || !c.room?.id || !Array.isArray(c.chartSection_chart) || !c.chartSection_chart.every((s: any) => s?.id && Array.isArray(s.seat_chartSection) && s.seat_chartSection.every((x: any) => x?.id))) throw new Error('This chart could not be read. Reload the page.');
  return {
    managerId, id: c.id, name: c.name || '', version: c.version ?? 0, status: c.status || '',
    room: { id: c.room.id, name: c.room.name || '', capacity: c.room.capacity ?? 0 },
    sections: c.chartSection_chart.map((s: any): Section => ({
      id: s.id, name: s.name || '', kind: s.kind || '', capacity: s.capacity ?? 0, sort: s.sort ?? 0,
      revision: isRevision(s.updatedAt) ? s.updatedAt : '', ...(complete(s) ? {} : { gaps: true }),
      seats: s.seat_chartSection.map((x: any): Seat => ({ id: x.id, row: x.row || '', number: x.number || '', label: x.label || '', x: x.x ?? 0, y: x.y ?? 0, accessible: x.accessible === true, companion: x.companion === true, obstructed: x.obstructed === true, status: x.status || '' })),
    })),
  };
}

export async function loadChart(id: string): Promise<Chart> {
  const chart = toChart(await post(`query($id: ID!) { authenticatedItem { ... on User { id } } seatingChart(where: { id: $id }) { ${CHART} } }`, { id }));
  if (chart.id !== id) throw new Error('A different chart was returned. Reload the page.');
  return chart;
}

/** Before every edit: the same manager, their current role, and exactly the draft they were looking at. */
async function draftForWrite(seen: Chart): Promise<Chart> {
  const data = await post(`query($id: ID!) { ${ROLE} seatingChart(where: { id: $id }) { ${CHART} } }`, { id: seen.id });
  assertManager(data);
  const chart = toChart(data);
  if (chart.managerId !== seen.managerId) throw new Refused('A different manager is signed in now. Nothing was sent. The latest is shown now. Check it before you continue.', chart);
  if (chart.status !== 'draft') throw new Refused('This chart is no longer a draft. Copy it to a new version to change it.', chart);
  if (fingerprint(chart) !== fingerprint(seen)) throw new Refused('This chart or its room changed since you opened it. The latest is shown now. Check it, then submit again.', chart);
  return chart;
}

async function roomForWrite(roomId: string): Promise<{ id: string; managerId: unknown; charts: ChartRef[] }> {
  const data = await post(`query($id: ID!) { ${ROLE} room(where: { id: $id }) { id seatingChart_room { id name version status } } }`, { id: roomId });
  assertManager(data);
  if (data.room?.id !== roomId || !Array.isArray(data.room.seatingChart_room)) throw new Refused('This room could not be found. Reload the page.');
  return { id: data.room.id, managerId: data.authenticatedItem.id, charts: data.room.seatingChart_room.map((c: any) => ({ id: c.id, name: c.name || '', version: c.version ?? 0, status: c.status || '' })) };
}

/** Read only: the room's charts as saved now. */
export async function checkRoom(roomId: string): Promise<ChartRef[]> { return (await roomForWrite(roomId)).charts; }

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * Send once and never resend. Success needs a clean response with the expected IDs, then a readback of exactly those
 * records. Every other outcome is Unconfirmed: an error message never proves that nothing was saved.
 * Without that response, `check` proves nothing: matching data may be someone else's change, and this one may still land.
 */
async function settle<T>(query: string, variables: Record<string, unknown>, receipt: (data: any) => T | null, find: (proof: T) => Promise<Chart | null>): Promise<Chart> {
  let ids: T | null = null;
  let said = '';
  // The message is shown to the operator but never decides the outcome.
  try { ids = receipt(await post(query, variables)); } catch (e) { said = e instanceof Error ? ` Reported: “${e.message}”` : ''; }
  const proof = ids;
  const check = async () => proof ? find(proof) : null;
  if (!ids) throw new Unconfirmed('The change was sent, but no clear answer came back. It may or may not have been saved.' + said, check);
  let saved: Chart | null;
  try { saved = await find(ids); } catch { throw new Unconfirmed('The change was sent, but the saved chart could not be read back.', check); }
  if (!saved) throw new Unconfirmed('The change was sent, but the saved chart does not match it.', check);
  return saved;
}

/** Reads the same chart back as the same manager. */
async function readback(seen: Chart, test: (c: Chart) => boolean): Promise<Chart | null> {
  const c = await loadChart(seen.id);
  return c.managerId === seen.managerId && c.room.id === seen.room.id && c.name === seen.name && c.version === seen.version && test(c) ? c : null;
}
const holds = (seen: Chart, expected: Section) => readback(seen, (c) => c.status === 'draft' && sameSection(c.sections.find((s) => s.id === expected.id), expected));

/** Whether the exact stored record of a write is still this page's active hold. */
type Held = () => boolean;
/**
 * COMMITTED and FENCED settle one command for good. `chart` is what is saved now. `exact` says the section is its old
 * self plus only that change; `rest` says the other sections are as they were. Neither is ever assumed from the receipt.
 */
export type SectionOutcome = { state: 'COMMITTED'; chart: Chart; exact: boolean; rest: boolean } | { state: 'FENCED'; chart: Chart } | { state: 'UNKNOWN' };

/** Throws if the draft can't be read by the same manager with the same role, so the command stays unresolved. */
async function resolveSection(command: SectionCommand, receipt: unknown, held: Held): Promise<SectionOutcome> {
  const { review } = command;
  const proof = await sectionProof(receipt, command);
  if (proof.state === 'UNKNOWN' || !held()) return { state: 'UNKNOWN' };
  const data = await post(`query($id: ID!) { ${ROLE} seatingChart(where: { id: $id }) { ${CHART} } }`, { id: review.chartId });
  assertManager(data);
  const chart = toChart(data);
  if (chart.id !== review.chartId || chart.managerId !== review.managerId || chart.room.id !== review.roomId) throw new Error('The saved chart does not match this request.');
  const exact = proof.state === 'COMMITTED' && chart.status === 'draft' && await sectionIsExact(chart, command, proof);
  const rest = await restIsExact(chart, command);
  if (!held()) return { state: 'UNKNOWN' };
  return proof.state === 'FENCED' ? { state: 'FENCED', chart } : { state: 'COMMITTED', chart, exact, rest };
}

/** Reads only, using exactly the stored command. Asks nothing unless that record is still held. */
export async function sectionOutcome(command: SectionCommand, held: Held): Promise<SectionOutcome> {
  if (!held()) return { state: 'UNKNOWN' };
  return resolveSection(command, (await post(SECTION_DOCUMENTS[command.operation].check, sectionVariables(command))).draftSectionOutcome, held);
}

/** Permanently stops this command, even if it arrives late. If it was already saved, reports that instead. Sends nothing unless its record is still held. */
export async function withdrawSection(command: SectionCommand, held: Held): Promise<SectionOutcome> {
  if (!held()) return { state: 'UNKNOWN' };
  return resolveSection(command, (await post(SECTION_DOCUMENTS[command.operation].withdraw, sectionVariables(command))).fenceDraftSection, held);
}

/** One write against one reviewed section, stored in full before it is sent once. Only its own receipt settles it. */
async function writeSection(seen: Chart, section: Section, change: SectionChange, claim: Claim): Promise<Chart> {
  const command = await newSectionCommand(seen, section, change);
  const hold = writeSectionHold(command);
  // Never store or send a request that couldn't be looked up or withdrawn later.
  if (!readSectionHold(hold, seen.room.id)) throw new Refused('Nothing was sent. This change has details that can’t be saved safely. Reload the page and check the section.', seen);
  const held = claim(hold);
  let result: SectionOutcome = { state: 'UNKNOWN' };
  let said = '';
  try { result = await resolveSection(command, (await post(SECTION_DOCUMENTS[command.operation].send, sectionVariables(command)))[command.operation], held); }
  catch (e) { said = e instanceof Error ? ` Reported: “${e.message}”` : ''; }
  const what = describeSection(command);
  if (result.state === 'UNKNOWN') throw new Unconfirmed(`The request to ${what} was sent, but its result is not confirmed. It may or may not have been saved.${said}`, async () => {
    const now = await sectionOutcome(command, held);
    return now.state === 'COMMITTED' && now.exact ? now.chart : null;
  });
  if (result.state === 'FENCED') throw new Withdrawn(`The request to ${what} was withdrawn, so it was not saved and never will be. The latest is shown now.`, result.chart);
  if (!result.exact) throw new Refused(`The request to ${what} was saved, but the section has changed since. No more was sent. The latest is shown now. Check it before you continue.`, result.chart);
  return result.chart;
}

/** A confirmed write can't vouch for anyone else's change to the rest of the draft, so the work stops there. */
function assertRestUnchanged(before: Chart, now: Chart, sectionId: string) {
  if (withoutSection(before, sectionId) !== withoutSection(now, sectionId)) throw new Refused('Another part of this draft changed while this was being saved, so no more was sent. What was already saved stays. Check the latest before you continue.', now);
}

/** Exactly what the server binds to one creation. The same five values create it, read its outcome or withdraw it. */
export type DraftInput = { managerId: string; roomId: string; name: string; expectedVersion: number; intent: string };
/** `copyOf` is the source chart when the draft was created to be filled by a copy. */
export type DraftHold = { input: DraftInput; copyOf: string | null };
export type DraftOutcome = { state: 'COMMITTED'; chart: Chart } | { state: 'FENCED' } | { state: 'UNKNOWN' };
/** Durably records the next write in place of the caller's current hold, or throws `Refused` before it is sent. Returns whether that record is still held. */
export type Claim = (hold: string) => Held;

/** The server's version is a signed 32-bit integer. A larger one can't be sent, looked up or withdrawn. */
const MAX_VERSION = 2147483647;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DRAFT_FIELDS = ['managerId', 'roomId', 'name', 'expectedVersion', 'intent'] as const;

const writeDraftHold = ({ input: { managerId, roomId, name, expectedVersion, intent }, copyOf }: DraftHold) =>
  JSON.stringify({ kind: 'chart-draft', v: 1, input: { managerId, roomId, name, expectedVersion, intent }, copyOf });

/** Null for every other hold, including those from before receipts: they can't be looked up or withdrawn, so they stay paused. */
export function readDraftHold(hold: string | undefined, roomId: string): DraftHold | null {
  try {
    const { input, copyOf } = JSON.parse(hold || '');
    const valid = text(input.managerId) && input.roomId === roomId && text(input.name) && input.name === input.name.trim() &&
      Number.isSafeInteger(input.expectedVersion) && input.expectedVersion > 0 && text(input.intent) && UUID_V4.test(input.intent) && (copyOf === null || text(copyOf));
    return valid && writeDraftHold({ input, copyOf }) === hold ? { input, copyOf } : null;
  } catch { return null; }
}

/**
 * Anything incomplete, bound to other values, or whose stored record is no longer held is UNKNOWN.
 * Either final answer also needs a fresh read by the same manager, who must still be allowed to manage rooms. Otherwise this throws, so the creation stays unresolved.
 */
async function draftResult(receipt: any, input: DraftInput, held: Held): Promise<DraftOutcome> {
  if (!held() || !receipt || !DRAFT_FIELDS.every((f) => receipt[f] === input[f])) return { state: 'UNKNOWN' };
  if (receipt.outcome === 'FENCED' && receipt.chartId === null) {
    // The account or role may have changed since the server answered.
    const room = await roomForWrite(input.roomId);
    if (!held()) return { state: 'UNKNOWN' };
    if (room.managerId !== input.managerId) throw new Error('A different manager is signed in now.');
    return { state: 'FENCED' };
  }
  if (receipt.outcome !== 'COMMITTED' || !text(receipt.chartId) || !/^[A-Za-z0-9_-]+$/.test(receipt.chartId)) return { state: 'UNKNOWN' };
  // The receipt proves the creation. Room and version are immutable. A rename needs separate proof.
  const data = await post(`query($id: ID!) { ${ROLE} seatingChart(where: { id: $id }) { ${CHART} } }`, { id: receipt.chartId });
  if (!held()) return { state: 'UNKNOWN' };
  assertManager(data);
  const chart = toChart(data);
  if (chart.id !== receipt.chartId || chart.managerId !== input.managerId || chart.room.id !== input.roomId || chart.version !== input.expectedVersion) throw new Error('The saved chart does not match its receipt.');
  if (chart.name !== input.name) {
    const proof = await post('query($input: RoomChartDraftInput!, $chartId: ID!, $name: String!) { confirmDraftRename(input: $input, chartId: $chartId, name: $name) }', { input, chartId: chart.id, name: chart.name });
    if (!held() || proof.confirmDraftRename !== true) return { state: 'UNKNOWN' };
  }
  return { state: 'COMMITTED', chart };
}

/** Reads only. Asks nothing unless the stored record is still held. */
export async function draftOutcome(input: DraftInput, held: Held): Promise<DraftOutcome> {
  if (!held()) return { state: 'UNKNOWN' };
  return draftResult((await post('query($input: RoomChartDraftInput!) { roomChartDraftOutcome(input: $input) }', { input })).roomChartDraftOutcome, input, held);
}

/** Permanently stops this creation, even if it arrives late. If it already happened, returns the created chart instead. Sends nothing unless its record is still held. */
export async function withdrawDraft(input: DraftInput, held: Held): Promise<DraftOutcome> {
  if (!held()) return { state: 'UNKNOWN' };
  return draftResult((await post('mutation($input: RoomChartDraftInput!) { fenceRoomChartDraft(input: $input) }', { input })).fenceRoomChartDraft, input, held);
}

export async function createDraft(roomId: string, rawName: string, claim: Claim, copyOf: string | null = null, managerId?: string): Promise<Chart> {
  const name = rawName.trim();
  if (!name || name.length > 200) throw new Refused('Chart name: enter a name of up to 200 characters.');
  const room = await roomForWrite(roomId);
  if (!text(room.managerId)) throw new Refused('Your account could not be read. Reload the page.');
  if (managerId && room.managerId !== managerId) throw new Refused('A different manager is signed in now. Nothing was sent. Reload the page.');
  const expectedVersion = nextVersion(room.charts, name);
  // Refuse before a key exists or anything is stored: a hold for an unsendable request could never be released.
  if (!(expectedVersion <= MAX_VERSION)) throw new Refused(`Nothing was sent. “${name}” has no version numbers left in this room. Create a draft with a different name. You can copy sections into it.`);
  const input: DraftInput = { managerId: room.managerId, roomId, name, expectedVersion, intent: crypto.randomUUID() };
  const held = claim(writeDraftHold({ input, copyOf }));
  let result: DraftOutcome = { state: 'UNKNOWN' };
  let said = '';
  try { result = await draftResult((await post('mutation($input: RoomChartDraftInput!) { createRoomChartDraft(input: $input) }', { input })).createRoomChartDraft, input, held); }
  catch (e) { said = e instanceof Error ? ` Reported: “${e.message}”` : ''; }
  if (result.state === 'UNKNOWN') throw new Unconfirmed(`${name} v${input.expectedVersion} was sent, but its creation is not confirmed. It may or may not have been saved.${said}`, async () => {
    const now = await draftOutcome(input, held);
    return now.state === 'COMMITTED' ? now.chart : null;
  });
  if (result.state === 'FENCED') throw new Refused(`${name} v${input.expectedVersion} was not created, and this request can no longer create it. The room’s charts may have changed. Check them before you submit again.`);
  return result.chart;
}

async function sendSection(chart: Chart, s: { name: string; kind: string; capacity: number; sort: number }): Promise<{ chart: Chart; id: string }> {
  const before = new Set(chart.sections.map((x) => x.id));
  let id = '';
  const saved = await settle(
    'mutation($data: ChartSectionCreateInput!) { createChartSection(data: $data) { id updatedAt } }', { data: { ...s, chart: { connect: { id: chart.id } } } },
    ({ createChartSection: r }): { id: string; revision: string } | null => filled(r?.id) && !before.has(r.id) && isRevision(r.updatedAt) ? { id: r.id, revision: r.updatedAt } : null,
    (proof) => { id = proof.id; return holds(chart, { ...s, ...proof, seats: [] }); },
  );
  return { chart: saved, id };
}

export async function addSection(seen: Chart, input: { name: string; kind: 'ga' | 'reserved'; capacity: number }): Promise<Chart> {
  const chart = await draftForWrite(seen);
  const name = input.name.trim();
  assertNewName(chart, name);
  const capacity = input.kind === 'ga' ? input.capacity : 0;
  assertFits(chart, capacity);
  return (await sendSection(chart, { name, kind: input.kind, capacity, sort: chart.sections.reduce((m, s) => Math.max(m, s.sort), -1) + 1 })).chart;
}

/** General admission: name and capacity. Reserved: name only, and only before seats carry it on their labels. */
export async function editSection(seen: Chart, sectionId: string, input: { name: string; capacity: number }, claim: Claim): Promise<Chart> {
  const chart = await draftForWrite(seen);
  const section = chart.sections.find((s) => s.id === sectionId);
  if (!section) throw new Refused('That section is no longer in this chart.', chart);
  if (section.gaps) throw new Refused(gapProblem(section), chart);
  const name = input.name.trim();
  assertNewName(chart, name, sectionId);
  if (section.seats.length) throw new Refused('This section’s seats already carry its name.', chart);
  const capacity = section.kind === 'ga' ? input.capacity : section.capacity;
  if (section.kind === 'ga') assertFits(chart, capacity - section.capacity);
  return writeSection(chart, section, { edit: section.kind === 'ga' ? { name, capacity } : { name } }, claim);
}

const seatData = ({ id: _id, ...seat }: Seat) => seat;

/** The original being copied must still be exactly what was reviewed, for the same manager. */
async function assertSource(source: Chart) {
  const current = await loadChart(source.id);
  if (fingerprint(current) !== fingerprint(source)) throw new Refused('The chart you are copying changed, or a different manager is signed in. The latest is shown now. Check it, then submit again.', current);
}

/**
 * Saves only seats that are not there yet, in batches, stopping at the first batch that can't be confirmed.
 * Each batch has its own stored request and starts from exactly what the one before it confirmed. Anyone else's change, even a seat from this plan, stops it.
 */
export async function addSeats(seen: Chart, sectionId: string, planned: Seat[], onProgress: (c: Chart) => void, claim: Claim, from?: { chart: Chart; section: Section }): Promise<Chart> {
  let chart = await draftForWrite(seen);
  const start = chart.sections.find((s) => s.id === sectionId);
  if (start?.kind !== 'reserved') throw new Refused('Choose a reserved section for seats.', chart);
  if (start.gaps) throw new Refused(gapProblem(start), chart);
  let section: Section = start;
  // Seats already there must match the plan in every detail; this refuses before anything is sent.
  let left = seatsToAdd(section.seats, planned, section.name);
  assertFits(chart, left.filter((s) => s.status === 'sellable').length);
  while (left.length) {
    if (from) await assertSource(from.chart);
    const seats = left.slice(0, BATCH).map(seatData);
    const saved = await writeSection(chart, section, { batch: from ? { seats, source: reviewOf(from.chart, from.section) } : { seats } }, claim);
    onProgress(saved);
    assertRestUnchanged(chart, saved, sectionId);
    chart = saved;
    // The readback matched the receipt exactly, so this carries the confirmed revision and nothing newer.
    section = saved.sections.find((s) => s.id === sectionId)!;
    left = left.slice(BATCH);
  }
  return chart;
}

/** Copy chosen sections into a draft: a new version, or one an earlier copy left unfinished. */
export async function copySections(source: Chart, into: Chart | null, selected: string[], onProgress: (c: Chart) => void, claim: Claim): Promise<Chart> {
  await assertSource(source);
  const empty: Chart = { ...source, id: '', status: 'draft', sections: [] };
  // Check the whole plan before anything is created.
  let target = into ? await draftForWrite(into) : empty;
  if (target.room.id !== source.room.id || target.id === source.id) throw new Refused('Choose another draft in the same room.');
  if (target.managerId !== source.managerId) throw new Refused('A different manager is signed in now. Nothing was sent. Reload the page.');
  const { steps, added } = copyPlan(source, target, selected);
  assertFits(target, added);
  if (into && !steps.length) return target;
  if (!into) {
    target = await createDraft(source.room.id, source.name, claim, source.id, source.managerId);
    onProgress(target);
    if (target.name !== source.name || target.status !== 'draft' || target.sections.length) throw new Refused(`${target.name} v${target.version} was created, but someone has already changed it. Nothing was copied. Check it before you continue.`, target);
  }
  for (const step of steps) {
    let sectionId = step.targetId;
    if (!sectionId) {
      const s = step.source;
      await assertSource(source);
      const before = await draftForWrite(target);
      // Adding a section has no receipt, so it gets an opaque hold that no other write's receipt can release.
      claim(crypto.randomUUID());
      const made = await sendSection(before, { name: s.name, kind: s.kind, capacity: s.capacity, sort: s.sort });
      onProgress(made.chart);
      assertRestUnchanged(before, made.chart, made.id);
      target = made.chart;
      sectionId = made.id;
    }
    if (step.seats.length) target = await addSeats(target, sectionId, step.seats, onProgress, claim, { chart: source, section: step.source });
  }
  // Only an exact copy of every chosen section counts as complete.
  if (copyPlan(source, target, selected).steps.length) throw new Refused('The copy is not complete. Submit again to add what is missing.', target);
  return target;
}

/** What publishing must not change. It does set reserved capacity, which moves the revision on. */
const reviewed = (c: Chart) => JSON.stringify([c.name, c.version, c.sections.map(({ revision: _revision, gaps: _gaps, ...s }) => ({ ...s, capacity: s.kind === 'ga' ? s.capacity : 0 }))]);

/** The caller keeps one key per reviewed draft, so submitting it again replays rather than repeats. */
export async function publishDraft(seen: Chart, idempotencyKey: string): Promise<Chart> {
  const chart = await draftForWrite(seen);
  const problems = publishProblems(chart);
  if (problems.length) throw new Refused(problems.join(' '), chart);
  const capacity = chartCapacity(chart);
  return settle(
    'mutation Run($input: OperatorCommandInput!) { result: publishSeatingChart(input: $input) }', { input: { idempotencyKey, seatingChartId: chart.id } },
    ({ result }) => result?.id === chart.id && result.status === 'published' && result.capacity === capacity ? [chart.id] : null,
    // Each reserved section's capacity must now be its seats for sale; everything else must be exactly what was reviewed.
    () => readback(chart, (c) => c.status === 'published' && reviewed(c) === reviewed(chart) && c.sections.every((s) => s.capacity === sellable(s))),
  );
}
