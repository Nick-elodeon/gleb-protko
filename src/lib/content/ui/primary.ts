/**
 * One dark main button per screen state (redesign 13.12, round 2). Pure rules the screens and the tests share.
 */

/** «План» header: «Предложить идеи на неделю» is the main button only for an empty week with no plan waiting or being made
 * (and only once the open plan run is known — it must not flash dark and then turn light). A waiting plan's main button is «Одобрить план». */
export function planPrimary(s: { runKnown: boolean; waiting: boolean; building: boolean; weekHasIdeas: boolean; canApprove: boolean; /** Round 4: the waiting plan is of ANOTHER week than the one on screen. */ waitingElsewhere?: boolean;
  /** Round 7: the week on screen is over (its Sunday is before today): nothing is proposed for days that passed. */ pastWeek?: boolean }): "propose" | "approve" | null {
  if (s.pastWeek) return null;
  // round 4: a plan of another week waiting does not take the main button of an empty week: «Предложить идеи на неделю» for THIS week
  // stays dark; the other week's plan is a light banner «План на 14–20 дек ждёт одобрения → Показать»
  if (s.waiting && !s.waitingElsewhere) return s.canApprove ? "approve" : null;
  if (!s.runKnown || s.building || s.weekHasIdeas) return null;
  return "propose";
}

/** Calendar: the empty week's main button is «Предложить идеи на неделю»; «Добавить идею» (header and empty block) stays light. */
export function calendarPrimary(s: { empty: boolean; canWrite: boolean; filtered: boolean; /** round 7: every day of the period is before today */ past?: boolean }): "propose" | null {
  return s.empty && s.canWrite && !s.filtered && !s.past ? "propose" : null;
}

/** «Фото и видео» side panel of one photo: «Сделать пост» is the main button; the other formats live under «⋯». */
export const POOL_PHOTO_PRIMARY = "post" as const;

/** Calendar side panel of one entry: the one main button. Ideas → «Сделать пост»; a post waiting for approval → «Одобрить и запланировать»;
 * any other post → «Открыть пост». Everything else (formats, «Разобрать заново», «Перенести», «Открыть в плане») is under «⋯». */
export function entryPrimary(e: { kind: string; status: string; canMake: boolean; canApprove?: boolean }): "make" | "approve" | "open" {
  if (e.kind === "idea") return e.canMake ? "make" : "open";
  if (["ready", "pending_approval", "review"].includes(e.status) && e.canApprove !== false) return "approve";
  return "open";
}
