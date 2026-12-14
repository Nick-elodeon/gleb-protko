/**
 * One dark main button per screen state (redesign 13.12, round 2). Pure rules the screens and the tests share.
 */

/** Round 8: the main button of «План» is the proposals block's (`proposalsPrimary`, plan-proposals-view.ts): «Взять все» / «Предложить идеи на неделю». */

/** Calendar: the empty week's main button is «Предложить идеи на неделю»; «Добавить идею» (header and empty block) stays light. */
export function calendarPrimary(s: { empty: boolean; canWrite: boolean; filtered: boolean; /** round 7: every day of the period is before today */ past?: boolean }): "propose" | null {
  return s.empty && s.canWrite && !s.filtered && !s.past ? "propose" : null;
}

/** «Материалы» side panel of one photo: «Сделать пост» is the main button; the other formats live under «⋯». */
export const POOL_PHOTO_PRIMARY = "post" as const;

/** Calendar side panel of one entry: the one main button. Ideas → «Сделать пост»; a post waiting for approval → «Одобрить и запланировать»;
 * any other post → «Открыть пост». Everything else (formats, «Разобрать заново», «Перенести», «Открыть в плане») is under «⋯». */
export function entryPrimary(e: { kind: string; status: string; canMake: boolean; canApprove?: boolean }): "make" | "approve" | "open" {
  if (e.kind === "idea") return e.canMake ? "make" : "open";
  if (["ready", "pending_approval", "review"].includes(e.status) && e.canApprove !== false) return "approve";
  return "open";
}
