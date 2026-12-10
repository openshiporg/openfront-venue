import { issuedCounts } from './issued';
import { localDay } from './venue-time';

/**
 * D14 staffing check. Crowd managers: NFPA 101 (2021) §§12.7.6.1 and 13.7.6.1 want one trained crowd manager for an
 * assembly of 50 or more, and a total of one per 250 when the expected attendance exceeds 250 (1,000 = 4). The
 * assembly threshold and the ratio are settings because the fire authority may allow a reduction. Private events:
 * one bartender per 40 guests by default (a setting).
 */
export const STAFF_ROLES = ['security', 'crowd_manager', 'bartender', 'barback', 'box_office', 'door', 'sound', 'lights', 'stagehand', 'manager', 'server', 'cleaner'] as const;
export type StaffRole = typeof STAFF_ROLES[number];
export const SHIFT_STATUSES = ['scheduled', 'clocked_in', 'completed', 'cancelled', 'no_show'] as const;
/** Shifts that still put a person on the floor. */
export const STAFFED_SHIFT = ['scheduled', 'clocked_in', 'completed'] as const;

export type StaffingRules = { assemblyThreshold: number; crowdManagerRatio: number; guestsPerBartender: number };
export const DEFAULT_STAFFING: StaffingRules = { assemblyThreshold: 50, crowdManagerRatio: 250, guestsPerBartender: 40 };

const whole = (v: unknown, fallback: number) => (Number.isSafeInteger(v) && (v as number) >= 1 ? (v as number) : fallback);
export function staffingRules(settings?: { crowdManagerAssemblyThreshold?: number | null; crowdManagerRatio?: number | null; guestsPerBartender?: number | null } | null): StaffingRules {
  return {
    assemblyThreshold: whole(settings?.crowdManagerAssemblyThreshold, DEFAULT_STAFFING.assemblyThreshold),
    crowdManagerRatio: whole(settings?.crowdManagerRatio, DEFAULT_STAFFING.crowdManagerRatio),
    guestsPerBartender: whole(settings?.guestsPerBartender, DEFAULT_STAFFING.guestsPerBartender),
  };
}

/** 0 below the assembly threshold; otherwise at least 1, and one per `ratio` people (rounded up) above that. */
export function crowdManagersRequired(expected: number, rules: Pick<StaffingRules, 'assemblyThreshold' | 'crowdManagerRatio'> = DEFAULT_STAFFING) {
  const n = Math.max(0, Math.floor(Number(expected) || 0));
  if (n < rules.assemblyThreshold) return 0;
  return Math.max(1, Math.ceil(n / rules.crowdManagerRatio));
}
export const bartendersRequired = (guests: number, rules: Pick<StaffingRules, 'guestsPerBartender'> = DEFAULT_STAFFING) =>
  Math.max(0, Math.ceil(Math.max(0, Math.floor(Number(guests) || 0)) / rules.guestsPerBartender));

/** The attendance the check plans for: what staff entered, else the configuration's capacity; never fewer than already issued. */
export function expectedAttendance(input: { entered?: number | null; capacity?: number | null; issued?: number | null }) {
  const issued = Math.max(0, input.issued || 0);
  const base = input.entered != null && input.entered >= 0 ? input.entered : Math.max(0, input.capacity || 0);
  return { expected: Math.max(base, issued), basis: input.entered != null && input.entered >= 0 ? 'entered' : (input.capacity || 0) > 0 ? 'capacity' : 'issued' } as const;
}

export type CheckShift = { id?: string; role: string; status: string; name?: string; certifiedUntil?: string | null };
/**
 * Count the scheduled people against what is required. A crowd manager counts only when their certificate is valid on
 * the event's day (`day` is YYYY-MM-DD in the room's zone); a lapsed one is listed so staff can see why.
 */
export function staffingCheck(input: { expected: number; guests?: number | null; day: string | null; shifts: CheckShift[]; rules?: StaffingRules }) {
  const rules = input.rules || DEFAULT_STAFFING;
  const live = input.shifts.filter(s => (STAFFED_SHIFT as readonly string[]).includes(s.status));
  const managers = live.filter(s => s.role === 'crowd_manager');
  const certified = managers.filter(s => !!s.certifiedUntil && !!input.day && s.certifiedUntil >= input.day);
  const lapsed = managers.filter(s => !certified.includes(s)).map(s => s.name || 'Unnamed');
  const required = crowdManagersRequired(input.expected, rules);
  const bartenders = live.filter(s => s.role === 'bartender').length;
  const barNeeded = input.guests == null ? null : bartendersRequired(input.guests, rules);
  const problems: string[] = [];
  if (certified.length < required) problems.push(`${required} certified crowd manager${required === 1 ? '' : 's'} needed for ${input.expected}; ${certified.length} scheduled`);
  if (lapsed.length) problems.push(`Crowd manager certificate not valid on the day: ${lapsed.join(', ')}`);
  if (barNeeded != null && bartenders < barNeeded) problems.push(`${barNeeded} bartender${barNeeded === 1 ? '' : 's'} needed for ${input.guests} guests; ${bartenders} scheduled`);
  return {
    expected: input.expected, rules,
    crowdManagers: { required, scheduled: certified.length, lapsed },
    bartenders: { required: barNeeded, scheduled: bartenders },
    byRole: Object.fromEntries(STAFF_ROLES.map(r => [r, live.filter(s => s.role === r).length]).filter(([, n]) => n)),
    ok: certified.length >= required && (barNeeded == null || bartenders >= barNeeded),
    problems,
  };
}

