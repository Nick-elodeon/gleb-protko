/**
 * Format mix of a plan week (owner, 06.12: «контент-план сразу распланирован по форматам»). The brand's posting slots stay the base;
 * when a week of the window has fewer stories / carousels / Reels than the minimum of the business, the missing slots are added on the
 * least busy days at the format's usual time (never on top of another slot). Pure: plan-data.ts calls it before the free-slot check.
 * Threads texts have their own rhythm (THREADS_WEEK) and are not counted here.
 */
import { addDaysYmd, mondayOf, type Biz, type Fmt, type Slot } from "./pure";
import { DEFAULT_BRAND, HOMESTORY_BRAND, OLD_DEFAULT_SLOTS } from "@/lib/brand-defaults";

export type FormatMix = Partial<Record<Fmt, number>>;

/**
 * Minimum per full week for a brand whose slots were never set by hand (the code defaults, experts 06.12 М-1: Polar 10 units with 3 Reels,
 * HomeStory 8 with 2 Reels). Slots the owner set himself are his decision and are not topped up.
 */
export const PLAN_MIX: Record<Biz, FormatMix> = {
  polar: { story: 4, carousel: 1, reel: 3 },
  homestory: { story: 3, carousel: 1, reel: 2 },
};

type BrandSlot = { weekday: number; time: string; format: string };
const slotKey = (l: BrandSlot[]) => l.map((x) => `${x.weekday}|${x.time}|${x.format}`).sort().join(",");

/**
 * The slots a plan is built on: the brand's own when the owner set them; today's defaults when the row is empty or still holds an old
 * code default (a brand created before 06.12 keeps the 4-slot kit otherwise). `explicit` = the owner's own grid (no top-up then).
 */
export function planSlotsOf(business: Biz, slots: BrandSlot[] | null | undefined): { slots: BrandSlot[]; explicit: boolean } {
  const list = slots ?? [];
  const defaults = (business === "homestory" ? HOMESTORY_BRAND : DEFAULT_BRAND).postingSlots as BrandSlot[];
  if (!list.length || slotKey(list) === slotKey(OLD_DEFAULT_SLOTS[business]) || slotKey(list) === slotKey(defaults)) return { slots: defaults, explicit: false };
  return { slots: list, explicit: true };
}

/** Usual time of an added slot (Riga). */
export const MIX_TIME: Record<Fmt, string> = { story: "09:00", carousel: "18:00", reel: "12:00", post: "19:00" };

const shiftHour = (t: string, n: number) => `${String((Number(t.slice(0, 2)) + n + 24) % 24).padStart(2, "0")}${t.slice(2)}`;

/** Days of [from, from+days) grouped by Monday-based week. */
function weeksOfWindow(from: string, days: number): string[][] {
  const out = new Map<string, string[]>();
  for (let i = 0; i < days; i++) {
    const d = addDaysYmd(from, i), w = mondayOf(d);
    out.set(w, [...(out.get(w) ?? []), d]);
  }
  return [...out.values()];
}

/** How many of a weekly minimum a partial week needs (a 3-day tail of a window needs 3/7 of it, rounded). */
export const needFor = (min: number, daysInWeek: number) => (daysInWeek >= 7 ? min : Math.round((min * daysInWeek) / 7));

/**
 * The window's slots plus the slots that bring every week up to `mix`. Added slots spread over the week (evenly placed days, a day
 * that already has this format is skipped while another one is free); the time moves by an hour while it collides.
 */
export function withFormatMix(slots: Slot[], from: string, days: number, mix: FormatMix): Slot[] {
  const out = [...slots];
  for (const week of weeksOfWindow(from, days)) {
    for (const [fmt, min] of Object.entries(mix) as [Fmt, number][]) {
      const have = out.filter((s) => s.format === fmt && week.includes(s.date)).length;
      let need = needFor(min, week.length) - have;
      if (need <= 0) continue;
      const chosen = new Set<string>();
      const total = need;
      for (let k = 0; k < total && need > 0; k++) {
        const ideal = Math.min(week.length - 1, Math.floor(((k + 0.5) * week.length) / total));
        const free = (d: string) => !chosen.has(d) && !out.some((s) => s.date === d && s.format === fmt);
        const byDistance = [...week].sort((a, b) => Math.abs(week.indexOf(a) - ideal) - Math.abs(week.indexOf(b) - ideal) || out.filter((s) => s.date === a).length - out.filter((s) => s.date === b).length);
        const day = byDistance.find(free) ?? byDistance.find((d) => !chosen.has(d)) ?? byDistance[0];
        if (!day) break;
        let time = MIX_TIME[fmt];
        for (let n = 0; n < 24 && out.some((s) => s.date === day && s.time === time); n++) time = shiftHour(MIX_TIME[fmt], n + 1);
        out.push({ date: day, time, format: fmt });
        chosen.add(day);
        need--;
      }
    }
  }
  return out.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

/** Counts per format of a list of slots or ideas (for the plan note and the tests). */
export function formatCounts(list: { format: string }[]): Record<string, number> {
  const c: Record<string, number> = {};
  for (const x of list) c[x.format] = (c[x.format] ?? 0) + 1;
  return c;
}

/**
 * Russian share of a plan week: an explicit `ruShare` of the brand kit wins; a brand with one language only = 0 / 1; otherwise HomeStory
 * 0.35 (LV main), Polar and the rest 0.5 (experts 06.12).
 */
export function ruShareOf(languages: readonly string[], kitShare?: unknown, business?: Biz): number {
  if (typeof kitShare === "number" && kitShare >= 0 && kitShare <= 1) return kitShare;
  const langs = languages.filter((l) => l === "ru" || l === "lv");
  if (langs.length && !langs.includes("ru")) return 0;
  if (langs.length && !langs.includes("lv")) return 1;
  // experts 06.12 М-4: HomeStory LV-first audience 0.35, Polar 0.5, default 0.5
  if (business === "homestory") return 0.35;
  return 0.5;
}
