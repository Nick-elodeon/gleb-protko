/**
 * Working hours and vacations of people (0058). Europe/Riga, wall-clock based, so a DST night (23 or 25 hours long) never shifts a shift.
 *
 *   isOnShift(userId, at)           — is this person on shift now (active, not on vacation, inside the hours)
 *   onShiftUsers(business, at)      — active people of the business who are on shift: the only ones who get new requests
 *   shiftState(userId, at)          — what the team table shows in «Сейчас»
 *
 *   shiftEndsAt(userId, at, biz)   — «на смене до 18:00» for the lead card (inbox), null when not on shift
 *
 * Hours: «Как у бизнеса» — ONE source, the inbox routing settings (`inbox_routing.hours`, «Распределение»; seeded HomeStory
 * Mon–Fri 9–18, Sat 10–14, Polar daily 8–22) — or the person's own week. A shift whose end is not later than its start runs past
 * midnight (night shift). `polar.hours` (bookings / opening hours for the client) is a separate thing and is not read here.
 * `business` (optional, inbox callers): for «как у бизнеса» only the hours of that business count (the lead is of that business).
 */
import { eq } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { ShiftWeek, Vacation, WeekDay } from "../db/schema/team-ops";
import { DEFAULT_HOURS, routingSettings } from "../crm/routing";
import type { WeekHours } from "../db/schema";
import { TZ } from "../time";

