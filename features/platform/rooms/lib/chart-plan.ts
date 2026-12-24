/** Pure seating-chart rules: seat generation, capacity, publish checks and copy planning. No I/O. */
export type Seat = { id?: string; row: string; number: string; label: string; x: number; y: number; accessible: boolean; companion: boolean; obstructed: boolean; status: string };
/**
 * `revision` is the server's exact timestamp for this section; every edit and seat batch moves it on.
 * `gaps` marks saved details that are missing or unusable. They are shown as blanks, but never written from.
 */
export type Section = { id: string; name: string; kind: string; capacity: number; sort: number; revision: string; gaps?: boolean; seats: Seat[] };
/** `managerId` is who was signed in when this was read. A review belongs to that person. */
export type Chart = { managerId: string; id: string; name: string; version: number; status: string; room: { id: string; name: string; capacity: number }; sections: Section[] };
export type ChartRef = { id: string; name: string; version: number; status: string };
export type RowPlan = { rows: string; first: string; perRow: string; step: string; accessible: string; companion: string; obstructed: string; killed: string };

export const MAX_SEATS_PER_SAVE = 1000;

export function wholeNumber(text: string, name: string, max = 1_000_000): number {
  const t = text.trim();
  const n = Number(t);
  if (!/^\d+$/.test(t) || n < 1 || n > max) throw new Error(`${name}: enter a whole number from 1 to ${max}.`);
  return n;
}

const toIndex = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const toLetters = (index: number) => {
  let n = index, s = '';
  while (n > 0) { n -= 1; s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26); }
  return s;
};

/** "A-H, J, AA-CC" or "1-12". Letters may be skipped, as many houses skip I and O. */
export function parseRows(text: string): string[] {
  const out: string[] = [];
  const valid = (s: string) => /^([A-Z]{1,3}|[1-9]\d{0,2})$/.test(s);
  for (const part of text.toUpperCase().split(',').map((s) => s.trim()).filter(Boolean)) {
    const ends = part.split('-').map((s) => s.trim());
    if (ends.length > 2 || !ends.every(valid)) throw new Error(`Rows: “${part}” is not a row or a range such as A-H.`);
    if (ends.length === 1) { out.push(ends[0]); continue; }
    const digits = /^\d/.test(ends[0]);
    if (digits !== /^\d/.test(ends[1])) throw new Error(`Rows: “${part}” mixes letters and numbers.`);
    const [a, b] = ends.map((s) => digits ? Number(s) : toIndex(s));
    if (b < a || b - a >= 200) throw new Error(`Rows: “${part}” must run forward and cover at most 200 rows.`);
    for (let i = a; i <= b; i++) out.push(digits ? String(i) : toLetters(i));
  }
  if (!out.length) throw new Error('Rows: enter at least one row.');
  if (new Set(out).size !== out.length) throw new Error('Rows: a row is listed twice.');
  return out;
}

const seatKey = (s: { row: string; number: string }) => JSON.stringify([s.row, s.number]);

/** Build the exact seats to save. Refuses anything that collides with seats already in the section. */
export function generateSeats(plan: RowPlan, section: Section): Seat[] {
  if (section.gaps) throw new Error(gapProblem(section));
  const rows = parseRows(plan.rows);
  const first = wholeNumber(plan.first, 'First seat number', 9999);
  const perRow = wholeNumber(plan.perRow, 'Seats per row', 500);
  const step = plan.step === '2' ? 2 : 1;
  if (rows.length * perRow > MAX_SEATS_PER_SAVE) throw new Error(`Add at most ${MAX_SEATS_PER_SAVE} seats at a time.`);
  let nextY = section.seats.reduce((m, s) => Math.max(m, s.y), -1) + 1;
  const seats: Seat[] = [];
  for (const row of rows) {
    const y = section.seats.find((s) => s.row === row)?.y ?? nextY++;
    for (let i = 0; i < perRow; i++) {
      const n = first + i * step;
      seats.push({ row, number: String(n), label: `${section.name.trim()} ${row}-${n}`, x: n, y, accessible: false, companion: false, obstructed: false, status: 'sellable' });
    }
  }
  const byToken = new Map(seats.map((s) => [`${s.row}-${s.number}`, s]));
  const mark = (text: string, name: string, apply: (s: Seat) => void) => {
    for (const token of text.toUpperCase().split(/[\s,]+/).filter(Boolean)) {
      const seat = byToken.get(token);
      if (!seat) throw new Error(`${name}: ${token} is not one of these new seats. Use row-seat, such as A-1.`);
      apply(seat);
    }
  };
  mark(plan.accessible, 'Accessible seats', (s) => { s.accessible = true; });
  mark(plan.companion, 'Companion seats', (s) => { s.companion = true; });
  mark(plan.obstructed, 'Obstructed view', (s) => { s.obstructed = true; });
  mark(plan.killed, 'Not for sale', (s) => { s.status = 'killed'; });
  const keys = new Set(section.seats.map(seatKey));
  const labels = new Set(section.seats.map((s) => s.label.trim()));
  const clash = seats.find((s) => keys.has(seatKey(s)) || labels.has(s.label));
  if (clash) throw new Error(`Seat ${clash.row}-${clash.number} already exists in ${section.name}.`);
  return seats;
}

