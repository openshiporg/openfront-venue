'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { label } from '../../lib/format';
import { chartCapacity, fingerprint, gapProblem, rowSummary, sellable, type Chart, type ChartRef } from '../lib/chart-plan';
import { addSeats, addSection, checkRoom, copySections, createDraft, draftOutcome, editSection, loadChart, publishDraft, readDraftHold, Refused, sectionOutcome, Unconfirmed, withdrawDraft, Withdrawn, withdrawSection, type Claim, type SectionOutcome } from '../lib/chart-store';
import { describeSection, readSectionHold, type SectionCommand } from '../lib/section-command';
import { CopyForm, NameForm, PublishForm, SeatForm, SectionForm } from './ChartForms';
import styles from './room-surface.module.css';

export type ChartSummary = ChartRef & { sections: { id: string; name: string; kind: string; capacity: number }[] };
type Mode = { form: 'new' | 'section' | 'copy' | 'publish' } | { form: 'edit' | 'seats'; sectionId: string } | null;

/**
 * One change per room may be outstanding. Its hold is stored and verified before anything is sent, and is released only
 * by its own token once its outcome is proven. Memory outlives a remount, and wins if storage is changed or cleared.
 * A chart creation, section edit or seat batch is held by its full request, so any later page can look up its receipt.
 * Adding a section and publishing have no receipt: their tokens are opaque, and only the page that sent them can settle them.
 * Until a full request is ready, the room is reserved in memory only: nothing has been sent, so nothing is stored.
 * Memory only ever keeps the room paused. Looking up, withdrawing or settling a change needs its original stored record.
 */
type Hold = { token: string; unconfirmed: Unconfirmed | null };
const outstanding = new Map<string, Hold>();
const settled = new Set<string>();
const watchers = new Set<() => void>();
const settledKey = (key: string) => `${key}:settled`;
/** Tokens put back into storage from memory. They keep the room paused, here and in later pages, but never allow recovery. */
const restored = new Set<string>();
const restoredKey = (key: string) => `${key}:restored`;
const LOST_RECORD = 'This browser’s record of the earlier change was replaced, cleared or can’t be read, so that change can’t be checked or withdrawn from here. Editing stays paused.';
let reservations = 0;

/** Why a change can't be recovered from here: settled in another view, or its record is gone. */
const notHeld = (token: string) => settled.has(token) ? 'That request was already resolved. Check the charts above before you continue.' : LOST_RECORD;

/** `false` means storage can't be read, which is not the same as empty. */
function readStored(key: string): string | null | false { try { return window.localStorage.getItem(key); } catch { return false; } }

function storeHold(key: string, token: string): boolean {
  try { window.localStorage.setItem(key, token); } catch { return false; }
  return readStored(key) === token;
}

/** Storage must read as empty, or as a change already settled here. Anything else is never overwritten. */
function isFree(key: string): boolean {
  const stored = readStored(key);
  return stored === null || (stored !== false && settled.has(stored));
}

/** Marked as restored first, so the copy can never be mistaken for the original record. If that fails, only memory holds it. */
function restoreHold(key: string, token: string) {
  restored.add(token);
  if (storeHold(restoredKey(key), token)) storeHold(key, token);
}

/** Removes a settled change's own record. Any other record is left alone. */
function dropStored(key: string, token: string) {
  try {
    if (window.localStorage.getItem(key) === token) window.localStorage.removeItem(key);
    if (window.localStorage.getItem(restoredKey(key)) === token) window.localStorage.removeItem(restoredKey(key));
  } catch { /* This page remembers the token as settled; a later page stays paused. */ }
}

function currentHold(key: string): Hold | null {
  const known = outstanding.get(key);
  if (known) {
    // The page that sent a change puts its hold back if storage was cleared, so later pages stay paused too.
    if (known.unconfirmed && readStored(key) === null) restoreHold(key, known.token);
    return known;
  }
  const token = readStored(key);
  if (typeof token !== 'string' || settled.has(token)) return null;
  const found: Hold = { token, unconfirmed: null };
  outstanding.set(key, found);
  return found;
}

function forget(key: string, token: string) {
  settled.add(token);
  if (outstanding.get(key)?.token === token) outstanding.delete(key);
}