export type { ShiftWeek, Vacation, WeekDay };
export const WEEK_DAYS: WeekDay[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export type DayHours = [string, string] | null;
export type Week = Record<WeekDay, DayHours>;

/** Inbox «Распределение» hours (`{"1": {from,to}|null, …}`) → a week of this module. */
export function weekFromRouting(h: WeekHours): Week {
  return Object.fromEntries(WEEK_DAYS.map((d, i) => {
    const v = h[String(i + 1) as keyof WeekHours];
    return [d, v && v.from && v.to && v.from !== v.to ? [v.from, v.to] : null];
  })) as Week;
}

/** Defaults of the owner's decision (same constants as `inbox_routing` defaults; the live values are read by `businessWeek`). */
export const HOMESTORY_HOURS: Week = weekFromRouting(DEFAULT_HOURS.homestory);
export const POLAR_HOURS: Week = weekFromRouting(DEFAULT_HOURS.polar);

const mins = (hhmm: string): number => { const [h, m] = hhmm.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const validHm = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/** Wall-clock view of an instant in Riga: local date, weekday, minutes since midnight. */
export function riga(at: Date): { date: string; day: WeekDay; min: number } {
  const date = formatInTimeZone(at, TZ, "yyyy-MM-dd");
  const iso = Number(formatInTimeZone(at, TZ, "i")); // 1 = Monday … 7 = Sunday
  return { date, day: WEEK_DAYS[iso - 1], min: mins(formatInTimeZone(at, TZ, "HH:mm")) };
}

export function normalizeWeek(w: unknown): ShiftWeek {
  const out: ShiftWeek = {};
  if (!w || typeof w !== "object") return out;
  for (const d of WEEK_DAYS) {
    const v = (w as Record<string, unknown>)[d];
    if (v === null) out[d] = null;
    else if (Array.isArray(v) && validHm(v[0]) && validHm(v[1]) && v[0] !== v[1]) out[d] = [v[0], v[1]];
  }
  return out;
}

export function normalizeVacations(v: unknown): Vacation[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is Vacation => !!x && /^\d{4}-\d{2}-\d{2}$/.test(x.from) && /^\d{4}-\d{2}-\d{2}$/.test(x.to) && x.from <= x.to)
    .map((x) => ({ from: x.from, to: x.to })).sort((a, b) => a.from.localeCompare(b.from));
}

/** The vacation that covers the local date, if any. */
export const vacationOn = (vac: Vacation[], date: string): Vacation | null => vac.find((v) => v.from <= date && date <= v.to) ?? null;

const prevDay = (d: WeekDay): WeekDay => WEEK_DAYS[(WEEK_DAYS.indexOf(d) + 6) % 7];

/** Is the wall-clock moment inside one week of hours? Looks at today's interval and at last night's overflow. Returns the end (minutes of the day, may exceed 1440 for a night shift) or null. */
export function hoursEnd(week: Partial<Record<WeekDay, DayHours | undefined>>, day: WeekDay, min: number): { until: string; endsToday: boolean } | null {
  const today = week[day];
  if (today) {
    const a = mins(today[0]), b = mins(today[1]);
    if (b > a) { if (min >= a && min < b) return { until: today[1], endsToday: true }; }
    else if (min >= a) return { until: today[1], endsToday: false }; // night shift started today, ends tomorrow
  }
  const y = week[prevDay(day)];
  if (y) {
    const a = mins(y[0]), b = mins(y[1]);
    if (b <= a && min < b) return { until: y[1], endsToday: true }; // yesterday's night shift is still running
  }
  return null;
}

/** Working hours of a business: `inbox_routing.hours` (the single source shared with the inbox SLA and night auto-reply). */
export async function businessWeek(business: Business): Promise<Week> {
  const cfg = await routingSettings(business).catch(() => null);
  return weekFromRouting(cfg?.hours ?? DEFAULT_HOURS[business]);
}

export type ShiftConfig = { active: boolean; businesses: Business[]; mode: "business" | "own"; week: ShiftWeek; vacations: Vacation[] };

export type ShiftState =
  | { state: "disabled" }
  | { state: "vacation"; until: string }
  | { state: "on"; until: string }
  | { state: "off" };

/** Pure core: the state of a person at an instant; `bizWeeks` are the hours of the businesses (used in «как у бизнеса» mode). */
export function stateAt(cfg: ShiftConfig, bizWeeks: Partial<Record<Business, Week>>, at: Date): ShiftState {
  if (!cfg.active) return { state: "disabled" };
  const r = riga(at);
  const vac = vacationOn(cfg.vacations, r.date);
  if (vac) return { state: "vacation", until: vac.to };
  if (cfg.mode === "own") {
    const e = hoursEnd(cfg.week, r.day, r.min);
    return e ? { state: "on", until: e.until } : { state: "off" };
  }
  let best: string | null = null;
  for (const b of cfg.businesses) {
    const w = bizWeeks[b];
    const e = w ? hoursEnd(w, r.day, r.min) : null;
    if (e && (best === null || mins(e.until) > mins(best))) best = e.until;
  }
  return best ? { state: "on", until: best } : { state: "off" };
}

async function loadConfig(userId: string): Promise<ShiftConfig | null> {
  const [u] = await db().select({ active: schema.users.active, businesses: schema.users.businesses }).from(schema.users).where(eq(schema.users.id, userId));
  if (!u) return null;
  const [s] = await db().select().from(schema.userShift).where(eq(schema.userShift.userId, userId));
  return { active: u.active, businesses: u.businesses, mode: s?.mode ?? "business", week: normalizeWeek(s?.week), vacations: normalizeVacations(s?.vacations) };
}

async function weeksFor(businesses: Business[]): Promise<Partial<Record<Business, Week>>> {
  const out: Partial<Record<Business, Week>> = {};
  for (const b of new Set(businesses)) out[b] = await businessWeek(b);
  return out;
}

/**
 * State of a person. With `business` (inbox: a lead of that business) «как у бизнеса» counts the hours of that business only
 * (an owner or a person of both businesses works Polar's evening, not HomeStory's).
 */
export async function shiftState(userId: string, at: Date = new Date(), business?: Business | null): Promise<ShiftState> {
  const cfg = await loadConfig(userId);
  if (!cfg) return { state: "disabled" };
  const scoped = business ? { ...cfg, businesses: [business] } : cfg;
  return stateAt(scoped, await weeksFor(scoped.businesses), at);
}

export async function isOnShift(userId: string, at: Date = new Date(), business?: Business | null): Promise<boolean> {
  return (await shiftState(userId, at, business)).state === "on";
}

/** «на смене до 18:00»: the end of the current shift («ЧЧ:ММ») or null when the person is not on shift. */
export async function shiftEndsAt(userId: string, at: Date = new Date(), business?: Business | null): Promise<string | null> {
  const s = await shiftState(userId, at, business);
  return s.state === "on" ? s.until : null;
}

/** Active people of the business who are on shift at `at`. Off-shift and vacation people get no new requests. */
export async function onShiftUsers(business: Business, at: Date = new Date()): Promise<string[]> {
  const users = await db().select({ id: schema.users.id, active: schema.users.active, businesses: schema.users.businesses, role: schema.users.role }).from(schema.users).where(eq(schema.users.active, true));
  const shifts = new Map((await db().select().from(schema.userShift)).map((s) => [s.userId, s]));
  const weeks = await weeksFor(["polar", "homestory"]);
  return users.filter((u) => {
    if (!(u.role === "owner" || u.businesses.includes(business))) return false;
    const s = shifts.get(u.id);
    const cfg: ShiftConfig = { active: u.active, businesses: u.role === "owner" ? [business] : u.businesses, mode: s?.mode ?? "business", week: normalizeWeek(s?.week), vacations: normalizeVacations(s?.vacations) };
    return stateAt(cfg, weeks, at).state === "on";
  }).map((u) => u.id);
}

/** Save hours / vacations of a person (owner action). */
export async function saveShift(userId: string, p: { mode?: "business" | "own"; week?: unknown; vacations?: unknown }): Promise<void> {
  const [cur] = await db().select().from(schema.userShift).where(eq(schema.userShift.userId, userId));
  const row = {
    userId, mode: p.mode ?? cur?.mode ?? "business", week: p.week !== undefined ? normalizeWeek(p.week) : cur?.week ?? {},
    vacations: p.vacations !== undefined ? normalizeVacations(p.vacations) : cur?.vacations ?? [], updatedAt: new Date(),
  };
  await db().insert(schema.userShift).values(row).onConflictDoUpdate({ target: schema.userShift.userId, set: { mode: row.mode, week: row.week, vacations: row.vacations, updatedAt: row.updatedAt } });
}
