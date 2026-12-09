'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dayKeyInZone, panelDisplayZone } from '@/lib/content/cal/zone';
import { addDays, gridRange, type CalendarView } from '@/lib/content/cal/range';
import { knownBrand, mergeCalendarSearch, parseCalendarQuery, phoneView, type CalendarQuery } from '@/lib/content/cal/url';
import { filterEntries } from '@/lib/content/cal/filters';
import type { StatusKey } from '@/lib/content/cal/status';
import type { CalendarEntry, CalendarResponse } from '@/lib/content/cal/types';

export const CALENDAR_VIEW_STORAGE_KEY = 'gp-cal-view';
export const FRESH_MS = 60_000;
export const VISIBLE_REFETCH_MS = 30_000;
/** visibilitychange, focus and pageshow of one return land within milliseconds of each other. */
const RETURN_DEDUPE_MS = 2_000;
export const REQUEST_TIMEOUT_MS = 15_000;
export const RETRY_AFTER_MS = 1_000;
export const CACHE_RANGES = 6;

type Cached = { at: number; data: CalendarResponse; offsetMs: number };
/** One cache for the whole tab: switching months back and forth costs nothing, and a move on one screen is seen on the next. */
const cache = new Map<string, Cached>();
export function clearCalendarCache() { cache.clear(); }
export const cacheKey = (from: string, to: string) => `${from}|${to}`;
function remember(key: string, value: Cached) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_RANGES) cache.delete(cache.keys().next().value as string);
}

export type CalendarLoadError = 'NETWORK' | 'TIMEOUT' | 'SERVER' | 'FORBIDDEN' | 'INVALID';
class LoadError extends Error { constructor(readonly code: CalendarLoadError, readonly retryable: boolean) { super(code); } }

async function fetchOnce(url: string, outer?: AbortSignal): Promise<CalendarResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onOuter = () => controller.abort();
  outer?.addEventListener('abort', onOuter);
  try {
    const response = await fetch(url, { credentials: 'same-origin', signal: controller.signal, headers: { Accept: 'application/json' } });
    if (response.status === 401 || response.status === 403 || response.status === 404) throw new LoadError('FORBIDDEN', false);
    if (response.status >= 500) throw new LoadError('SERVER', true);
    if (!response.ok) throw new LoadError('INVALID', false);
    const body = await response.json() as Partial<CalendarResponse>;
    if (!body || !Array.isArray(body.entries) || typeof body.serverNow !== 'string') throw new LoadError('INVALID', false);
    return body as CalendarResponse;
  } catch (error) {
    if (error instanceof LoadError) throw error;
    if (outer?.aborted) throw error;
    throw new LoadError(controller.signal.aborted ? 'TIMEOUT' : 'NETWORK', true);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuter);
  }
}

/** One request plus one retry after a second, only for a network failure, a timeout or a server error. */
export async function fetchCalendar(from: Date, to: Date, signal?: AbortSignal): Promise<CalendarResponse> {
  const url = `/api/content/calendar?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })}`;
  try { return await fetchOnce(url, signal); } catch (error) {
    if (signal?.aborted || !(error instanceof LoadError) || !error.retryable) throw error;
    await new Promise<void>((resolve) => { const timer = setTimeout(resolve, RETRY_AFTER_MS); signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true }); });
    if (signal?.aborted) throw error;
    return fetchOnce(url, signal);
  }
}

/** The width up to which the calendar is a phone: the list view is not offered, the filters open as a full-screen sheet. */
export const PHONE_QUERY = '(max-width: 599px)';
/** Default view for the window: a phone and a tablet get the week, a desktop the month. */
export function viewForWidth(): CalendarView {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'month';
  if (window.matchMedia(PHONE_QUERY).matches || window.matchMedia('(max-width: 1099px)').matches) return 'week';
  return 'month';
}
function storedView(): CalendarView | undefined {
  try {
    const value = window.localStorage.getItem(CALENDAR_VIEW_STORAGE_KEY);
    // P1-14: «Список» is the plan's own view now; a remembered calendar list opens as the week (a `cview=agenda` link still works)
    return value === 'day' || value === 'month' || value === 'week' ? value : value === 'agenda' ? 'week' : undefined;
  } catch { return undefined; /* storage blocked: the window width decides */ }
}
/** True on a phone-width window; false before the page is mounted (the server markup and the first client render agree). */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(PHONE_QUERY);
    const update = () => setPhone(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return phone;
}

