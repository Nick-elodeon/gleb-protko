/**
 * Round 8 (owner 14.12): «План» has ONE view — the calendar (only what is accepted) with «Предложения ИИ на неделю» under it.
 * The views «Идеи недели» (`?view=ideas`, `wk=`, `g=`) and «Список идей» (`?pl=list&pq=…`) are gone; their addresses — and `?run=<id>`
 * of a plan card — still work: they redirect to the calendar on the week they named. `?idea=<id>` keeps opening the idea's window.
 * Pure.
 */
type Sp = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** The calendar's own parameters (cal/url.ts) and the idea window's: kept on the way. */
const KEEP = ["cview", "date", "brand", "net", "status", "type", "idea", "more", "make"] as const;
/** The parameters of the removed views. */
const LEGACY = ["view", "pl", "pq", "ps", "pst", "pu", "wk", "g", "run"] as const;

/**
 * Where an address of the removed views goes now, or null when it needs no redirect. `runFrom` — the first day of the plan run of
 * `?run=`; `ideaDate` — the day of the idea of `?idea=` when the address names no date (the window opens over the idea's week).
 */
export function legacyPlanHref(sp: Sp, o: { runFrom?: string | null; ideaDate?: string | null } = {}): string | null {
  const view = one(sp.view);
  const legacy = (view !== undefined && view !== "calendar") || LEGACY.some((k) => k !== "view" && one(sp[k]) !== undefined);
  const dateFor = !one(sp.date) ? (one(sp.wk) && YMD.test(one(sp.wk)!) ? one(sp.wk)! : o.runFrom && YMD.test(o.runFrom) ? o.runFrom : o.ideaDate && YMD.test(o.ideaDate) ? o.ideaDate : null) : null;
  if (!legacy && !dateFor) return null;
  const q = new URLSearchParams();
  for (const k of KEEP) { const v = one(sp[k]); if (v !== undefined && v !== "") q.set(k, v); }
  if (dateFor) q.set("date", dateFor);
  // the proposals block is under the calendar: a plan card («Предложения ИИ: N на …») lands on it
  const hash = one(sp.run) ? "#plan-proposals" : "";
  const qs = q.toString();
  return `/content/plan${qs ? `?${qs}` : ""}${hash}`;
}
