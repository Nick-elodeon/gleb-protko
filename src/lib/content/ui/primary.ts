/**
 * One dark main button per screen state (redesign 13.12, round 2). Pure rules the screens and the tests share.
 */

/** «План» header: «Предложить идеи на неделю» is the main button only for an empty week with no plan waiting or being made
 * (and only once the open plan run is known — it must not flash dark and then turn light). A waiting plan's main button is «Одобрить план». */
export function planPrimary(s: { runKnown: boolean; waiting: boolean; building: boolean; weekHasIdeas: boolean; canApprove: boolean }): "propose" | "approve" | null {
  if (s.waiting) return s.canApprove ? "approve" : null;
  if (!s.runKnown || s.building || s.weekHasIdeas) return null;
  return "propose";
}

/** Calendar: the empty week's main button is «Предложить идеи на неделю»; «Добавить идею» (header and empty block) stays light. */
export function calendarPrimary(s: { empty: boolean; canWrite: boolean; filtered: boolean }): "propose" | null {
  return s.empty && s.canWrite && !s.filtered ? "propose" : null;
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
