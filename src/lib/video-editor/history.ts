/** Undo / redo for the editor document: plain immutable snapshots (documents are small). */
export type History<T> = { past: T[]; present: T; future: T[] };
export const HISTORY_LIMIT = 100;

export const historyOf = <T,>(present: T): History<T> => ({ past: [], present, future: [] });

export function commit<T>(h: History<T>, next: T, limit = HISTORY_LIMIT): History<T> {
  if (Object.is(next, h.present)) return h;
  return { past: [...h.past, h.present].slice(-limit), present: next, future: [] };
}
export const canUndo = <T,>(h: History<T>) => h.past.length > 0;
export const canRedo = <T,>(h: History<T>) => h.future.length > 0;
export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past.at(-1)!, future: [h.present, ...h.future] };
}
export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) };
}

/** A change that is not an undo step yet (a drag in progress): the present moves, the past stays. */
export function setLive<T>(h: History<T>, next: T): History<T> {
  return Object.is(next, h.present) ? h : { ...h, present: next };
}
/** The end of a live change: one undo step back to `before`, if anything changed since. */
export function commitSince<T>(h: History<T>, before: T, limit = HISTORY_LIMIT): History<T> {
  if (Object.is(before, h.present)) return h;
  return { past: [...h.past, before].slice(-limit), present: h.present, future: [] };
}