/** Turns a memory-only reservation into a stored hold. Refuses if another tab's change took the room meanwhile. */
function claimHold(key: string, reservation: string, next: string): boolean {
  if (outstanding.get(key)?.token !== reservation || !isFree(key)) return false;
  if (!storeHold(key, next)) { releaseHold(key, next); return false; }
  outstanding.set(key, { token: next, unconfirmed: null });
  watchers.forEach((notify) => notify());
  return true;
}

/** Moves this change's own hold on to its next write, whose record must be stored before that write is sent. */
function replaceHold(key: string, token: string, next: string): boolean {
  if (outstanding.get(key)?.token !== token || readStored(key) !== token) return false;
  if (!storeHold(key, next)) { releaseHold(key, next); return false; }
  outstanding.set(key, { token: next, unconfirmed: null });
  releaseHold(key, token);
  return true;
}

/**
 * A change may be looked up, withdrawn or settled only while it is both this page's hold and the original stored record.
 * Replaced, missing, unreadable or restored from memory all count as no.
 */
const stillHeld = (key: string, token: string) => () => {
  if (outstanding.get(key)?.token !== token || restored.has(token) || readStored(key) !== token) return false;
  const copy = readStored(restoredKey(key));
  return copy !== false && copy !== token;
};

/** Only for a proven outcome, or when nothing is in doubt. Never touches another change's hold. */
function releaseHold(key: string, token: string) {
  forget(key, token);
  try {
    // Tells other tabs this exact change is settled; a hold that merely vanishes proves nothing to them.
    // Sent before the record goes, so they don't see it vanish first and put it back.
    window.localStorage.setItem(settledKey(key), token);
    window.localStorage.removeItem(settledKey(key));
  } catch { /* Other tabs stay paused. */ }
  dropStored(key, token);
  watchers.forEach((notify) => notify());
}

const statusClass = (status: string) => status === 'published' ? styles.positive : status === 'draft' ? styles.draft : 'text-muted-foreground';

