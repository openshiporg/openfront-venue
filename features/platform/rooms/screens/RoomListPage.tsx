import { gql } from '../../lib/gql';
import { Page } from '../../components/ui-bits';
import { roleFlags } from '../../lib/guard';
import { RecordEditor, type FieldSpec } from '../../components/RecordEditor';
import { ChartBuilder } from '../components/ChartBuilder';
import styles from '../components/room-surface.module.css';

const TZ: [string, string][] = ['America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'America/Phoenix', 'America/Anchorage', 'Pacific/Honolulu', 'Europe/London'].map((z) => [z, z.replace(/_/g, ' ')]);
const fields: FieldSpec[] = [
  { name: 'name', label: 'Name', required: true, wide: true },
  { name: 'city', label: 'City', required: true },
  { name: 'timezone', label: 'Time zone', kind: 'select', options: TZ, required: true },
  { name: 'address', label: 'Address', wide: true },
  { name: 'contact', label: 'Contact', wide: true },
  { name: 'capacity', label: 'Licensed capacity', kind: 'int', required: true },
  { name: 'defaultFacilityFeeCents', label: 'Facility fee ($)', kind: 'money' },
  { name: 'taxBps', label: 'Tax rate (%)', kind: 'percent' },
  { name: 'description', label: 'Public description', wide: true },
  { name: 'accessibilityNotes', label: 'Accessibility', wide: true },
  { name: 'loadInNotes', label: 'Load-in notes', wide: true },
];

export async function RoomListPage() {
  const { canManageRooms } = await roleFlags('canManageRooms');
  const data = await gql(`{ rooms(orderBy: [{ name: asc }]) { id name city timezone address contact capacity defaultFacilityFeeCents taxBps description accessibilityNotes loadInNotes seatingChart_room(orderBy: [{ name: asc }, { version: desc }]) { id name version status chartSection_chart(orderBy: [{ sort: asc }]) { id name kind capacity } } } }`);
  return (
    <Page title="Rooms and configurations">
      <div className={`${styles.scope} space-y-4`}>
        {canManageRooms ? <RecordEditor list="Room" fields={fields} values={{ timezone: 'America/Los_Angeles' }} trigger="Add room" title="New room" /> : null}
        {data.rooms.length ? null : <p className={`${styles.card} p-6 text-sm text-muted-foreground`}>No rooms.</p>}
        {data.rooms.map((v: any) => (
          <section key={v.id} aria-label={v.name} className={styles.card}>
            <div className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <h2 className="font-medium">{v.name}</h2>
                <p className="text-sm tabular-nums text-muted-foreground">{v.city} · licensed capacity {v.capacity}</p>
              </div>
              {canManageRooms ? <RecordEditor list="Room" id={v.id} values={v} fields={fields} trigger="Edit" title={`Edit ${v.name}`} /> : null}
            </div>
            <ChartBuilder room={{ id: v.id, name: v.name }} canManage={canManageRooms} charts={v.seatingChart_room.map((c: any) => ({ id: c.id, name: c.name || '', version: c.version ?? 0, status: c.status || '', sections: c.chartSection_chart.map((s: any) => ({ id: s.id, name: s.name || '', kind: s.kind || '', capacity: s.capacity ?? 0 })) }))} />
          </section>
        ))}
      </div>
    </Page>
  );
}
