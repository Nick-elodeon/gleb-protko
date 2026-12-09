/**
 * P1-14: «План» has ONE row of views — «Идеи» (the week board), «Календарь» (with its own День/Неделя/Месяц zoom) and «Список» (the idea list).
 * The last view is remembered in a cookie, so «Контент» and the «План» tab open where the person left (a server redirect can read a cookie, not localStorage).
 */
export const PLAN_VIEWS = ["ideas", "calendar", "list"] as const;
export type PlanView = (typeof PLAN_VIEWS)[number];
export const PLAN_VIEW_COOKIE = "gp_content_view";
export const DEFAULT_PLAN_VIEW: PlanView = "calendar";

export const isPlanView = (v: unknown): v is PlanView => typeof v === "string" && (PLAN_VIEWS as readonly string[]).includes(v);

/** The address of a view. «Список» keeps the list's own `pl=list` marker (its filters live next to it). */
export function planViewHref(view: PlanView): string {
  return view === "calendar" ? "/content/plan?view=calendar" : view === "list" ? "/content/plan?pl=list" : "/content/plan?view=ideas";
}

type Sp = { view?: string | string[]; pl?: string | string[]; idea?: string | string[]; run?: string | string[]; wk?: string | string[]; g?: string | string[] };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Which view an address shows. Null = the address names none (a bare `/content/plan`): the remembered one opens. */
export function planViewOf(sp: Sp): PlanView | null {
  const view = one(sp.view);
  if (view === "calendar") return "calendar";
  if (one(sp.pl) === "list") return "list";
  // `?idea=` / `?run=` (links from the calendar, the studio, trends) and the board's own week/grouping open the board
  if (view === "ideas" || view === "plan" || one(sp.idea) || one(sp.run) || one(sp.wk) || one(sp.g)) return "ideas";
  return null;
}

/** The remembered view from the cookie value; anything unknown → the default (calendar, as «Контент» always opened). */
export const rememberedPlanView = (cookie: string | undefined | null): PlanView => (isPlanView(cookie) ? cookie : DEFAULT_PLAN_VIEW);

/** The cookie string the browser writes when a view is shown (a year, the whole panel). */
export const planViewCookie = (view: PlanView) => `${PLAN_VIEW_COOKIE}=${view}; path=/; max-age=31536000; samesite=lax`;

/** The board week in the address: `wk=<monday>`; the offset in weeks from this week's Monday. Bad values → this week. */
export function weekOffsetOf(wk: string | null | undefined, thisMonday: string): number {
  if (!wk || !/^\d{4}-\d{2}-\d{2}$/.test(wk)) return 0;
  const a = Date.parse(`${wk}T12:00:00Z`), b = Date.parse(`${thisMonday}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  const n = Math.round((a - b) / (7 * 86400000));
  return Math.abs(n) > 520 ? 0 : n;
}
