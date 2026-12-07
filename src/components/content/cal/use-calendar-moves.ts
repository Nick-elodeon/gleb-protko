'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { dayKeyInZone } from '@/lib/content/cal/zone';
import { canMove, movedPlannedAtInZone } from '@/lib/content/cal/range';
import { clock, minutesOfDay } from '@/lib/content/cal/day-layout';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { CalKey } from '@/lib/content/cal/text';
import type { CalendarState } from './use-calendar';

export const UNDO_MS = 8_000;
export type MoveNotice = { tone: 'ok' | 'error'; key: CalKey; /** the day the text speaks of */ day?: string };
/** `startedAt` identifies this undo (the bar of the toast restarts only for a new one); `expiresAt` moves later while the person holds the toast with the pointer or the keyboard. */
export type MoveUndo = { key: string; title: string; toDay: string; fromDay: string; startedAt: number; expiresAt: number };

type Calendar = Pick<CalendarState, 'data' | 'mutate' | 'reload' | 'zone' | 'nowMs'>;
const failKey: Record<string, CalKey> = { PAST: 'cal.move.past', TOO_SOON: 'cal.move.soon', NOT_MOVABLE: 'cal.move.locked', THREADS_WEEK: 'cal.move.week', BAD_DAY: 'cal.move.fail' };
const conflictKey: Record<string, CalKey> = { TOO_LATE: 'cal.move.soon', THREADS_WEEK: 'cal.move.week', LOCKED: 'cal.move.locked', STALE: 'cal.move.stale' };

