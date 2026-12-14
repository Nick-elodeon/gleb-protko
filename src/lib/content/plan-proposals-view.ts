/**
 * Round 8 (owner 14.12): the pure rules of «Предложения ИИ» — the block under the calendar of «План». Which proposals the period on screen
 * shows, what other weeks still have proposals, the counts of the header and the ONE primary button of each state. No I/O.
 */
import { addDaysYmd, mondayOf } from "@/lib/content/d/pure";

export type ProposalLike = { id: string; date: string | null; business: string | null; threads?: unknown; planRunId?: string | null };
export type Period = { from: string; to: string; brand: string; brands: readonly string[] };

/** The proposal belongs to the businesses on screen (the header switch → `brands`, the calendar's brand filter → `brand`). */
const inScope = (it: ProposalLike, p: Pick<Period, "brand" | "brands">): boolean =>
  !!it.business && p.brands.includes(it.business) && (p.brand === "all" || it.business === p.brand);

/** Proposals whose day is in the period on screen, by day and time. */
export function proposalsInPeriod<T extends ProposalLike & { time?: string | null }>(ideas: readonly T[], p: Period): T[] {
  return ideas.filter((it) => inScope(it, p) && !!it.date && it.date >= p.from && it.date <= p.to)
    .sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`));
}

/** «Есть предложения на 21 дек — 27 дек → Показать»: the other weeks with proposals (Monday … Sunday, count), nearest first. */
export function otherProposalWeeks(ideas: readonly ProposalLike[], p: Period): { from: string; to: string; n: number }[] {
  const weeks = new Map<string, number>();
  for (const it of ideas) {
    if (!inScope(it, p) || !it.date || (it.date >= p.from && it.date <= p.to)) continue;
    const monday = mondayOf(it.date);
    weeks.set(monday, (weeks.get(monday) ?? 0) + 1);
  }
  return [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([from, n]) => ({ from, to: addDaysYmd(from, 6), n }));
}

/** «13 предложений — 8 для Instagram/Facebook и 5 для Threads». */
export function proposalCounts(ideas: readonly ProposalLike[]): { total: number; feed: number; threads: number } {
  const threads = ideas.filter((i) => !!i.threads).length;
  return { total: ideas.length, feed: ideas.length - threads, threads };
}

/**
 * One primary button per state of the block: proposals on screen and the right to decide → «Взять все»; nothing proposed for days that
 * are not over, nothing being built, the right to write → «Предложить идеи на неделю»; otherwise none.
 */
export function proposalsPrimary(o: { shown: number; canDecide: boolean; canWrite: boolean; building: boolean; past: boolean }): "takeAll" | "propose" | null {
  if (o.shown > 0) return o.canDecide ? "takeAll" : null;
  if (o.building || o.past || !o.canWrite) return null;
  return "propose";
}

/** The runs behind the proposals on screen (one card each in «Ждут вас»). */
export const runsOf = (ideas: readonly ProposalLike[]): string[] => [...new Set(ideas.map((i) => i.planRunId).filter((x): x is string => !!x))];

/** «Предложить идеи на неделю» proposes for the week on screen; a week that began already — from today on (the studio's default). */
export const proposeHref = (from: string, today: string): string => (mondayOf(from) > today ? `/content/plan/studio?from=${mondayOf(from)}` : "/content/plan/studio");

/** Round 9: a time that is already held in the calendar (a post or an accepted idea), in the business's wall clock (Riga). */
export type HeldSlot = { business: string; date: string; time: string; threads: boolean };
/** Round 9: why a proposal row is flagged — its time has passed, a post already stands there, or another proposal has the same time. */
export type ProposalFlag = "past" | "busy" | "twice";

/**
 * Round 9 (tester 5/10): a proposal on a time that is already taken reads as a duplicate, one on a past hour cannot go out.
 * `past`: the day is before today, or today at a time not later than now. `busy`: the same business, day, time and channel (Threads vs
 * feed) as a post or an accepted idea of the calendar. `twice`: an earlier proposal of the same business has the same day, time and channel.
 */
export function proposalFlags<T extends ProposalLike & { time?: string | null }>(shown: readonly T[], held: readonly HeldSlot[], now: { today: string; time: string }): Map<string, ProposalFlag> {
  const out = new Map<string, ProposalFlag>();
  const key = (business: string | null, date: string | null, time: string | null | undefined, threads: boolean) => `${business}|${date}|${time}|${threads ? "t" : "f"}`;
  const taken = new Set(held.map((h) => key(h.business, h.date, h.time, h.threads)));
  const seen = new Set<string>();
  for (const it of shown) {
    if (!it.date) continue;
    const k = key(it.business, it.date, it.time ?? null, !!it.threads);
    if (it.date < now.today || (it.date === now.today && !!it.time && it.time <= now.time)) out.set(it.id, "past");
    else if (it.time && taken.has(k)) out.set(it.id, "busy");
    else if (it.time && seen.has(k)) out.set(it.id, "twice");
    if (it.time) seen.add(k);
  }
  return out;
}