/** A carousel that was being made and now is a draft or waits for a review: the page says «Карусель готова» once (K7). */
export type ReadyNotice = { key: string; title: string; entry: CalendarEntry };
export function readyEntries(before: ReadonlyMap<string, StatusKey>, entries: readonly CalendarEntry[]): CalendarEntry[] {
  return entries.filter((entry) => before.get(entry.key) === 'generating' && (entry.status === 'draft' || entry.status === 'review'));
}

export type UseCalendarOptions = { brandSlugs: readonly string[]; initialSearch?: string };

export function useCalendar({ brandSlugs, initialSearch = '' }: UseCalendarOptions) {
  const [hydrated, setHydrated] = useState(false);
  const [query, setQueryState] = useState<CalendarQuery>(() => parseCalendarQuery(initialSearch));
  const [deviceView, setDeviceView] = useState<CalendarView>('month');
  const [data, setData] = useState<CalendarResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<CalendarLoadError | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  /** The moment of the last load or return to the tab: «today» moves on with it without reading the clock while rendering. */
  const [tick, setTick] = useState(0);
  const offsetRef = useRef(0);
  const requestRef = useRef(0);
  /** The request on the wire: a newer one, an optimistic change and leaving the page all cancel it (the answer would be dropped anyway). */
  const abortRef = useRef<AbortController | null>(null);
  const shownRef = useRef<CalendarResponse | null>(null);
  const [ready, setReady] = useState<ReadyNotice | null>(null);
  const phone = usePhone();
  /** The first load of this page always asks again: the tab cache may hold a range from before a draft was made on another page. */
  const revalidatedRef = useRef(false);
  const slugs = brandSlugs;

  // The address and the device decide the first view; before this runs the server markup and the client agree.
  useEffect(() => {
    const parsed = parseCalendarQuery(window.location.search);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address and the device are only readable after mount; before it the server markup is kept
    setQueryState(parsed);
    setDeviceView(storedView() ?? viewForWidth());
    setTick(Date.now());
    setHydrated(true);
    const onPop = () => setQueryState(parseCalendarQuery(window.location.search));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const brand = knownBrand(query.brand, slugs);
  const wanted: CalendarView = query.view ?? deviceView;
  const view: CalendarView = phone ? phoneView(wanted) : wanted;
  const zone = useMemo(() => panelDisplayZone(), []);
  const nowMs = useCallback(() => Date.now() + offsetRef.current, []);
  const today = dayKeyInZone(new Date(tick + offsetMs), zone.zone);
  const anchor = query.date ?? today;
  const grid = useMemo(() => gridRange(view, anchor, zone.zone), [view, anchor, zone.zone]);
  const fromIso = grid.from.toISOString(), toIso = grid.to.toISOString();
  const key = cacheKey(fromIso, toIso);

  const queryRef = useRef(query);
  useEffect(() => { queryRef.current = query; }, [query]);
  const setQuery = useCallback((patch: Partial<CalendarQuery>) => {
    const next = { ...queryRef.current, ...patch };
    queryRef.current = next;
    if (patch.view) { try { window.localStorage.setItem(CALENDAR_VIEW_STORAGE_KEY, patch.view); } catch { /* storage blocked: the address still keeps the view */ } }
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${mergeCalendarSearch(window.location.search, next)}`);
    setQueryState(next);
  }, []);

  const load = useCallback(async (opts: { background?: boolean } = {}) => {
    const mine = ++requestRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const hit = cache.get(key);
    if (hit) { setData(hit.data); offsetRef.current = hit.offsetMs; setOffsetMs(hit.offsetMs); setError(null); setLoading(false); }
    else if (!opts.background) { setData(null); setLoading(true); }
    const revalidate = !revalidatedRef.current;
    revalidatedRef.current = true;
    if (hit && Date.now() - hit.at < FRESH_MS && !opts.background && !revalidate) return;
    try {
      const response = await fetchCalendar(new Date(fromIso), new Date(toIso), controller.signal);
      if (mine !== requestRef.current) return;
      const offset = Date.parse(response.serverNow) - Date.now();
      remember(key, { at: Date.now(), data: response, offsetMs: offset });
      // what was on screen for this very range, against the answer: «Создаётся» that became a draft or a review is the news
      const onScreen = shownRef.current;
      if (onScreen && onScreen.range.from === response.range.from) {
        const done = readyEntries(new Map(onScreen.entries.map((entry) => [entry.key, entry.status])), response.entries);
        if (done.length) setReady({ key: done[0].key, title: done[0].title, entry: done[0] });
      }
      offsetRef.current = offset; setOffsetMs(offset); setTick(Date.now());
      setData(response); setError(null);
    } catch (caught) {
      // a cancelled request is not an error: a newer one, a change on screen or leaving the page took its place
      if (mine !== requestRef.current || controller.signal.aborted) return;
      // with data on screen a failed refresh keeps it and says so; with nothing on screen the page shows the error and a retry
      setError(caught instanceof LoadError ? caught.code : 'NETWORK');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (mine === requestRef.current) setLoading(false);
    }
  }, [key, fromIso, toIso]);

  useEffect(() => { shownRef.current = data; }, [data]);
  // leaving the page cancels what is still on the wire
  useEffect(() => () => { abortRef.current?.abort(); }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- the fetch of an external system: it sets the loading state when it starts and the data when it ends
  useEffect(() => { if (hydrated) void load(); }, [hydrated, load]);

  // Neighbour ranges load quietly once the shown one is in: the next click is instant. A failed preload is not shown;
  // the same range is requested again, with a visible error, when the person opens it.
  useEffect(() => {
    if (!hydrated || !data || loading) return;
    const step = view === 'month' ? 35 : view === 'week' ? 7 : view === 'day' ? 1 : 14;
    const preload = new AbortController();
    const timer = setTimeout(() => {
      for (const delta of [step, -step]) {
        const next = gridRange(view, addDays(view === 'month' ? `${anchor.slice(0, 7)}-15` : anchor, delta), zone.zone);
        const neighbourKey = cacheKey(next.from.toISOString(), next.to.toISOString());
        if (cache.has(neighbourKey)) continue;
        fetchCalendar(next.from, next.to, preload.signal).then((response) => {
          if (preload.signal.aborted) return;
          remember(neighbourKey, { at: Date.now(), data: response, offsetMs: Date.parse(response.serverNow) - Date.now() });
        }).catch(() => undefined);
      }
    }, 600);
    return () => { clearTimeout(timer); preload.abort(); };
  }, [hydrated, data, loading, view, anchor, zone.zone]);

  // Coming back to the tab after a while shows what changed meanwhile.
  useEffect(() => {
    // one return fires visibilitychange, focus and sometimes pageshow together: they make one request
    let askedAt = 0;
    const ask = () => { if (Date.now() - askedAt < RETURN_DEDUPE_MS) return; askedAt = Date.now(); void load({ background: true }); };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const hit = cache.get(key);
      if (!hit || Date.now() - hit.at > VISIBLE_REFETCH_MS) ask();
    };
    // a window that was never hidden (switching between browser windows) and a page restored from the back/forward cache count as a return too;
    // the restored page asks even inside the 30 s: it may come back from the page where a draft was just made
    const onFocus = () => onVisible();
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) ask(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onShow);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onFocus); window.removeEventListener('pageshow', onShow); };
  }, [key, load]);

  /** Changes the shown answer (optimistic move, rollback) and keeps the cache in step. */
  const mutate = useCallback((change: (current: CalendarResponse) => CalendarResponse) => {
    // An answer asked for before this change would put the old state back for a moment (the card jumping back before the reload):
    // the request on the wire is cancelled and its answer, if it still arrives, is not used.
    if (shownRef.current && abortRef.current) { requestRef.current += 1; abortRef.current.abort(); abortRef.current = null; }
    setData((current) => {
      if (!current) return current;
      const next = change(current);
      const hit = cache.get(key);
      // other ranges (the week inside this month, the preloaded neighbours) may hold the entry at its old day: they load afresh when opened
      for (const other of [...cache.keys()]) if (other !== key) cache.delete(other);
      if (hit) cache.set(key, { ...hit, data: next });
      return next;
    });
  }, [key]);
  const refresh = useCallback(() => { cache.delete(key); return load(); }, [key, load]);
  /** Fetches again without blanking the screen (after a move, or a conflict). */
  const reload = useCallback(() => load({ background: true }), [load]);

  const entries = useMemo(() => (data ? filterEntries(data.entries, { brand, net: query.net, status: query.status, type: query.type }) : []), [data, brand, query.net, query.status, query.type]);
  const clearReady = useCallback(() => setReady(null), []);
  return {
    hydrated, query: { ...query, brand }, view, anchor, today, days: grid.days, range: { from: grid.from, to: grid.to },
    zone, data, entries, loading, error, setQuery, refresh, reload, mutate, nowMs, phone, ready, clearReady,
  };
}
export type CalendarState = ReturnType<typeof useCalendar>;