/** Minutes between two instants, floored; 0 when either is missing or out of order. */
export function workedMinutes(clockIn?: Date | string | null, clockOut?: Date | string | null) {
  if (!clockIn || !clockOut) return 0;
  return Math.max(0, Math.floor((+new Date(clockOut) - +new Date(clockIn)) / 60000));
}

/** The staffing check for one event, read on request: shifts with their people, the settings and the expected attendance. */
export async function readStaffing(prisma: any, eventId: string) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, showAt: true, expectedAttendance: true, room: { select: { timezone: true } } } });
  if (!event) throw new Error('Event not found');
  const [issued, settings, shifts] = await Promise.all([
    issuedCounts(prisma, eventId),
    prisma.storeSettings.findFirst({ orderBy: { createdAt: 'asc' }, select: { crowdManagerAssemblyThreshold: true, crowdManagerRatio: true, guestsPerBartender: true } }),
    prisma.shift.findMany({ where: { eventId }, select: { id: true, role: true, status: true, staffMember: { select: { name: true, crowdManagerCertifiedUntil: true } } } }),
  ]);
  const { expected, basis } = expectedAttendance({ entered: event.expectedAttendance, capacity: issued.capacity, issued: issued.total });
  const day = event.showAt ? localDay(event.showAt, event.room?.timezone || 'UTC') : null;
  const check = staffingCheck({
    expected, guests: null, day, rules: staffingRules(settings),
    shifts: shifts.map((s: any) => ({ id: s.id, role: s.role, status: s.status, name: s.staffMember?.name, certifiedUntil: s.staffMember?.crowdManagerCertifiedUntil ? new Date(s.staffMember.crowdManagerCertifiedUntil).toISOString().slice(0, 10) : null })),
  });
  return { ...check, basis, day, issued: issued.total, capacity: issued.capacity };
}

const csvCell = (v: string) => (/[",\n\r]/.test(v) || /^[=+\-@\t]/.test(v) ? `"${(/^[=+\-@\t]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"` : v);
type HoursRow = { staffMember?: { name: string; email?: string | null } | null; event?: { title?: string | null; room?: { timezone?: string | null } | null } | null; role: string; status: string; startsAt: Date | string; endsAt: Date | string; clockIn?: Date | string | null; clockOut?: Date | string | null; rateCents: number; billableToDeal?: boolean };
/** One row per shift: scheduled and clocked times in the room's zone, worked minutes and hours, rate, and cost (minutes × rate, floored). */
export function hoursCsv(rows: HoursRow[], meta: { venue: string; from: string; to: string }) {
  const t = (v: Date | string | null | undefined, zone: string) => v ? new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(new Date(v)).replace(',', '') : '';
  const out: string[][] = [[`${meta.venue}: staff hours ${meta.from} to ${meta.to}`], [], ['Name', 'Email', 'Night', 'Role', 'Status', 'Scheduled start', 'Scheduled end', 'Clock in', 'Clock out', 'Minutes', 'Hours', 'Rate (USD/h)', 'Cost (USD)', 'Billable to deal']];
  let minutes = 0, cents = 0;
  for (const r of rows) {
    const zone = r.event?.room?.timezone || 'UTC';
    const m = workedMinutes(r.clockIn, r.clockOut);
    const c = Math.floor((m * r.rateCents) / 60);
    minutes += m; cents += c;
    out.push([r.staffMember?.name || '', r.staffMember?.email || '', r.event?.title || '', r.role.replace(/_/g, ' '), r.status.replace(/_/g, ' '), t(r.startsAt, zone), t(r.endsAt, zone), t(r.clockIn, zone), t(r.clockOut, zone), String(m), (m / 60).toFixed(2), (r.rateCents / 100).toFixed(2), (c / 100).toFixed(2), r.billableToDeal === false ? 'no' : 'yes']);
  }
  out.push([], ['Total', '', '', '', '', '', '', '', '', String(minutes), (minutes / 60).toFixed(2), '', (cents / 100).toFixed(2), '']);
  return out.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
