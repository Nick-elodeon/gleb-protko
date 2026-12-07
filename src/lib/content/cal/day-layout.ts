import { BEST_WINDOWS, zonedParts } from './zone';

/**
 * CAL-2 Z3: the arithmetic of the «День» view. Pure, no I/O: one hour is 56 px, a minute is 56/60 px, so `top = minutes × 56 / 60`.
 * Minutes are the wall clock of the display zone (a day of 23 or 25 hours keeps the clock it shows: 03:xx is missing on the spring day and twice on the autumn day).
 */
export const HOUR_PX = 56;
export const STEP_MIN = 15;
export const DAY_MIN = 24 * 60;
/** A publication has no length: its block is this tall, and the window in which two blocks share the width is an hour. */
export const BLOCK_PX = 52;
export const WINDOW_MIN = 60;
export const MAX_LANES = 3;
/** The hours a phone always shows; the rest of the day is folded into «00–08 · пусто» while it is empty. */
export const PHONE_FROM = 8;
export const PHONE_TO = 22;

export const topOf = (minutes: number): number => (minutes * HOUR_PX) / 60;
export const minutesAt = (px: number): number => (px * 60) / HOUR_PX;
const pad = (value: number) => String(value).padStart(2, '0');
/** «14:15» for minutes of the day. */
export const clock = (minutes: number): string => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
/** Minutes to the nearest step, kept inside the day (the last slot is 23:45). */
export const snap = (minutes: number, step = STEP_MIN): number => Math.min(DAY_MIN - step, Math.max(0, Math.round(minutes / step) * step));

/** Wall-clock minutes of an instant in the display zone. */
export function minutesOfDay(iso: string, zone: string): number {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return 0;
  const parts = zonedParts(at, zone);
  return parts.hour * 60 + parts.minute;
}

export type LaneItem = { key: string; minutes: number };
export type LaneBlock = { key: string; minutes: number; lane: number; lanes: number; /** this cluster has more entries than three lanes: its «+N» block stands in the fourth slot */ more: boolean };
/** `keys` are the entries that are not drawn, `all` is every entry of the cluster (the hour opens with all of them). */
export type LaneMore = { id: string; minutes: number; keys: string[]; all: string[] };

/**
 * Entries whose hour windows overlap share the width in lanes, at most three. The ones that do not fit are not drawn:
 * they stand behind one «+N» block at the start of the cluster, which opens the whole hour.
 */
export function layoutLanes(items: readonly LaneItem[]): { blocks: LaneBlock[]; more: LaneMore[] } {
  const sorted = [...items].sort((a, b) => a.minutes - b.minutes || a.key.localeCompare(b.key));
  const blocks: LaneBlock[] = [], more: LaneMore[] = [];
  let index = 0;
  while (index < sorted.length) {
    let end = sorted[index].minutes + WINDOW_MIN;
    let stop = index + 1;
    while (stop < sorted.length && sorted[stop].minutes < end) { end = Math.max(end, sorted[stop].minutes + WINDOW_MIN); stop += 1; }
    const cluster = sorted.slice(index, stop);
    const laneEnds: number[] = [];
    const placed: Array<{ item: LaneItem; lane: number }> = [], hidden: LaneItem[] = [];
    for (const item of cluster) {
      let lane = laneEnds.findIndex((last) => last <= item.minutes);
      if (lane === -1) lane = laneEnds.length;
      if (lane >= MAX_LANES) { hidden.push(item); continue; }
      laneEnds[lane] = item.minutes + WINDOW_MIN;
      placed.push({ item, lane });
    }
    const lanes = Math.max(1, laneEnds.length);
    for (const { item, lane } of placed) blocks.push({ key: item.key, minutes: item.minutes, lane, lanes, more: hidden.length > 0 });
    if (hidden.length) more.push({ id: `more:${cluster[0].minutes}:${cluster[0].key}`, minutes: hidden[0].minutes, keys: hidden.map((item) => item.key), all: cluster.map((item) => item.key) });
    index = stop;
  }
  return { blocks, more };
}

/** The hours of the usual good time to post (the same windows the publish dialog offers). */
export const isBestHour = (hour: number): boolean => BEST_WINDOWS.some(([from, to]) => hour >= from && hour < to);
export const isBestStart = (hour: number): boolean => BEST_WINDOWS.some(([from]) => hour === from);

export type PhoneRow = { kind: 'hour'; hour: number } | { kind: 'gap'; from: number; to: number };
/** The phone's hours: 08–22 always, an earlier or later hour only when it holds an entry; the empty stretches around them are one folded row each. */
export function phoneRows(busyHours: ReadonlySet<number>): PhoneRow[] {
  const rows: PhoneRow[] = [];
  let gapFrom = -1;
  const closeGap = (to: number) => { if (gapFrom >= 0) { rows.push({ kind: 'gap', from: gapFrom, to }); gapFrom = -1; } };
  for (let hour = 0; hour < 24; hour += 1) {
    const shown = (hour >= PHONE_FROM && hour < PHONE_TO) || busyHours.has(hour);
    if (shown) { closeGap(hour); rows.push({ kind: 'hour', hour }); } else if (gapFrom < 0) gapFrom = hour;
  }
  closeGap(24);
  return rows;
}

/** The slot a pointer height stands on: minutes of the day on the step, from the pointer's distance to the top of the timeline. */
export const slotAt = (offsetPx: number): number => snap(minutesAt(offsetPx));