export const sellable = (s: Pick<Section, 'kind' | 'capacity' | 'seats'>) => s.kind === 'ga' ? s.capacity : s.seats.filter((x) => x.status === 'sellable').length;
export const chartCapacity = (c: Pick<Chart, 'sections'>) => c.sections.reduce((n, s) => n + sellable(s), 0);
export const fingerprint = (c: Chart) => JSON.stringify(c);

export const gapProblem = (s: Section) => `${s.name.trim() || 'This section'} has missing or unusable saved details, so it can’t be changed or copied here.`;
export const copyProblem = (s: Section): string | null => s.gaps ? gapProblem(s) : sectionProblem(s);

export function sectionProblem(s: Section): string | null {
  const name = s.name.trim();
  if (!name) return 'A section has no name.';
  if (s.kind === 'ga') {
    if (!Number.isSafeInteger(s.capacity) || s.capacity < 1) return `${name} needs a capacity above 0.`;
    return s.seats.length ? `${name} is general admission but has reserved seats.` : null;
  }
  if (!s.seats.some((x) => x.status === 'sellable')) return `${name} needs at least one seat for sale.`;
  const labels = s.seats.map((x) => x.label.trim());
  return labels.some((l) => !l) || new Set(labels).size !== labels.length ? `${name} has blank or repeated seat labels.` : null;
}

/** The same rules the publish command enforces, in words, before anyone submits. */
export function publishProblems(c: Chart): string[] {
  const out = c.sections.map(sectionProblem).filter((p): p is string => Boolean(p));
  if (!c.sections.length) out.push('Add at least one section.');
  const total = chartCapacity(c);
  if (total > c.room.capacity) out.push(`This chart holds ${total}, above the room’s licensed capacity of ${c.room.capacity}.`);
  return out;
}

