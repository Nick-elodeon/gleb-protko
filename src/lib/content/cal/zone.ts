/**
 * Calendar time-zone arithmetic (from Social Assist publish-slots + display-zone). Pure functions, no I/O.
 * Wall-clock slots (19:00, 09:00, windows) are computed in the given IANA zone (the workspace zone);
 * with no/invalid zone they fall back to the browser's local zone.
 */
export const BEST_WINDOWS: ReadonlyArray<readonly [number, number]> = [[9, 11], [18, 20]];
/** The earliest a quick choice may be: the publish API rejects less than a minute ahead, and a person needs a moment. */
export { SCHEDULE_MIN_LEAD_MS as MIN_LEAD_MS } from "../schedule-min";

export function isValidZone(zone?: string | null): zone is string {
  if (!zone) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(instant: number, zone: string) {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(zone, format);
  }
  const out: Record<string, number> = {};
  for (const part of format.formatToParts(new Date(instant))) if (part.type !== 'literal') out[part.type] = Number(part.value);
  return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute, second: out.second };
}
/** Offset (ms, local minus UTC) of `zone` at the given instant. */
function offsetAt(instant: number, zone: string) {
  const p = parts(instant, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instant / 1000) * 1000;
}
/** UTC instant of a wall-clock time in `zone` (month is 0-based; day/hour may overflow and are normalised). */
export function zonedWallToUtc(year: number, month: number, day: number, hour: number, zone: string, minute = 0): Date {
  const wall = Date.UTC(year, month, day, hour, minute, 0, 0);
  let guess = wall - offsetAt(wall, zone);
  guess = wall - offsetAt(guess, zone);
  return new Date(guess);
}

function at(base: Date, dayOffset: number, hour: number, zone?: string) {
  if (!isValidZone(zone)) return new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hour, 0, 0, 0);
  const p = parts(base.getTime(), zone);
  return zonedWallToUtc(p.year, p.month - 1, p.day + dayOffset, hour, zone);
}

/** Wall-clock parts (month 1-based) of an instant in `zone`. */
export function zonedParts(instant: Date | number, zone: string) { return parts(typeof instant === 'number' ? instant : instant.getTime(), zone); }

/** The browser's own IANA zone, or 'UTC' when it cannot be read. */
export function browserZone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } }
/** Short city name of an IANA zone ("Europe/Riga" -> "Riga"). */
export function zoneCity(zone: string) { return (zone.split('/').pop() ?? zone).replace(/_/g, ' '); }

/** A scheduled post due within this is «too soon» to move (the queue starts it). */
export const DELAYED_AFTER_MS = 10 * 60_000;

export type ZoneLang = 'ru' | 'lv';
export type DisplayZone = { zone: string; source: 'brand' | 'device' };
/** The panel keeps one business zone (TZ_BUSINESS, Europe/Riga): every view is drawn in it. */
export const PANEL_ZONE = 'Europe/Riga';
export const panelDisplayZone = (zone?: string | null): DisplayZone => (isValidZone(zone) ? { zone, source: 'brand' } : { zone: PANEL_ZONE, source: 'brand' });

/** Calendar day ("2026-11-30") of an instant in `zone`; without a zone, the browser's local day. */
export function dayKeyInZone(value: Date, zone?: string | null): string {
  if (!isValidZone(zone)) return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  const p = zonedParts(value, zone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
/** An instant formatted in `zone` (the browser's own when none/invalid). */
export function formatInZone(value: Date | string | number, locale: string, zone: string | null | undefined, options: Intl.DateTimeFormatOptions): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, isValidZone(zone) ? { ...options, timeZone: zone } : options).format(date);
}
const CITY: Record<string, Record<ZoneLang, string>> = { Riga: { ru: 'Рига', lv: 'Rīga' } };
/** City of a zone in the reader's language ("Europe/Riga" -> "Рига"); unknown zones keep the city from the identifier. */
export function zoneCityName(zone: string, lang: ZoneLang): string {
  const city = zone.split('/').pop()?.replace(/ /g, '_') ?? zone;
  return CITY[city]?.[lang] ?? city.replace(/_/g, ' ');
}
