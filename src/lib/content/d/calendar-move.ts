/**
 * Drag-and-drop on the content calendar (posts and plan ideas): what can be dragged, where it lands, what the drop does.
 * Pure (no DB, no React): the calendar screen and the plan board use it on the client, the plan API checks the same rules.
 * Reasons are codes; the screen turns them into words (`content.planCal.*`).
 */

export type CalKind = "post" | "idea";
/** One card of the calendar: a post (any status) or an idea of the plan without a post. */
export type CalItem = {
  kind: CalKind; id: string; status: string;
  /** Riga day YYYY-MM-DD and time HH:mm; null = no day yet (an undated idea) */
  date: string | null; time: string | null;
  /** an idea that already has a post / a Threads text of the plan */
  postId?: string | null; threads?: boolean;
};

export type LockReason = "published" | "publishing" | "live_no_rights" | "idea_has_post" | "idea_done" | "threads" | "no_rights";
export type DragRule = { draggable: true; needsUnschedule: boolean } | { draggable: false; reason: LockReason };

/** Statuses of a post that is in the schedule: moving it = take it off the schedule and schedule again (needs the approver). */
export const LIVE_POST = ["approved", "scheduled"] as const;
const isLive = (s: string) => (LIVE_POST as readonly string[]).includes(s);

/** Can this card be dragged, and does the drop need «снять с расписания» first. */
export function dragRule(it: CalItem, o: { canWrite: boolean; canApprove: boolean }): DragRule {
  if (!o.canWrite) return { draggable: false, reason: "no_rights" };
  if (it.kind === "post") {
    if (it.status === "published") return { draggable: false, reason: "published" };
    if (it.status === "publishing") return { draggable: false, reason: "publishing" };
    if (isLive(it.status)) return o.canApprove ? { draggable: true, needsUnschedule: true } : { draggable: false, reason: "live_no_rights" };
    return { draggable: true, needsUnschedule: false };
  }
  if (it.threads) return { draggable: false, reason: "threads" };
  if (it.status === "done") return { draggable: false, reason: "idea_done" };
  if (it.postId || it.status === "in_work") return { draggable: false, reason: "idea_has_post" };
  if (it.status === "dropped") return { draggable: false, reason: "idea_done" };
  return { draggable: true, needsUnschedule: false };
}

export type DropTarget = { day: string | null; time: string | null };
export type MoveProblem = "past" | "same" | "no_day_for_post";
export type MovePlan = { ok: true; date: string | null; time: string | null } | { ok: false; problem: MoveProblem };

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_TIME = "12:00";

/**
 * Where a dropped card lands. A day cell keeps the card's time; an hour cell sets the time too. `now` is Riga local
 * «YYYY-MM-DDTHH:mm»: a post cannot land in the past (the server refuses it as well); an idea cannot land on a past day.
 * The «Идеи без даты» area (`day: null`) takes ideas only.
 */
export function planMove(it: CalItem, to: DropTarget, now: string): MovePlan {
  if (to.day === null) {
    if (it.kind === "post") return { ok: false, problem: "no_day_for_post" };
    return it.date === null ? { ok: false, problem: "same" } : { ok: true, date: null, time: null };
  }
  if (!YMD.test(to.day)) return { ok: false, problem: "same" };
  const time = to.time && HM.test(to.time) ? to.time : it.time && HM.test(it.time) ? it.time : DEFAULT_TIME;
  if (to.day === it.date && time === it.time) return { ok: false, problem: "same" };
  const today = now.slice(0, 10);
  if (it.kind === "idea" ? to.day < today : `${to.day}T${time}` <= now.slice(0, 16)) return { ok: false, problem: "past" };
  return { ok: true, date: to.day, time };
}

/** Time of an hour cell from the pointer: the upper half = :00, the lower half = :30. */
export function snapTime(hour: number, fraction: number): string {
  const h = Math.max(0, Math.min(23, Math.trunc(hour)));
  return `${String(h).padStart(2, "0")}:${fraction >= 0.5 ? "30" : "00"}`;
}

/** Rows of the week grid: from 07 to 22, widened to cover every card of the week (a 06:30 story still shows). */
export function hourRange(times: (string | null)[], from = 7, to = 22): number[] {
  let a = from, b = to;
  for (const t of times) {
    if (!t || !HM.test(t)) continue;
    const h = Number(t.slice(0, 2));
    if (h < a) a = h;
    if (h > b) b = h;
  }
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

/** Cards of one day sorted by time, then posts before ideas (a post is the real thing). */
export function sortDay<T extends Pick<CalItem, "time" | "kind">>(list: T[]): T[] {
  return [...list].sort((x, y) => (x.time ?? "99:99").localeCompare(y.time ?? "99:99") || (x.kind === y.kind ? 0 : x.kind === "post" ? -1 : 1));
}

/** The 6×7 (or 5×7) month grid of the month `ym` (YYYY-MM), Monday first; days outside the month are kept for the frame. */
export function monthCells(ym: string): string[] {
  const [y, m] = ym.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const wd = (first.getUTCDay() + 6) % 7;
  const start = new Date(first.getTime() - wd * 86_400_000);
  const cells = Array.from({ length: 42 }, (_, i) => new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10));
  return cells.slice(35).some((d) => d.slice(0, 7) === ym) ? cells : cells.slice(0, 35);
}

/** Month `ym` shifted by `n` months. */
export function shiftMonth(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** Apply a move to a list (optimistic screen state); the card keeps everything else. */
export function applyMove<T extends CalItem>(list: T[], id: string, kind: CalKind, date: string | null, time: string | null): T[] {
  return list.map((x) => (x.id === id && x.kind === kind ? { ...x, date, time } : x));
}
