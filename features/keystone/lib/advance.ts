import { canonicalDigest } from './guest-proof';
import type { ExportDoc } from './statement-export';

/** D9 day sheet: the night's times, house rules and riders, sent to the tour manager and confirmed by typed name. */
export const ADVANCE_STATUSES = ['draft', 'sent', 'confirmed'] as const;
export const SCHEDULE_KINDS = ['access', 'load_in', 'soundcheck', 'doors', 'set', 'changeover', 'curfew', 'load_out', 'other'] as const;
export const MERCH_SELLERS = ['artist', 'venue', 'none'] as const;
export const ADVANCE_FIELDS = ['securityCount', 'credentials', 'guestListAllowance', 'merchLocation', 'merchSeller', 'merchCommissionBps', 'settlementContact', 'settlementMethod', 'houseRules', 'notes'] as const;

export type AdvanceFields = {
  securityCount: number | null; credentials: string; guestListAllowance: number | null; merchLocation: string;
  merchSeller: string | null; merchCommissionBps: number | null; settlementContact: string; settlementMethod: string; houseRules: string; notes: string;
};
export type ScheduleLine = { kind: string; label: string; startsAt: string; endsAt: string | null; artistId: string | null };

const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
function count(v: unknown, label: string, max: number) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0 || n > max) throw new Error(`${label} must be a whole number from 0 to ${max}`);
  return n;
}
const iso = (v: unknown, label: string) => {
  const d = new Date(String(v ?? ''));
  if (!v || Number.isNaN(+d)) throw new Error(`${label} needs a date and time`);
  return d.toISOString();
};

/** Validate the day sheet a staff member typed. Unknown keys are ignored; text is trimmed and bounded. */
export function validateAdvance(data: any): AdvanceFields {
  const d = data || {};
  const merchSeller = d.merchSeller ? String(d.merchSeller) : null;
  if (merchSeller && !(MERCH_SELLERS as readonly string[]).includes(merchSeller)) throw new Error('Merch is sold by the artist, the venue, or not at all');
  return {
    securityCount: count(d.securityCount, 'Security count', 500),
    credentials: str(d.credentials, 2000),
    guestListAllowance: count(d.guestListAllowance, 'Guest-list allowance', 2000),
    merchLocation: str(d.merchLocation, 300),
    merchSeller,
    merchCommissionBps: count(d.merchCommissionBps, 'Merch commission', 10000),
    settlementContact: str(d.settlementContact, 300),
    settlementMethod: str(d.settlementMethod, 300),
    houseRules: str(d.houseRules, 4000),
    notes: str(d.notes, 4000),
  };
}

/** Running order: each item has a kind and a start, ends after it starts, and the list is sorted by start. */
export function validateSchedule(items: any): ScheduleLine[] {
  if (items === undefined || items === null) return [];
  if (!Array.isArray(items)) throw new Error('The schedule must be a list');
  if (items.length > 60) throw new Error('A day sheet can hold at most 60 schedule lines');
  return items.map((it: any, i: number) => {
    const kind = String(it?.kind || 'other');
    if (!(SCHEDULE_KINDS as readonly string[]).includes(kind)) throw new Error(`Line ${i + 1}: unknown kind ${kind}`);
    const startsAt = iso(it?.startsAt, `Line ${i + 1}`);
    const endsAt = it?.endsAt ? iso(it.endsAt, `Line ${i + 1} end`) : null;
    if (endsAt && endsAt < startsAt) throw new Error(`Line ${i + 1} ends before it starts`);
    return { kind, label: str(it?.label, 200) || kind.replace(/_/g, ' '), startsAt, endsAt, artistId: it?.artistId ? String(it.artistId) : null };
  }).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

/** What the tour manager confirms: the fields, the schedule and the rider file checksums. */
export const advanceContentHash = (fields: AdvanceFields, schedule: ScheduleLine[], riders: { sha256: string }[]) =>
  canonicalDigest({ fields, schedule: schedule.map(({ kind, label, startsAt, endsAt, artistId }) => ({ kind, label, startsAt, endsAt, artistId })), riders: riders.map(r => r.sha256).sort() });

/** Status after a staff edit: unchanged content stays where it is; changed content goes back to sent (if it had been sent). */
export function afterEdit(status: string, changed: boolean) {
  if (!changed) return { status, bumpRevision: false };
  if (status === 'draft') return { status: 'draft', bumpRevision: false };
  return { status: 'sent', bumpRevision: true };
}

const time = (v: string | Date | null | undefined, zone: string) => v ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone || 'UTC' }).format(new Date(v)) : '';

