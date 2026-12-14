/** The plan «Список» view: filters, sort, search and summary of the idea list, all pure. The URL is the state (`pl=list&pq=&ps=&pst=&pu=`). */
import type { IdeaView } from "@/lib/content/d/ideas";
import { awarenessLevels } from "@/lib/content/ie/taxonomy";

export type PlanSort = "date" | "stage" | "brand";
export type PlanUsed = "all" | "open" | "done";
export type PlanListParams = { q: string; sort: PlanSort; stage: string; used: PlanUsed };
export const PLAN_LIST_PARAMS = ["pl", "pq", "ps", "pst", "pu"] as const;
export const DEFAULT_PLAN_LIST: PlanListParams = { q: "", sort: "date", stage: "all", used: "all" };

const isSort = (v: string | null): v is PlanSort => v === "date" || v === "stage" || v === "brand";
const isUsed = (v: string | null): v is PlanUsed => v === "all" || v === "open" || v === "done";

/** Reads the list state from a query string; anything unknown falls back to the default (a bad link never breaks the page). */
export function readPlanList(sp: URLSearchParams): { on: boolean; params: PlanListParams } {
  const stage = sp.get("pst");
  return {
    on: sp.get("pl") === "list",
    params: {
      q: (sp.get("pq") ?? "").slice(0, 120),
      sort: isSort(sp.get("ps")) ? (sp.get("ps") as PlanSort) : "date",
      stage: stage && (AUDIENCES as readonly string[]).includes(stage) ? stage : audienceOf(stage) ?? "all",
      used: isUsed(sp.get("pu")) ? (sp.get("pu") as PlanUsed) : "all",
    },
  };
}

/** Writes the state into a copy of `current`, keeping every other parameter (the page's own `view=`, the calendar's). Defaults are omitted. */
export function writePlanList(current: URLSearchParams | string, on: boolean, p: PlanListParams): string {
  const sp = new URLSearchParams(typeof current === "string" ? current : current.toString());
  for (const k of PLAN_LIST_PARAMS) sp.delete(k);
  if (on) {
    sp.set("pl", "list");
    if (p.q.trim()) sp.set("pq", p.q.trim());
    if (p.sort !== "date") sp.set("ps", p.sort);
    if (p.stage !== "all") sp.set("pst", p.stage);
    if (p.used !== "all") sp.set("pu", p.used);
  }
  return sp.toString();
}

export const isFiltered = (p: PlanListParams) => !!p.q.trim() || p.stage !== "all" || p.used !== "all";
export const stageOf = (i: IdeaView): string => i.ie?.analysis?.awareness ?? "";

/**
 * Round 4: «Для кого» in plain words instead of the funnel terms («не знает о проблеме…»): three groups a business owner uses —
 * new people (unaware / problem), those who compare (solution / product), those ready to buy (most).
 */
export const AUDIENCES = ["new", "compare", "ready"] as const;
export type Audience = (typeof AUDIENCES)[number];
export function audienceOf(awareness: string | null | undefined): Audience | null {
  if (awareness === "unaware" || awareness === "problem") return "new";
  if (awareness === "solution" || awareness === "product") return "compare";
  if (awareness === "most") return "ready";
  return null;
}
/** Rubric slugs (community, results…) → the plain rubric name; a name typed by the person stays as it is. */
export const PILLAR_PLAIN: Record<string, string> = { community: "Сообщество", results: "Результаты", experience: "Опыт клиентов", education: "Польза", offer: "Предложение", home_tubs: "Домашние купели" };
export const pillarName = (p: string | null | undefined): string => (p ? PILLAR_PLAIN[p] ?? p : "");
const stageRank = (s: string) => { const n = (awarenessLevels as readonly string[]).indexOf(s); return n < 0 ? 99 : n; };

/**
 * The ideas of the plan list — round 4: the SAME set as «Идеи недели» and the calendar (`isPlanIdea`): every idea that is not dropped,
 * Threads texts of the plan included (a «Лента Threads» feed draft never reaches the page: `listIdeas` leaves it out).
 */
export const listable = (ideas: readonly IdeaView[]) => ideas.filter((i) => i.status !== "dropped");

type Names = { brand: (b: string | null) => string };
export function applyPlanList(ideas: readonly IdeaView[], p: PlanListParams, names: Names): IdeaView[] {
  const words = p.q.toLowerCase().split(/\s+/u).filter(Boolean);
  const rows = ideas.filter((i) => {
    if (p.stage !== "all" && audienceOf(stageOf(i)) !== p.stage) return false;
    if (p.used !== "all" && (p.used === "done") !== !!i.used) return false;
    if (!words.length) return true;
    const text = [i.title, i.hook, i.pillar, pillarName(i.pillar), i.rubric, names.brand(i.business)].filter(Boolean).join(" \n ").toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const stamp = (i: IdeaView) => (i.date ? `${i.date} ${i.time ?? "00:00"}` : null);
  return rows.map((row, index) => ({ row, index })).sort((a, b) => {
    let d = 0;
    if (p.sort === "date") { const x = stamp(a.row), y = stamp(b.row); d = x === null ? (y === null ? 0 : 1) : y === null ? -1 : x.localeCompare(y); }
    else if (p.sort === "stage") d = stageRank(stageOf(a.row)) - stageRank(stageOf(b.row));
    else d = names.brand(a.row.business).localeCompare(names.brand(b.row.business));
    return d || a.index - b.index;
  }).map((x) => x.row);
}

export type PlanSummary = { total: number; decision: number; categories: number; used: number };
/** «N идей · с целью покупки · категорий · использовано» over what is shown. */
export function summarize(shown: readonly IdeaView[]): PlanSummary {
  return {
    total: shown.length,
    decision: shown.filter((i) => stageOf(i) === "most").length,
    categories: new Set(shown.map((i) => i.pillar).filter(Boolean)).size,
    used: shown.filter((i) => i.used).length,
  };
}

/** The text of «Скопировать список» / «Скачать .txt»: exactly the visible rows, in the visible order. */
export function ideasAsText(rows: ReadonlyArray<{ title: string; hook?: string; brand?: string; date?: string }>): string {
  return rows.map((row, index) => [`${index + 1}. ${row.title}`, row.brand ? `   ${row.brand}${row.date ? ` · ${row.date}` : ""}` : row.date ? `   ${row.date}` : "", row.hook ? `   ${row.hook}` : ""].filter(Boolean).join("\n")).join("\n\n");
}
