import { dayKeyInZone } from './zone';
import type { CalendarEntry, CalendarSlot } from './types';

/**
 * Round 3 (14.12): «+ свободно 11:00» stood exactly where a Reels idea was planned. A free slot is computed AFTER every idea and post
 * of the day is placed: a slot of a brand is taken when ANY entry of that brand (idea, Threads text, post in any state) stands at that
 * day and wall-clock time. Pure: the server (calendar-read.ts) and the page (after a move) use the same rule.
 */
const clocks = new Map<string, Intl.DateTimeFormat>();
function clockOf(iso: string, zone: string): string {
  let format = clocks.get(zone);
  if (!format) { format = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); clocks.set(zone, format); }
  return format.format(new Date(iso));
}

export const slotKey = (brand: string, day: string, time: string) => `${brand}|${day}|${time}`;

/** The «brand|day|HH:MM» keys the entries take. A whole-day idea (no time of its own) takes no slot. */
export function takenSlots(entries: readonly Pick<CalendarEntry, 'brand' | 'at' | 'timed'>[], zone: string): Set<string> {
  const out = new Set<string>();
  for (const entry of entries) if (entry.timed) out.add(slotKey(entry.brand, dayKeyInZone(new Date(entry.at), zone), clockOf(entry.at, zone)));
  return out;
}

/** The slots no entry of their brand takes. */
export function freeSlotsOf<T extends Pick<CalendarSlot, 'business' | 'date' | 'time'>>(slots: readonly T[], entries: readonly Pick<CalendarEntry, 'brand' | 'at' | 'timed'>[], zone: string): T[] {
  const taken = takenSlots(entries, zone);
  return slots.filter((slot) => !taken.has(slotKey(slot.business, slot.date, slot.time)));
}