/** The day sheet as an export document (PDF/CSV via the statement writer): schedule lines, then house rules. */
export function daySheetDoc(input: {
  venue: string; event: { title: string; showAt?: string | Date | null; room?: string; timezone?: string };
  advance: (AdvanceFields & { status: string; revision: number; confirmedByName?: string | null; confirmedAt?: string | Date | null }) | null;
  schedule: (ScheduleLine & { artist?: string | null })[]; riders: { title: string; filename: string }[];
  staffing?: { problems: string[]; crowdManagers: { required: number; scheduled: number } } | null;
  insurance?: { required: boolean; ok: boolean; gaps: string[] } | null;
}): ExportDoc {
  const zone = input.event.timezone || 'UTC';
  const day = input.event.showAt ? new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: zone }).format(new Date(input.event.showAt)) : 'No date';
  const a = input.advance;
  const rows = input.schedule.map(s => ({ label: `${time(s.startsAt, zone)}${s.endsAt ? ` to ${time(s.endsAt, zone)}` : ''}   ${s.label}`, kind: s.kind.replace(/_/g, ' '), rule: [s.kind.replace(/_/g, ' '), s.artist].filter(Boolean).join(', '), amountCents: 0 }));
  const facts: string[] = [];
  if (a) {
    if (a.securityCount != null) facts.push(`Security: ${a.securityCount}`);
    if (a.guestListAllowance != null) facts.push(`Guest-list allowance: ${a.guestListAllowance}`);
    if (a.credentials) facts.push(`Credentials: ${a.credentials}`);
    if (a.merchSeller) facts.push(`Merch: sold by ${a.merchSeller}${a.merchLocation ? ` at ${a.merchLocation}` : ''}${a.merchCommissionBps != null ? `, venue commission ${(a.merchCommissionBps / 100).toFixed(2)}%` : ''}`);
    if (a.settlementContact || a.settlementMethod) facts.push(`Settlement: ${[a.settlementContact, a.settlementMethod].filter(Boolean).join(', ')}`);
    if (a.houseRules) facts.push(`House rules: ${a.houseRules}`);
    if (a.notes) facts.push(`Notes: ${a.notes}`);
  }
  for (const r of input.riders) facts.push(`Rider on file: ${r.title} (${r.filename})`);
  if (input.staffing) facts.push(input.staffing.problems.length ? `Staffing: ${input.staffing.problems.join('; ')}` : `Staffing: ${input.staffing.crowdManagers.scheduled} certified crowd manager(s) for ${input.staffing.crowdManagers.required} required`);
  if (input.insurance?.required) facts.push(input.insurance.ok ? 'Insurance: certificate valid for the date' : `Insurance: ${input.insurance.gaps.join('; ')}`);
  const status = a ? (a.status === 'confirmed' ? `Revision ${a.revision}, confirmed by ${a.confirmedByName} on ${String(a.confirmedAt ? new Date(a.confirmedAt).toISOString() : '').slice(0, 10)}` : `Revision ${a.revision}, ${a.status === 'sent' ? 'sent, not yet confirmed' : 'draft'}`) : 'Not advanced yet';
  return {
    title: `${input.venue}: day sheet`,
    subtitle: [`${input.event.title}, ${day}${input.event.room ? `, ${input.event.room}` : ''}`, status],
    rows: rows.length ? rows : [{ label: 'No running order yet', kind: '', rule: '', amountCents: 0 }], totalLabel: '', totalCents: 0, footer: facts, plain: true,
  };
}

const csvCell = (v: string) => (/[",\n\r]/.test(v) || /^[=+\-@\t]/.test(v) ? `"${(/^[=+\-@\t]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"` : v);
/** The running order and house rules as CSV: Starts, Ends, Kind, Line, Artist; then one row per fact. */
export function daySheetCsv(doc: ExportDoc, schedule: (ScheduleLine & { artist?: string | null })[], zone: string) {
  const t = (v: string | null) => v ? new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeStyle: 'short', timeZone: zone || 'UTC' }).format(new Date(v)) : '';
  const out = [[doc.title], ...doc.subtitle.map(s => [s]), [], ['Starts', 'Ends', 'Kind', 'Line', 'Artist']];
  for (const s of schedule) out.push([t(s.startsAt), t(s.endsAt), s.kind.replace(/_/g, ' '), s.label, s.artist || '']);
  out.push([]);
  for (const f of doc.footer) out.push([f]);
  return out.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