/** Seats can't be deleted, so a chart may not grow past what could be published. Lowering is always allowed. */
export function assertFits(c: Chart, added: number) {
  const total = chartCapacity(c) + added;
  if (added > 0 && total > c.room.capacity) throw new Error(`That would make ${total} places. ${c.room.name} is licensed for ${c.room.capacity}.`);
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export function assertNewName(c: Chart, name: string, exceptId?: string) {
  if (!name.trim()) throw new Error('Section name: enter a name.');
  if (c.sections.some((s) => s.id !== exceptId && same(s.name, name))) throw new Error(`This chart already has a section called ${name.trim()}.`);
}
export const nextVersion = (charts: ChartRef[], name: string) => charts.filter((c) => same(c.name, name)).reduce((m, c) => Math.max(m, c.version), 0) + 1;

const SEAT_FIELDS = ['row', 'number', 'label', 'x', 'y', 'accessible', 'companion', 'obstructed', 'status'] as const;
export const sameSeat = (a: Seat, b: Seat) => SEAT_FIELDS.every((f) => a[f] === b[f]);

/** Exactly this section: identity, details, revision and every seat by ID, with nothing extra. */
export function sameSection(a: Section | undefined, b: Section): boolean {
  if (!a || a.gaps || a.id !== b.id || a.name !== b.name || a.kind !== b.kind || a.capacity !== b.capacity || a.sort !== b.sort || a.revision !== b.revision || a.seats.length !== b.seats.length) return false;
  const seats = new Map(a.seats.map((s) => [s.id, s]));
  return seats.size === b.seats.length && b.seats.every((s) => { const at = seats.get(s.id); return Boolean(at && sameSeat(at, s)); });
}

/** The chart, its room and its reader, without one section. */
export const withoutSection = (c: Chart, sectionId: string) => fingerprint({ ...c, sections: c.sections.filter((s) => s.id !== sectionId) });

function indexSeats(seats: Seat[], where: string) {
  const keys = new Map<string, Seat>(), labels = new Map<string, Seat>();
  for (const s of seats) {
    const key = seatKey(s), label = s.label.trim();
    if (keys.has(key) || labels.has(label)) throw new Error(`Seat ${s.row}-${s.number} or its label appears twice in ${where}.`);
    keys.set(key, s);
    labels.set(label, s);
  }
  return { keys, labels };
}

/** Planned seats not saved yet. Throws if a position or label is already used by a seat that differs in any detail. */
export function seatsToAdd(saved: Seat[], planned: Seat[], where: string): Seat[] {
  const have = indexSeats(saved, where);
  indexSeats(planned, where);
  return planned.filter((p) => {
    const at = have.keys.get(seatKey(p)), named = have.labels.get(p.label.trim());
    if ((at && !sameSeat(at, p)) || (named && !sameSeat(named, p))) throw new Error(`Seat ${p.row}-${p.number} is already saved in ${where} with different details.`);
    return !at;
  });
}

/**
 * True while `current` is still `base` plus only seats from this exact plan, so the plan can be kept and finished.
 * It can't tell whose seats they are: any new revision still needs a fresh review before more are sent.
 */
export function continuesPlan(base: Section, current: Section, planned: Seat[]): boolean {
  const details = (s: Section) => JSON.stringify([s.id, s.name, s.kind, s.capacity, s.sort]);
  if (details(base) !== details(current)) return false;
  const before = new Map(base.seats.map((s) => [s.id, s]));
  const plan = new Map(planned.map((s) => [seatKey(s), s]));
  let kept = 0;
  for (const seat of current.seats) {
    const old = before.get(seat.id);
    const expected = old || plan.get(seatKey(seat));
    if (!expected || !sameSeat(expected, seat)) return false;
    if (old) kept += 1;
  }
  return kept === base.seats.length;
}

export type CopyStep = { source: Section; targetId: string | null; seats: Seat[] };

/**
 * What the draft still lacks from the source, so a stopped copy can be finished. A section already there under a
 * chosen name must be an exact part of the original; otherwise this throws before anything is sent.
 */
export function copyPlan(source: Chart, target: Chart, selected: string[]): { steps: CopyStep[]; added: number } {
  const chosen = source.sections.filter((s) => selected.includes(s.id));
  if (!chosen.length) throw new Error('Choose at least one section to copy.');
  if (new Set(chosen.map((s) => s.name.trim().toLowerCase())).size !== chosen.length) throw new Error('Two chosen sections share a name. Leave one out.');
  const steps: CopyStep[] = [];
  let added = 0;
  for (const s of chosen) {
    const problem = copyProblem(s);
    if (problem) throw new Error(`${problem} Leave it out of the copy.`);
    const matches = target.sections.filter((t) => same(t.name, s.name));
    const match = matches[0];
    if (matches.length > 1) throw new Error(`The draft has more than one section called ${s.name}. Leave it out, or copy to a new version.`);
    if (match && (match.name !== s.name || match.kind !== s.kind || match.sort !== s.sort || (s.kind === 'ga' && match.capacity !== s.capacity))) throw new Error(`${s.name} in the draft differs from the original in spelling, type, order or capacity. Leave it out, or copy to a new version.`);
    if (match?.gaps) throw new Error(`${gapProblem(match)} Leave it out, or copy to a new version.`);
    const seats = seatsToAdd(match?.seats || [], s.seats, s.name);
    if (match && match.seats.length !== s.seats.length - seats.length) throw new Error(`${s.name} in the draft has seats the original does not. Leave it out, or copy to a new version.`);
    if (match && !seats.length) continue;
    steps.push({ source: s, targetId: match?.id || null, seats });
    added += s.kind === 'ga' ? s.capacity : seats.filter((x) => x.status === 'sellable').length;
  }
  return { steps, added };
}

export function rowSummary(seats: Seat[]): { row: string; text: string }[] {
  const rows = new Map<string, Seat[]>();
  for (const s of [...seats].sort((a, b) => a.y - b.y || a.x - b.x)) rows.set(s.row, [...(rows.get(s.row) || []), s]);
  return [...rows].map(([row, list]) => {
    const pick = (name: string, test: (s: Seat) => boolean) => { const hit = list.filter(test).map((s) => s.number); return hit.length ? `${name}: ${hit.join(', ')}` : ''; };
    const numbers = list.length > 6 ? `${list[0].number} to ${list[list.length - 1].number}` : list.map((s) => s.number).join(', ');
    return { row, text: [`${list.length} ${list.length === 1 ? 'seat' : 'seats'} (${numbers})`, pick('accessible', (s) => s.accessible), pick('companion', (s) => s.companion), pick('obstructed', (s) => s.obstructed), pick('not for sale', (s) => s.status === 'killed')].filter(Boolean).join(' · ') };
  });
}
