'use client';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { chartCapacity, continuesPlan, copyPlan, copyProblem, fingerprint, generateSeats, publishProblems, sellable, wholeNumber, withoutSection, type Chart, type ChartRef, type CopyStep, type RowPlan, type Seat, type Section } from '../lib/chart-plan';
import styles from './room-surface.module.css';

const SELECT = 'h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50';

function Field({ label, hint, wide, children }: { label: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return <label className={`${wide ? 'sm:col-span-2 ' : ''}flex min-w-0 flex-col gap-1 text-[13px]`}><span className="font-medium">{label}</span>{children}{hint ? <span className="text-muted-foreground">{hint}</span> : null}</label>;
}

function Panel({ title, onSubmit, submit, disabled, paused, blocked, onCancel, children }: { title: string; onSubmit: () => void; submit: string; disabled: boolean; paused?: boolean; blocked?: boolean; onCancel: () => void; children: ReactNode }) {
  const id = useId();
  const send = (e: FormEvent) => { e.preventDefault(); if (!disabled && !blocked) onSubmit(); };
  return (
    <form aria-labelledby={id} onSubmit={send} className="space-y-4 border-t bg-muted p-4">
      <h4 id={id} className="text-sm font-medium">{title}</h4>
      <fieldset disabled={disabled} className="grid min-w-0 gap-3 sm:grid-cols-2">{children}</fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={disabled || blocked}>{paused ? 'Paused' : disabled ? 'Working…' : submit}</Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={disabled && !paused} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

type Common = { disabled: boolean; paused?: boolean; onCancel: () => void };

export function NameForm({ title, submit, initial, onSave, ...rest }: Common & { title: string; submit: string; initial: string; onSave: (name: string) => void }) {
  const [name, setName] = useState(initial);
  return (
    <Panel {...rest} title={title} submit={submit} blocked={!name.trim()} onSubmit={() => onSave(name)}>
      <Field wide label="Chart name" hint="For example Standing or Seated. A name already used in this room gets the next version number. The name can’t be changed later.">
        <Input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
    </Panel>
  );
}

/** Add a section, or edit one. The type is fixed once the section is saved. */
export function SectionForm({ section, onSave, onError, ...rest }: Common & { section?: Section; onSave: (v: { name: string; kind: 'ga' | 'reserved'; capacity: number }) => void; onError: (message: string) => void }) {
  const [name, setName] = useState(section?.name || '');
  const [kind, setKind] = useState<'ga' | 'reserved'>(section?.kind === 'reserved' ? 'reserved' : 'ga');
  const [capacity, setCapacity] = useState(section?.kind === 'ga' ? String(section.capacity) : '');
  const unchanged = section && name.trim() === section.name && (section.kind !== 'ga' || capacity.trim() === String(section.capacity));
  const save = () => {
    try { onSave({ name, kind, capacity: kind === 'ga' ? wholeNumber(capacity, 'Capacity') : 0 }); }
    catch (e) { onError((e as Error).message); }
  };
  return (
    <Panel {...rest} title={section ? `Edit ${section.name}` : 'Add a section'} submit={section ? 'Save section' : 'Add section'} blocked={!name.trim() || Boolean(unchanged)} onSubmit={save}>
      <Field wide label="Section name" hint={kind === 'reserved' ? 'Printed on every seat label. It can’t change after seats are added.' : undefined}>
        <Input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {section ? null : (
        <Field label="Type" hint="The type can’t change after saving.">
          <select className={SELECT} value={kind} onChange={(e) => setKind(e.target.value as 'ga' | 'reserved')}><option value="ga">General admission</option><option value="reserved">Reserved seats</option></select>
        </Field>
      )}
      {kind === 'ga' ? <Field label="Capacity"><Input required inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value)} /></Field> : null}
    </Panel>
  );
}

const EMPTY_ROWS: RowPlan = { rows: '', first: '1', perRow: '', step: '1', accessible: '', companion: '', obstructed: '', killed: '' };

/** A new `round` means a request was settled by its receipt, so the plan needs a new check even if the draft looks the same. */
export function SeatForm({ round, chart, section, onSave, ...rest }: Common & { round: number; chart: Chart; section: Section; onSave: (seats: Seat[]) => void }) {
  const [plan, setPlan] = useState<RowPlan>(EMPTY_ROWS);
  // Everything in the draft except this section, which changes as its own seats are saved.
  const others = `${round} ${withoutSection(chart, section.id)}`;
  // Plan against the section as reviewed, so a partly saved block can be finished. `revision` is what was last checked.
  const [basis, setBasis] = useState({ section, revision: section.revision, others, again: false });
  const set = (key: keyof RowPlan) => (e: { target: { value: string } }) => {
    setPlan((p) => ({ ...p, [key]: e.target.value }));
    if (basis.again) setBasis({ ...basis, others: '' });
  };
  let seats: Seat[] = [];
  let problem = '';
  const build = (from: Section) => {
    seats = []; problem = '';
    if (plan.rows.trim() && plan.perRow.trim()) { try { seats = generateSeats(plan, from); } catch (e) { problem = (e as Error).message; } }
  };
  build(basis.section);
  const follows = continuesPlan(basis.section, section, seats);
  if (!follows) build(section);
  // The draft is not the one this plan was reviewed against: show the new labels, and send nothing until they are checked.
  // Any new revision counts, even one that only added seats from this plan or put an old name back.
  const stale = !follows || basis.revision !== section.revision || basis.others !== others;
  const saved = new Set(section.seats.map((s) => JSON.stringify([s.row, s.number])));
  const missing = seats.filter((s) => !saved.has(JSON.stringify([s.row, s.number]))).length;
  const review = (checked: boolean) => setBasis({ section: follows ? basis.section : section, revision: checked ? section.revision : '', others: checked ? others : '', again: true });
  const forSale = seats.filter((s) => s.status === 'sellable').length;
  return (
    <Panel {...rest} title={`Add seats to ${section.name}`} submit={missing ? `Add ${missing} seats` : 'Add seats'} blocked={!missing || stale} onSubmit={() => { if (missing && !stale) onSave(seats); }}>
      <Field wide label="Rows" hint="Front to back, such as A-H, J-M or 1-12."><Input autoFocus required value={plan.rows} onChange={set('rows')} /></Field>
      <Field label="Seats per row"><Input required inputMode="numeric" value={plan.perRow} onChange={set('perRow')} /></Field>
      <Field label="First seat number"><Input required inputMode="numeric" value={plan.first} onChange={set('first')} /></Field>
      <Field wide label="Numbering"><select className={SELECT} value={plan.step} onChange={set('step')}><option value="1">Every number (1, 2, 3)</option><option value="2">Every other number (1, 3, 5 or 2, 4, 6)</option></select></Field>
      <Field label="Accessible seats" hint="Row-seat, such as A-1, A-2."><Input value={plan.accessible} onChange={set('accessible')} /></Field>
      <Field label="Companion seats"><Input value={plan.companion} onChange={set('companion')} /></Field>
      <Field label="Obstructed view"><Input value={plan.obstructed} onChange={set('obstructed')} /></Field>
      <Field label="Not for sale" hint="Kept on the chart, never sold."><Input value={plan.killed} onChange={set('killed')} /></Field>
      <p aria-live="polite" className={`text-[13px] sm:col-span-2 ${problem ? 'text-destructive' : 'text-muted-foreground'}`}>
        {problem || (seats.length ? `${seats[0].label} to ${seats[seats.length - 1].label}: ${seats.length} seats, ${forSale} for sale.${missing < seats.length ? ` ${seats.length - missing} are already saved, so ${missing ? `only ${missing} will be added` : 'there is nothing left to add'}.` : ''} Check these carefully. Saved seats can’t be removed from a draft.` : 'Enter rows and seats per row to check the labels.')}
      </p>
      {stale || basis.again ? (
        <label className={`${styles.warning} flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm sm:col-span-2`}>
          <input type="checkbox" className="size-5 shrink-0 accent-current" disabled={!seats.length} checked={!stale} onChange={(e) => review(e.target.checked)} />
          <span>The draft or this seat plan changed. I checked the seats above for {section.name}.</span>
        </label>
      ) : null}
    </Panel>
  );
}

const stepText = ({ source, targetId, seats }: CopyStep) => `${source.name} (${source.kind === 'ga' ? `${source.capacity} places` : `${seats.length} ${targetId ? 'missing ' : ''}seats`})`;

/** Copy to a new version, or finish a draft that an earlier copy left incomplete. */
export function CopyForm({ round, source, drafts, target, onTarget, onSave, ...rest }: Common & { round: number; source: Chart; drafts: ChartRef[]; target: Chart | null; onTarget: (id: string) => void; onSave: (sectionIds: string[]) => void }) {
  const usable = source.sections.filter((s) => !copyProblem(s));
  const [selected, setSelected] = useState<string[]>(() => usable.map((s) => s.id));
  // The exact original and draft last checked. Choosing a draft, or any change to either, needs a new check.
  const print = JSON.stringify([round, fingerprint(source), target && fingerprint(target)]);
  const [basis, setBasis] = useState({ print, again: false });
  const stale = basis.print !== print;
  const pick = (id: string, on: boolean) => {
    setSelected((v) => on ? [...v, id] : v.filter((x) => x !== id));
    if (basis.again) setBasis({ print: '', again: true });
  };
  let problem = '';
  let steps: CopyStep[] = [];
  try { steps = copyPlan(source, target || { ...source, id: '', sections: [] }, selected).steps; } catch (e) { problem = (e as Error).message; }
  return (
    <Panel {...rest} title={`Copy ${source.name} v${source.version}`} submit={target ? 'Add missing sections and seats' : 'Create new version'} blocked={Boolean(problem) || stale} onSubmit={() => { if (!problem && !stale) onSave(selected); }}>
      <Field wide label="Copy into" hint={target ? 'Only what the draft lacks is added. Sections already there must match the original exactly.' : 'The original chart and its shows stay as they are.'}>
        <select className={SELECT} value={target?.id || ''} onChange={(e) => onTarget(e.target.value)}><option value="">A new draft version</option>{drafts.map((d) => <option key={d.id} value={d.id}>{d.name} v{d.version} (draft)</option>)}</select>
      </Field>
      <fieldset className="min-w-0 space-y-1 sm:col-span-2">
        <legend className="text-[13px] font-medium">Sections to copy</legend>
        {source.sections.map((s) => {
          const issue = copyProblem(s);
          return (
            <label key={s.id} className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" className="size-5 accent-current" disabled={Boolean(issue)} checked={selected.includes(s.id)} onChange={(e) => pick(s.id, e.target.checked)} />
              <span>{s.name || 'Unnamed section'} · {sellable(s)} {s.kind === 'ga' ? 'places' : 'seats for sale'}{issue ? <span className="block text-[13px] text-muted-foreground">{issue}</span> : null}</span>
            </label>
          );
        })}
      </fieldset>
      {problem ? <p className="text-[13px] text-destructive sm:col-span-2">{problem}</p> : null}
      {!problem && target ? <p aria-live="polite" className="text-[13px] text-muted-foreground sm:col-span-2">{steps.length ? `To add to ${target.name} v${target.version}: ${steps.map(stepText).join(', ')}.` : `${target.name} v${target.version} already has every section chosen.`}</p> : null}
      {stale || basis.again ? (
        <label className={`${styles.warning} flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm sm:col-span-2`}>
          <input type="checkbox" className="size-5 shrink-0 accent-current" disabled={Boolean(problem)} checked={!stale} onChange={(e) => setBasis({ print: e.target.checked ? print : '', again: true })} />
          <span>I checked the original and what will be added to {target ? `${target.name} v${target.version}` : 'the new version'}.</span>
        </label>
      ) : null}
    </Panel>
  );
}

export function PublishForm({ chart, onSave, ...rest }: Common & { chart: Chart; onSave: () => void }) {
  const [agreed, setAgreed] = useState(false);
  const problems = publishProblems(chart);
  return (
    <Panel {...rest} title={`Publish ${chart.name} v${chart.version}?`} submit="Publish chart" blocked={!agreed || problems.length > 0} onSubmit={onSave}>
      {problems.length ? (
        <ul className={`${styles.warning} list-disc space-y-1 rounded-md py-3 pl-8 pr-3 text-sm sm:col-span-2`}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
      ) : (
        <>
          <p className="text-sm sm:col-span-2">{chart.sections.length} {chart.sections.length === 1 ? 'section' : 'sections'}, {chartCapacity(chart)} places. {chart.room.name} is licensed for {chart.room.capacity}. Shows can be booked on this chart once it is published.</p>
          <label className="flex min-h-11 items-center gap-3 text-sm sm:col-span-2"><input autoFocus type="checkbox" className="size-5 accent-current" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />I checked the sections and seats. They can’t change after publishing.</label>
        </>
      )}
    </Panel>
  );
}