type Sent = { ok: true } | { ok: false; status: number };
async function post(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<Response> {
  return fetch(url, { method, credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
}

/**
 * The write of one move, by kind of entry. An idea goes through the plan (day and time of the display zone); a post that is only planned gets a new time;
 * a post that stands in the schedule is taken off it and put back at the new moment (the person confirmed it before this runs).
 */
async function send(entry: CalendarEntry, next: Date, dayKey: string, zone: string, timeSet?: boolean): Promise<Sent> {
  if (entry.move === 'idea' && entry.ideaId) {
    const answer = await post('/api/content/plan', 'POST', { action: 'move', id: entry.ideaId, date: dayKey, time: clock(minutesOfDay(next.toISOString(), zone)), ...(timeSet !== undefined ? { timeSet } : {}) });
    return answer.ok ? { ok: true } : { ok: false, status: answer.status };
  }
  if (entry.move === 'publication' && entry.contentId) {
    const url = `/api/posts/${encodeURIComponent(entry.contentId)}`;
    if (entry.live) {
      const off = await post(url, 'POST', { action: 'unschedule' });
      if (!off.ok) return { ok: false, status: off.status };
      const on = await post(url, 'POST', { action: 'approve', when: next.toISOString() });
      return on.ok ? { ok: true } : { ok: false, status: on.status === 409 ? 500 : on.status };
    }
    const answer = await post(url, 'PATCH', { scheduledAt: next.toISOString() });
    return answer.ok ? { ok: true } : { ok: false, status: answer.status };
  }
  return { ok: false, status: 400 };
}

/**
 * Moving an entry to another day. The card jumps at once; a refusal puts it back and says why, a conflict (409) puts it back and
 * loads the real state, and for eight seconds after a move one press brings the old date back. One move per entry at a time.
 */
export function useCalendarMoves(calendar: Calendar) {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<MoveNotice | null>(null);
  const [undo, setUndo] = useState<MoveUndo | null>(null);
  const dataRef = useRef(calendar.data);
  useEffect(() => { dataRef.current = calendar.data; }, [calendar.data]);
  const busy = useRef(new Set<string>());
  const undoAt = useRef(new Map<string, string>());
  /** The entries whose last move chose a time (the day view): «Вернуть» puts the time back too. */
  const undoTimed = useRef(new Set<string>());
  /** An idea that was put on an hour: whether it stood on an hour before, so «Вернуть» gives back «На день» or the old hour. */
  const undoWasTimed = useRef(new Map<string, boolean>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const undoRef = useRef(undo);
  useEffect(() => { undoRef.current = undo; }, [undo]);
  /** When the person took hold of the toast (pointer over it, or the focus in it); null when nobody holds it. WCAG 2.2.1: a limit that can be paused. */
  const heldAt = useRef<number | null>(null);

  /** Pauses «Вернуть» while the toast is held and gives back the time that was left when it is let go. */
  const holdUndo = useCallback((held: boolean) => {
    if (held) {
      if (heldAt.current !== null) return;
      heldAt.current = Date.now();
      clearTimeout(timer.current);
      return;
    }
    if (heldAt.current === null) return;
    const pausedFor = Date.now() - heldAt.current;
    heldAt.current = null;
    const current = undoRef.current;
    if (!current) return;
    const expiresAt = current.expiresAt + pausedFor;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setUndo(null), Math.max(0, expiresAt - Date.now()));
    setUndo({ ...current, expiresAt });
  }, []);

  const setBusy = (key: string, on: boolean) => { if (on) busy.current.add(key); else busy.current.delete(key); setPending(new Set(busy.current)); };
  const put = useCallback((key: string, patch: Partial<CalendarEntry>) => {
    calendar.mutate((current) => ({ ...current, entries: current.entries.map((item) => (item.key === key ? { ...item, ...patch } : item)) }));
  }, [calendar]);

  const move = useCallback(async (key: string, dayKey: string, options: { exactAt?: string; undone?: boolean; /** the move names a time of day (a publication then goes to that time, not only to that day) */ timed?: boolean; /** an idea: the time of day is the person's choice (true) or is taken back (false); left out, the flag stays */ timeSet?: boolean } = {}) => {
    const entry = dataRef.current?.entries.find((item) => item.key === key);
    if (!entry || busy.current.has(key)) return;
    const zone = calendar.zone.zone;
    const verdict = canMove(entry, dayKey, { now: new Date(calendar.nowMs()), zone, ...(options.exactAt ? { at: new Date(options.exactAt) } : {}) });
    if (!verdict.ok) { setNotice({ tone: 'error', key: failKey[verdict.reason] ?? 'cal.move.fail' }); return; }
    const fromDay = dayKeyInZone(new Date(entry.at), zone);
    const flagChanges = entry.move === 'idea' && options.timeSet !== undefined && options.timeSet !== entry.timed;
    if (fromDay === dayKey && !flagChanges && (!options.exactAt || new Date(options.exactAt).getTime() === new Date(entry.at).getTime())) return;
    const next = options.exactAt ? new Date(options.exactAt) : movedPlannedAtInZone(entry.at, dayKey, zone);

    const before = { at: entry.at, rev: entry.rev, timed: entry.timed };
    const flag = entry.move === 'idea' && options.timeSet !== undefined ? { timed: options.timeSet } : {};
    put(key, { at: next.toISOString(), ...flag });
    setBusy(key, true);
    setNotice(null);
    try {
      const sent = await send(entry, next, dayKey, zone, options.timeSet);
      if (!sent.ok) {
        put(key, before);
        if (sent.status === 409) { setNotice({ tone: 'error', key: 'cal.move.stale' }); void calendar.reload(); } else setNotice({ tone: 'error', key: 'cal.move.fail' });
        return;
      }
      put(key, { at: next.toISOString(), rev: next.toISOString(), ...flag });
      // a post is re-read (its card may change state); an idea that moves with its post shows the post where it is now
      if (entry.move === 'publication' || entry.fromIdea) void calendar.reload();
      setNotice({ tone: 'ok', key: options.undone ? 'cal.move.undone' : 'cal.move.toast', day: dayKey });
      clearTimeout(timer.current);
      if (options.undone) setUndo(null);
      else {
        setUndo({ key, title: entry.title, toDay: dayKey, fromDay, startedAt: Date.now(), expiresAt: Date.now() + UNDO_MS });
        // a toast that is already held (the pointer still rests on it) starts its eight seconds when it is let go
        if (heldAt.current !== null) heldAt.current = Date.now(); else timer.current = setTimeout(() => setUndo(null), UNDO_MS);
      }
      // keep the exact old instant for ideas and Reels so «Вернуть» restores the time of day as well
      undoAt.current.set(key, entry.at);
      if (options.timed) undoTimed.current.add(key); else undoTimed.current.delete(key);
      if (entry.move === 'idea' && options.timeSet !== undefined) undoWasTimed.current.set(key, entry.timed); else undoWasTimed.current.delete(key);
    } catch {
      // the network failed before an answer: the card goes back and the person is told to try again
      put(key, before);
      setNotice({ tone: 'error', key: 'cal.move.fail' });
    } finally {
      setBusy(key, false);
    }
  }, [calendar, put]);

  const runUndo = useCallback(async () => {
    if (!undo || (heldAt.current === null && Date.now() > undo.expiresAt)) { setUndo(null); return; }
    const entry = dataRef.current?.entries.find((item) => item.key === undo.key);
    const timed = undoTimed.current.has(undo.key);
    const exactAt = entry && (entry.move !== 'publication' || timed) ? undoAt.current.get(undo.key) : undefined;
    // an idea that was put on an hour goes back to where it stood: «На день», or the hour it had
    const timeSet = entry?.move === 'idea' ? undoWasTimed.current.get(undo.key) : undefined;
    await move(undo.key, undo.fromDay, { undone: true, exactAt, timed, ...(timeSet !== undefined ? { timeSet } : {}) });
  }, [move, undo]);

  return { move, pending, notice, clearNotice: () => setNotice(null), undo, runUndo, holdUndo };
}
