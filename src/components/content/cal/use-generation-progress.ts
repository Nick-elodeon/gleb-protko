'use client';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';

/** How often the page asks how far the carousels in the making are (T9): a tab nobody looks at asks nothing. */
export const PROGRESS_POLL_MS = 5_000;
/** The server answers for at most this many ids at once. */
export const PROGRESS_MAX_IDS = 50;
/** A carousel the server calls finished that the calendar still shows as «создаётся» is asked about again after this long (the page may have loaded between the two writes). */
export const SETTLE_RETRY_MS = 15_000;
const REQUEST_TIMEOUT_MS = 10_000;

export type ProgressTarget = { key: string; contentId: string };
export type ProgressItem = { id: string; progress: number; done: boolean };

/** entry key → percent of the carousel that is being made; chips read it, nobody else needs to pass it down. */
export const ProgressContext = createContext<Readonly<Record<string, number>>>({});
export const useEntryProgress = (key: string): number | undefined => useContext(ProgressContext)[key];

async function ask(ids: readonly string[], signal: AbortSignal): Promise<{ items: ProgressItem[]; retryAfter: number | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onOuter = () => controller.abort();
  signal.addEventListener('abort', onOuter);
  try {
    const url = `/api/content/calendar/progress?${new URLSearchParams({ ids: ids.join(',') })}`;
    const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
    if (response.status === 429) return { items: [], retryAfter: Math.max(1, Number(response.headers.get('retry-after')) || 10) };
    if (!response.ok) throw new Error('PROGRESS_UNAVAILABLE');
    const body = await response.json() as { items?: ProgressItem[] };
    return { items: Array.isArray(body.items) ? body.items : [], retryAfter: null };
  } finally { clearTimeout(timer); signal.removeEventListener('abort', onOuter); }
}

/**
 * CAL-2 Z5 (K7): the percent of every carousel that is being made, once in five seconds while the tab is in front. With nothing being made it asks nothing.
 * A carousel the server calls finished (or no longer visible to this person) is reported once through `onSettled`; the page then reloads the calendar,
 * where it is a draft or a review. A failed question keeps the last numbers and tries again at the next beat (`unavailable` says so).
 */
export function useGenerationProgress({ targets, onSettled }: { targets: readonly ProgressTarget[]; onSettled: (keys: string[]) => void }) {
  const [percent, setPercent] = useState<Record<string, number>>({});
  const [unavailable, setUnavailable] = useState(false);
  const wanted = useMemo(() => targets.slice(0, PROGRESS_MAX_IDS), [targets]);
  const idsKey = wanted.map((target) => `${target.key}=${target.contentId}`).join('|');
  const settled = useRef(new Map<string, number>());
  const latest = useRef({ onSettled, wanted });
  useEffect(() => { latest.current = { onSettled, wanted }; });

  useEffect(() => {
    const list = latest.current.wanted;
    if (!list.length) return;
    const byId = new Map(list.map((target) => [target.contentId, target.key]));
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const schedule = (ms: number) => {
      clearTimeout(timer);
      if (stopped || document.visibilityState !== 'visible') return;
      timer = setTimeout(() => { void beat(); }, ms);
    };
    const beat = async () => {
      let next = PROGRESS_POLL_MS;
      try {
        const answer = await ask([...byId.keys()], controller.signal);
        if (stopped) return;
        if (answer.retryAfter) next = Math.max(PROGRESS_POLL_MS, answer.retryAfter * 1000);
        else {
          setUnavailable(false);
          const seen = new Set<string>();
          const fresh: Record<string, number> = {};
          const done: string[] = [];
          for (const item of answer.items) {
            const key = byId.get(item.id);
            if (!key) continue;
            seen.add(item.id);
            if (item.done) done.push(key); else fresh[key] = Math.min(100, Math.max(0, Math.round(item.progress)));
          }
          // an id the server did not answer for is gone or not this person's any more: nothing more to wait for
          for (const [id, key] of byId) if (!seen.has(id)) done.push(key);
          setPercent((was) => ({ ...Object.fromEntries(Object.entries(was).filter(([key]) => list.some((target) => target.key === key) && !done.includes(key))), ...fresh }));
          const now = Date.now();
          const report = done.filter((key) => now - (settled.current.get(key) ?? 0) >= SETTLE_RETRY_MS);
          for (const key of report) settled.current.set(key, now);
          if (report.length) latest.current.onSettled(report);
        }
      } catch {
        // a question that failed (network, 5xx, timeout) leaves the numbers as they were; the next beat asks again
        if (!stopped && !controller.signal.aborted) setUnavailable(true);
      }
      schedule(next);
    };
    const onVisible = () => { if (document.visibilityState === 'visible') { clearTimeout(timer); void beat(); } else clearTimeout(timer); };
    document.addEventListener('visibilitychange', onVisible);
    if (document.visibilityState === 'visible') void beat();
    return () => { stopped = true; clearTimeout(timer); controller.abort(); document.removeEventListener('visibilitychange', onVisible); };
    // the beat restarts only when the set of carousels in the making changes (idsKey), never on a new array of the same ones
  }, [idsKey]);

  // numbers of carousels that are no longer in the making are not shown, without touching state in an effect
  const visible = useMemo(() => Object.fromEntries(Object.entries(percent).filter(([key]) => wanted.some((target) => target.key === key))), [percent, wanted]);
  return { percent: visible, unavailable: unavailable && wanted.length > 0 };
}
