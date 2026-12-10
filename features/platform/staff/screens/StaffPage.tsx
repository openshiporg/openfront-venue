import { gql } from '../../lib/gql';
import { requireAnyPermission, roleFlags } from '../../lib/guard';
import { money, when, label } from '../../lib/format';
import { Page, Row, Rows } from '../../components/ui-bits';
import { StaffEditor } from '../components/StaffEditor';
import { ShiftActions } from '../../events/components/OperationsEditors';

/** People who work shifts, the next two weeks of shifts, and the hours export for payroll (W9). */
export async function StaffPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  await requireAnyPermission('canManageStaff', 'canReadStaff');
  const can = await roleFlags('canManageStaff', 'canSeeOtherPeople', 'canManagePeople');
  const sp = await searchParams;
  const today = new Date().toISOString().slice(0, 10);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.from || '') ? sp.from! : new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(sp.to || '') ? sp.to! : today;
  const soon = new Date(Date.now() - 12 * 3600000).toISOString();
  const until = new Date(Date.now() + 14 * 86400000).toISOString();
  const data = await gql(`query($soon: DateTime!, $until: DateTime!) {
    staffMembers(orderBy: [{ name: asc }], take: 500) { id name email phone roles hourlyRateCents crowdManagerCertifiedUntil active user { id } }
    shifts(where: { startsAt: { gte: $soon, lte: $until }, status: { not: { equals: "cancelled" } } }, orderBy: [{ startsAt: asc }], take: 300) { id role status startsAt endsAt clockIn clockOut staffMember { name } event { id title room { timezone } } }
    ${can.canSeeOtherPeople || can.canManagePeople ? 'users(where: { role: { canAccessDashboard: { equals: true } } }, orderBy: [{ name: asc }], take: 300) { id name email }' : ''}
  }`, { soon, until });
  const logins = data.users || [];
  const people: any[] = data.staffMembers;
  return (
    <Page title="Staff">
      <form className="flex flex-wrap items-end gap-2 text-sm" action="/api/shifts/hours" method="get">
        <label className="flex flex-col gap-1">From<input name="from" type="date" defaultValue={from} className="h-9 rounded-md border bg-background px-2" /></label>
        <label className="flex flex-col gap-1">To<input name="to" type="date" defaultValue={to} className="h-9 rounded-md border bg-background px-2" /></label>
        <button type="submit" className="h-9 rounded-md border px-3 font-medium hover:bg-muted">Export hours (CSV)</button>
      </form>
      <section className="space-y-2"><h2 className="font-medium">Shifts, next two weeks</h2>
        <Rows empty="No shifts scheduled. Add shifts on an event's Staffing tab.">{data.shifts.map((s: any) => {
          const zone = s.event?.room?.timezone || 'UTC';
          return <Row key={s.id} href={s.event ? `/dashboard/platform/events/${s.event.id}?tab=staffing` : undefined} title={`${s.staffMember?.name} · ${label(s.role)}`} status={s.status} meta={`${s.event?.title || 'No event'} · ${when(s.startsAt, zone)} to ${when(s.endsAt, zone)}`} right={can.canManageStaff ? <ShiftActions shift={s} zone={zone} /> : null} />;
        })}</Rows>
      </section>
      <section className="space-y-2"><h2 className="font-medium">People</h2>
        <Rows empty="No one yet.">{people.map(p => {
          const lapsed = p.roles.includes('crowd_manager') && (!p.crowdManagerCertifiedUntil || p.crowdManagerCertifiedUntil < today);
          return <Row key={p.id} title={p.name} status={p.active ? null : 'inactive'} meta={[p.roles.map(label).join(', '), `${money(p.hourlyRateCents)}/h`, p.roles.includes('crowd_manager') ? (lapsed ? `crowd manager certificate lapsed${p.crowdManagerCertifiedUntil ? ` ${p.crowdManagerCertifiedUntil}` : ''}` : `certified to ${p.crowdManagerCertifiedUntil}`) : '', p.user ? 'has a login' : ''].filter(Boolean).join(' · ')} right={can.canManageStaff ? <StaffEditor person={p} logins={logins} /> : null} />;
        })}</Rows>
      </section>
      {can.canManageStaff ? <StaffEditor logins={logins} /> : null}
    </Page>
  );
}