/** One room's charts: list, draft editing, publishing and copying. Every change is an explicit submit. */
export function ChartBuilder({ room, charts, canManage }: { room: { id: string; name: string }; charts: ChartSummary[]; canManage: boolean }) {
  const router = useRouter();
  const [chart, setChart] = useState<Chart | null>(null);
  const [mode, setMode] = useState<Mode>(null);
  const [target, setTarget] = useState<Chart | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const working = useRef(false);
  const publishKey = useRef({ print: '', key: '' });
  const holdKey = `room-chart-change:${room.id}`;
  const [hold, setHold] = useState<Hold | null>(outstanding.get(holdKey) ?? null);
  const [reviewed, setReviewed] = useState<ChartRef[] | null>(null);
  // The exact hold whose withdrawal is being confirmed.
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  // Moves on whenever a section request is settled by its receipt, so an open form needs a new check even if nothing changed.
  const [round, setRound] = useState(0);
  const unconfirmed = hold?.unconfirmed;
  const creation = readDraftHold(hold?.token, room.id);
  const command = readSectionHold(hold?.token, room.id);
  // What the held request would do, when it can be looked up and withdrawn.
  const request = creation ? `create ${creation.input.name} v${creation.input.expectedVersion}` : command ? describeSection(command) : '';
  const doubt = Boolean(hold);
  const locked = busy || doubt;
  const syncHold = () => {
    if (working.current) return;
    const next = currentHold(holdKey);
    setHold(next);
    if (!next) setReviewed(null);
  };

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === settledKey(holdKey) && e.newValue) {
        forget(holdKey, e.newValue);
        dropStored(holdKey, e.newValue);
        setRound((n) => n + 1);
      }
      syncHold();
    };
    // Listen before the first read, so a release in between is not missed.
    window.addEventListener('storage', onStorage);
    watchers.add(syncHold);
    syncHold();
    return () => { window.removeEventListener('storage', onStorage); watchers.delete(syncHold); };
  }, [holdKey]);

  useEffect(() => {
    if (!busy && !unconfirmed) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy, unconfirmed]);

  // During a copy the open chart is the source; saved progress belongs to the target draft.
  const receive = (c: Chart) => { if (mode?.form === 'copy' && chart && c.id !== chart.id) setTarget(c); else setChart(c); };

  /** `claims` is for tasks that store their own full request before each write. All others are held from the start. */
  async function run(task: (claim: Claim) => Promise<Chart>, done: string, write = true, claims = false) {
    if (working.current) return;
    let token = '';
    let held = false;
    if (write) {
      // Read the hold now, not from the render this callback came from.
      const earlier = currentHold(holdKey);
      if (earlier) { setHold(earlier); return; }
      token = claims ? `reservation:${++reservations}` : crypto.randomUUID();
      if (!isFree(holdKey) || (!claims && !storeHold(holdKey, token))) {
        if (!claims) releaseHold(holdKey, token);
        syncHold();
        setError('Nothing was sent. This browser could not keep a record of the change, which prevents saving it twice. Allow site storage for this site, then try again.');
        return;
      }
      held = !claims;
      outstanding.set(holdKey, { token, unconfirmed: null });
    }
    const claim: Claim = (next) => {
      if (!held) {
        if (!claimHold(holdKey, token, next)) throw new Refused('Nothing was sent. Another change to this room’s charts started first, or this browser could not keep a record of this one. Check the charts above, allow site storage for this site, then try again.');
        held = true;
      } else if (!replaceHold(holdKey, token, next)) throw new Refused('The next change was not sent. This browser could not keep a record of it, which prevents saving it twice. Check the charts above, allow site storage for this site, then try again.');
      token = next;
      return stillHeld(holdKey, next);
    };
    let known = true;
    working.current = true;
    setBusy(true); setError(''); setNote(''); setWithdrawing(null);
    try {
      setChart(await task(claim));
      setMode(null); setTarget(null); setNote(done);
    } catch (e) {
      if (e instanceof Unconfirmed && settled.has(token)) {
        // Its receipt was read elsewhere first. A newer change may hold the room now, so leave that alone.
        setRound((n) => n + 1);
        setError('That request was already resolved. Check the charts above before you continue.');
      } else if (e instanceof Unconfirmed) {
        known = false;
        outstanding.set(holdKey, { token, unconfirmed: e });
        setReviewed(null);
        watchers.forEach((notify) => notify());
      }
      else {
        if (e instanceof Refused && e.chart) receive(e.chart);
        if (e instanceof Withdrawn) setRound((n) => n + 1);
        setError(e instanceof Error ? e.message : 'Something went wrong. Reload the page.');
      }
    } finally {
      if (write && known) {
        if (held) releaseHold(holdKey, token);
        else { forget(holdKey, token); watchers.forEach((notify) => notify()); }
      }
      working.current = false;
      setBusy(false);
      syncHold();
      if (write) router.refresh();
    }
  }

  /** A creation's receipt settles that creation only. A copy's sections and seats are never counted as saved by it. */
  function settleCreation(token: string, result: Awaited<ReturnType<typeof draftOutcome>>, withdrawn: boolean): boolean {
    const made = readDraftHold(token, room.id);
    if (!made || result.state === 'UNKNOWN' || !stillHeld(holdKey, token)()) return false;
    const name = `${made.input.name} v${made.input.expectedVersion}`;
    releaseHold(holdKey, token);
    setReviewed(null);
    if (result.state === 'FENCED') {
      setNote(`${name} was not created, and that request can no longer create it.`);
      return true;
    }
    const already = withdrawn ? `${name} had already been created, so it was not withdrawn.` : `${name} was created.`;
    if (made.copyOf && mode?.form === 'copy' && chart?.id === made.copyOf) {
      setTarget(result.chart);
      setNote(`${already} The copy is not finished. Check what is missing, then submit again.`);
    } else {
      setMode(null); setTarget(null); setChart(result.chart);
      setNote(made.copyOf ? `${already} The copy may not be finished. To finish it, open the original chart, choose Copy, then copy into this draft.` : `${already} Check it before you continue.`);
    }
    return true;
  }

  /** Settles one edit or seat batch only. Work left over is never continued from here: it needs a new check and submit. */
  function settleSection(token: string, made: SectionCommand, result: SectionOutcome, withdrawn: boolean): boolean {
    if (result.state === 'UNKNOWN' || !stillHeld(holdKey, token)()) return false;
    releaseHold(holdKey, token);
    setReviewed(null);
    setRound((n) => n + 1);
    const latest = result.chart;
    if (mode?.form === 'copy' && target?.id === latest.id) setTarget(latest);
    else {
      if (chart?.id !== latest.id || mode?.form !== 'seats') { setMode(null); setTarget(null); }
      setChart(latest);
    }
    const what = `The request to ${describeSection(made)}`;
    if (result.state === 'FENCED') setNote(`${what} was withdrawn. It was not saved and never will be. Check the latest before you submit again.`);
    else {
      const saved = withdrawn ? `${what} had already been saved, so it was not withdrawn.` : `${what} was saved.`;
      setNote(`${saved} ${result.exact && result.rest ? 'It covers only that request. Check whether anything is missing before you continue.' : 'The draft has changed since then. Check the latest before you continue.'}`);
    }
    return true;
  }

  /** Sent only from the confirmation, and only for the request it named. */
  async function withdraw(token: string) {
    if (working.current) return;
    const current = currentHold(holdKey);
    const made = readDraftHold(token, room.id);
    const section = readSectionHold(token, room.id);
    if ((!made && !section) || current?.token !== token) { setWithdrawing(null); setHold(current); return; }
    const held = stillHeld(holdKey, token);
    if (!held()) { setWithdrawing(null); setNote(''); setError(notHeld(token)); return; }
    working.current = true;
    setBusy(true); setError(''); setNote('');
    try {
      const resolved = section ? settleSection(token, section, await withdrawSection(section, held), true)
        : made ? settleCreation(token, await withdrawDraft(made.input, held), true) : false;
      if (!resolved) setError(held() ? 'The withdrawal is not confirmed. Editing stays paused.' : notHeld(token));
      router.refresh();
    } catch { setError('The withdrawal is not confirmed. Editing stays paused. Check your connection, and that you are signed in as the manager who sent the request.'); }
    finally { setWithdrawing(null); working.current = false; setBusy(false); syncHold(); }
  }

  /** Reads only. Releases the hold only when this exact change is proven; otherwise it shows what is saved and stays paused. */
  async function checkAgain() {
    if (working.current) return;
    const checking = currentHold(holdKey);
    if (!checking) { setHold(null); return; }
    const held = stillHeld(holdKey, checking.token);
    if (!held()) { setHold(checking); setWithdrawing(null); setNote(''); setError(notHeld(checking.token)); return; }
    working.current = true;
    setBusy(true); setError(''); setWithdrawing(null);
    const made = readDraftHold(checking.token, room.id);
    const section = readSectionHold(checking.token, room.id);
    try {
      const resolved = section ? settleSection(checking.token, section, await sectionOutcome(section, held), false)
        : made ? settleCreation(checking.token, await draftOutcome(made.input, held), false) : false;
      const saved = !made && !section && checking.unconfirmed ? await checking.unconfirmed.check() : null;
      if (resolved) {
        // The result has been shown.
      } else if (!held()) {
        setError(notHeld(checking.token));
      } else if (saved) {
        releaseHold(holdKey, checking.token);
        receive(saved);
        setReviewed(null);
        const partial = mode?.form === 'copy' || mode?.form === 'seats';
        if (!partial) setMode(null);
        setNote(partial ? 'That part is saved. Check what is missing, then submit again.' : 'That change is saved. Check the chart before you continue.');
      } else {
        const saved = await checkRoom(room.id);
        const open = mode?.form === 'copy' && target ? target.id : chart?.id;
        const latest = open && held() ? await loadChart(open) : null;
        if (held()) {
          if (latest) receive(latest);
          setReviewed(saved);
        } else setError(notHeld(checking.token));
      }
      router.refresh();
    } catch { setError(`The chart still can’t be read. Check your connection${made || section ? ', and that you are signed in as the manager who sent the request' : ''}, then check again.`); }
    finally { working.current = false; setBusy(false); syncHold(); }
  }

  const show = (next: Mode) => { setMode(next); setError(''); setNote(''); setTarget(null); };
  const close = () => { setChart(null); show(null); };
  /** Reads the whole draft, so what is checked in the form is exactly what the copy is held to. */
  async function chooseTarget(id: string) {
    if (working.current) return;
    setTarget(null); setError('');
    if (!id) return;
    working.current = true;
    setBusy(true);
    try {
      const c = await loadChart(id);
      if (c.room.id !== room.id || c.status !== 'draft') throw new Error('Choose a draft in this room. Reload the page to see the latest charts.');
      setTarget(c);
    } catch (e) { setError(e instanceof Error ? e.message : 'That draft could not be read. Reload the page.'); }
    finally { working.current = false; setBusy(false); syncHold(); }
  }
  const publish = (c: Chart) => {
    const print = fingerprint(c);
    if (publishKey.current.print !== print) publishKey.current = { print, key: crypto.randomUUID() };
    return publishDraft(c, publishKey.current.key);
  };

  const draft = canManage && chart?.status === 'draft';
  const common = { disabled: locked, paused: doubt && !busy, onCancel: () => show(null) };
  const section = chart && mode && 'sectionId' in mode ? chart.sections.find((s) => s.id === mode.sectionId) : undefined;
  const drafts: ChartRef[] = charts.filter((c) => c.status === 'draft' && c.id !== chart?.id);
  if (target && !drafts.some((d) => d.id === target.id)) drafts.push(target);

  return (
    <div className="border-t">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <h3 className="text-[13px] font-medium text-muted-foreground">Seating charts</h3>
        {canManage ? <Button size="sm" variant="outline" className="min-h-11" disabled={locked} onClick={() => { setChart(null); show({ form: 'new' }); }}>New chart</Button> : null}
      </div>
      {charts.length ? (
        <ul className="divide-y border-t">
          {charts.map((c) => (
            <li key={c.id} className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm ${chart?.id === c.id ? styles.selected : ''}`}>
              <div className="min-w-0">
                <span className="font-medium">{c.name || 'Unnamed chart'} v{c.version}</span> <span className={`text-[13px] font-medium ${statusClass(c.status)}`}>{label(c.status)}</span>
                <p className="break-words text-[13px] text-muted-foreground">{c.sections.map((s) => `${s.name} ${s.kind === 'ga' ? 'GA' : 'reserved'}${s.kind === 'ga' || c.status !== 'draft' ? ` ${s.capacity}` : ''}`).join(', ') || 'No sections yet'}</p>
              </div>
              <Button size="sm" variant="outline" className="min-h-11" disabled={busy} aria-label={`${canManage && c.status === 'draft' ? 'Edit' : 'View'} ${c.name} version ${c.version} in ${room.name}`} onClick={() => { close(); void run(() => loadChart(c.id), '', false); }}>{canManage && c.status === 'draft' ? 'Edit draft' : 'View'}</Button>
            </li>
          ))}
        </ul>
      ) : <p className="border-t px-4 py-3 text-sm text-muted-foreground">No charts yet. A room needs a published chart before a show can be confirmed in it.</p>}

      <div aria-live="polite" className="text-sm">
        {busy ? <p className="border-t px-4 py-3 text-muted-foreground">Working…{target && !doubt ? ` ${target.name} v${target.version} is being filled.` : ''}</p> : null}
        {!busy && note ? <p className={`border-t px-4 py-3 ${styles.positive}`}>{note}</p> : null}
      </div>
      {error ? <p role="alert" className="border-t px-4 py-3 text-sm text-destructive">{error}</p> : null}
      {doubt && canManage ? (
        <div role="alert" className={`${styles.warning} flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm`}>
          <p className="min-w-0 flex-1 basis-60">{unconfirmed?.message || (request ? `A request to ${request} may have been sent, and its result is not confirmed.` : '') || 'An earlier change to this room’s charts may have been sent, and its result is not confirmed.'} {reviewed ? `Charts saved now: ${reviewed.map((c) => `${c.name} v${c.version} (${label(c.status)})`).join(', ') || 'none'}. This does not prove what happened to the change, and it could still appear later. Editing this room’s charts stays paused. You can still view them.` : 'Editing is paused so nothing is saved twice.'}</p>
          <Button size="sm" variant="outline" className="min-h-11 text-foreground" disabled={busy} onClick={checkAgain}>Check again</Button>
          {request && hold && withdrawing !== hold.token ? <Button size="sm" variant="outline" className="min-h-11 text-foreground" disabled={busy} onClick={() => setWithdrawing(hold.token)}>Withdraw request</Button> : null}
          {request && hold && withdrawing === hold.token ? (
            <div role="group" aria-label={`Withdraw the request to ${request}?`} className="basis-full space-y-2">
              <p>Withdraw the request to {request}? If it has not been saved, it never will be. If it already was, it stays and the latest chart opens here. This can’t be undone.</p>
              <div className="flex flex-wrap gap-2">
                <Button autoFocus size="sm" variant="outline" className="min-h-11 text-foreground" disabled={busy} onClick={() => setWithdrawing(null)}>Keep waiting</Button>
                <Button size="sm" variant="destructive" className="min-h-11" disabled={busy} onClick={() => withdraw(hold.token)}>Withdraw permanently</Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {mode?.form === 'new' ? <NameForm {...common} title={`New chart for ${room.name}`} submit="Create draft" initial="" onSave={(name) => run((claim) => createDraft(room.id, name, claim), 'Draft created. Add its sections next.', true, true)} /> : null}

      {chart ? (
        <section aria-label={`${chart.name} version ${chart.version}`} className="border-t">
          <div className="flex flex-wrap items-start justify-between gap-3 p-4">
            <div>
              <h3 className="text-base font-medium">{chart.name} v{chart.version} <span className={`text-[13px] ${statusClass(chart.status)}`}>{label(chart.status)}</span></h3>
              <p className="text-[13px] tabular-nums text-muted-foreground">{chartCapacity(chart)} of {chart.room.capacity} licensed places{chart.status === 'draft' ? '' : '. Copy this chart to change it.'}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {draft ? <>
                <Button size="sm" className="min-h-11" disabled={locked} onClick={() => show({ form: 'publish' })}>Review and publish</Button>
                <Button size="sm" variant="outline" className="min-h-11" disabled={locked} onClick={() => show({ form: 'section' })}>Add section</Button>
              </> : null}
              {canManage && chart.sections.length ? <Button size="sm" variant="outline" className="min-h-11" disabled={locked} onClick={() => show({ form: 'copy' })}>Copy</Button> : null}
              <Button size="sm" variant="ghost" className="min-h-11" disabled={busy} onClick={close}>Close</Button>
            </div>
          </div>
          {chart.sections.length ? (
            <ul className="divide-y border-t">
              {chart.sections.map((s) => (
                <li key={s.id} className="px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div><span className="font-medium">{s.name || 'Unnamed section'}</span> <span className="tabular-nums text-muted-foreground">{s.kind === 'ga' ? `general admission, ${s.capacity} places` : `reserved, ${sellable(s)} for sale of ${s.seats.length} seats`}</span></div>
                    {draft && s.gaps ? <p className="text-[13px] text-muted-foreground">{gapProblem(s)}</p> : null}
                    {draft && !s.gaps ? <div className="flex flex-wrap gap-2">
                      {!s.seats.length ? <Button size="sm" variant="outline" className="min-h-11" aria-label={`Edit ${s.name}`} disabled={locked} onClick={() => show({ form: 'edit', sectionId: s.id })}>Edit</Button> : null}
                      {s.kind === 'reserved' ? <Button size="sm" variant="outline" className="min-h-11" aria-label={`Add seats to ${s.name}`} disabled={locked} onClick={() => show({ form: 'seats', sectionId: s.id })}>Add seats</Button> : null}
                    </div> : null}
                  </div>
                  {s.seats.length ? (
                    <details className="mt-1">
                      <summary className="flex min-h-11 cursor-pointer items-center text-[13px] text-muted-foreground">Show rows and seats</summary>
                      <dl className="space-y-1 text-[13px]">{rowSummary(s.seats).map((r) => <div key={r.row} className="flex gap-3"><dt className="w-10 shrink-0 font-medium">{r.row}</dt><dd className="min-w-0 break-words tabular-nums">{r.text}</dd></div>)}</dl>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : <p className="border-t p-4 text-sm text-muted-foreground">No sections yet. Add a general admission area or a block of reserved seats.</p>}

          {draft && mode?.form === 'section' ? <SectionForm key={chart.managerId} {...common} onError={setError} onSave={(v) => run(() => addSection(chart, v), v.kind === 'ga' ? 'Section added.' : 'Section added. Add its seats next.')} /> : null}
          {draft && section && mode?.form === 'edit' ? <SectionForm key={`${round} ${fingerprint(chart)}`} {...common} section={section} onError={setError} onSave={(v) => run((claim) => editSection(chart, section.id, v, claim), 'Section saved.', true, true)} /> : null}
          {draft && section && mode?.form === 'seats' ? <SeatForm key={section.id} {...common} round={round} chart={chart} section={section} onSave={(seats) => run((claim) => addSeats(chart, section.id, seats, setChart, claim), `${seats.length} seats saved.`, true, true)} /> : null}
          {canManage && mode?.form === 'copy' ? <CopyForm key={chart.id} {...common} round={round} source={chart} drafts={drafts} target={target} onTarget={(id) => void chooseTarget(id)} onSave={(ids) => run((claim) => copySections(chart, target, ids, setTarget, claim), 'Copy complete. Check the draft, then publish it.', true, true)} /> : null}
          {draft && mode?.form === 'publish' ? <PublishForm key={fingerprint(chart)} {...common} chart={chart} onSave={() => run(() => publish(chart), 'Chart published. It can now be chosen when confirming a hold.')} /> : null}
        </section>
      ) : null}
    </div>
  );
}
