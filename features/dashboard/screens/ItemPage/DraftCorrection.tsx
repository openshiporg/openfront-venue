'use client'

import { useRef, useState } from 'react'

const chartFields = 'id name version status updatedAt room { id name }'
const correction = `mutation Correct($target: AdminDraftTarget!, $seat: AdminSeatCorrection, $name: String) {
  correctAdminDraft(target: $target, seat: $seat, name: $name)
}`
async function post(query: string, variables: Record<string, unknown>) {
  const response = await fetch('/api/graphql', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) })
  const body = await response.json()
  if (!response.ok || body.errors || !body.data) throw new Error('Unconfirmed')
  return body.data
}

const strings = ['label', 'row', 'number'] as const
const coordinates = ['x', 'y'] as const
const flags = ['accessible', 'companion', 'obstructed'] as const
const properties = [...strings, ...coordinates, ...flags]

// Only accept the canonical UTC millisecond timestamps used by the draft CAS.
function revisionTime(value: unknown): number {
  const time = typeof value === 'string' && value.length === 24 ? Date.parse(value) : NaN
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) throw new Error('Invalid draft revision')
  return time
}

export async function loadCorrection(kind: string, id: string) {
  const seat = kind === 'Seat'
  const selection = seat ? 'seat(where:{id:$id}) { id updatedAt label row number x y accessible companion obstructed chartSection { id kind updatedAt chart { ' + chartFields + ' } } }'
    : 'seatingChart(where:{id:$id}) { ' + chartFields + ' }'
  const data = await post('query Draft($id: ID!) { authenticatedItem { ... on User { id role { name canAccessDashboard canManageRooms } } } item: ' + selection + ' }', { id })
  const user = data.authenticatedItem, item = data.item
  const section = item?.chartSection, chart = seat ? section?.chart : item
  if (!user?.id || user.role?.name !== 'Admin' || user.role.canAccessDashboard !== true || user.role.canManageRooms !== true ||
      item?.id !== id || chart?.status !== 'draft' || !chart.room?.id || !Number.isInteger(chart.version) || chart.version < 1 ||
      (seat && (section?.kind !== 'reserved' || properties.some(k => item[k] == null)))) throw new Error('Unavailable')
  revisionTime(chart.updatedAt)
  if (seat) {
    revisionTime(section.updatedAt)
    revisionTime(item.updatedAt)
  }
  const target = { managerId: user.id, chartId: chart.id, roomId: chart.room.id, version: chart.version, revision: chart.updatedAt }
  return { item, chart, target }
}

type Review = Awaited<ReturnType<typeof loadCorrection>>
export async function saveCorrection(kind: string, id: string, review: Review, form: FormData) {
  const { target, item } = review
  const seat = kind === 'Seat'
  const previous = revisionTime(item.updatedAt)
  if (revisionTime(target.revision) !== revisionTime(review.chart.updatedAt)) throw new Error('Changed')
  if (seat) revisionTime(item.chartSection.updatedAt)
  const values: Record<string, string | number | boolean> = {}
  if (seat) {
    for (const k of strings) values[k] = String(form.get(k) ?? '').trim()
    for (const k of coordinates) values[k] = Number(form.get(k))
    for (const k of flags) values[k] = form.has(k)
  } else values.name = String(form.get('name') ?? '').trim()
  const payload = seat ? { seat: { id, revision: item.updatedAt, sectionId: item.chartSection.id,
    sectionRevision: item.chartSection.updatedAt, ...values } } : values
  const result = (await post(correction, { target, ...payload })).correctAdminDraft
  if (result?.id !== id || result.chartId !== target.chartId || result.version !== target.version) throw new Error('Unconfirmed')
  const saved = await loadCorrection(kind, id)
  if (saved.target.managerId !== target.managerId || saved.target.chartId !== target.chartId || saved.target.roomId !== target.roomId ||
      saved.target.version !== target.version || revisionTime(saved.item.updatedAt) <= previous ||
      (seat && saved.item.chartSection.id !== item.chartSection.id) || Object.entries(values).some(([k,v]) => saved.item[k] !== v)) throw new Error('Changed')
}

export function DraftCorrection({ kind, id }: { kind: string; id: string }) {
  const [review, setReview] = useState<Review | null>(null)
  const [message, setMessage] = useState('')
  const busy = useRef(false)
  const [locked, setLocked] = useState(false)
  const seat = kind === 'Seat'
  const rooms = <a className="underline" href="/dashboard/platform/rooms">Open Rooms</a>
  if (kind === 'Room') return <p>{rooms} to create charts and manage versions for this room.</p>
  if (kind === 'ChartSection') return <p>{rooms}, choose the room and draft, then Edit beside an empty section to change its name or general admission capacity. Sections with seats cannot be renamed.</p>
  if (!seat && kind !== 'SeatingChart') return null
  async function open() {
    if (busy.current) return
    busy.current = true
    try { setReview(await loadCorrection(kind, id)); setMessage('') }
    catch { setMessage('Cannot open this draft. Check the saved record, draft status and room administrator permissions.') }
    finally { busy.current = false }
  }
  return <section className="space-y-3 rounded-md border p-4">
    <p>{rooms} to manage sections and versions. Only a room administrator can correct an existing draft here. Room and version stay fixed.</p>
    {!review ? <button type="button" className="underline" onClick={open}>{seat ? 'Correct draft seat' : 'Rename draft chart'}</button> :
      <form onSubmit={async event => {
        event.preventDefault()
        if (busy.current || locked) return
        const form = new FormData(event.currentTarget)
        busy.current = true; setLocked(true); setMessage('Checking the saved draft…')
        try { await saveCorrection(kind, id, review, form); setMessage('Correction saved and verified. Reload to see the current record.') }
        catch { setMessage('Save not confirmed. Keep your entries for comparison. Reload and check the current draft before making another change.') }
      }}>
        <fieldset disabled={locked} className="grid gap-3">
          <legend>{review.chart.room.name} · {review.chart.name} v{review.chart.version}</legend>
          {(seat ? [...strings, ...coordinates] : ['name']).map(k => <label key={k} className="grid gap-1">{k}
            <input className="rounded border p-2" required name={k} type={k === 'x' || k === 'y' ? 'number' : 'text'} defaultValue={review.item[k]} />
          </label>)}
          {seat && flags.map(k => <label key={k}><input name={k} type="checkbox" defaultChecked={review.item[k]} /> {k}</label>)}
          <button type="submit" className="rounded border p-2">Save draft correction</button>
        </fieldset>
      </form>}
    {message && <p role="status">{message}</p>}
    {locked && <button type="button" className="underline" onClick={() => window.location.reload()}>Reload record</button>}
  </section>
}
