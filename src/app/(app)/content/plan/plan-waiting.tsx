/**
 * The plan's decision pieces (incident 14.12: one click on «Отклонить» dropped the whole week). Round 8: the waiting plan is the block
 * «Предложения ИИ» under the calendar (proposals-block.tsx); here stay the confirmation text of «Отклонить все…» and the plate
 * «План … отклонён · Вернуть план». Pure components (no hooks): the screen owns the state, the tests read the element tree.
 */
import { t } from "@/i18n";

/** The text of the confirmation: «Отклонить план на 14 дек — 20 дек?» + «Уберём 13 идей недели. Вернуть можно кнопкой «Вернуть план».» */
export function planRejectText(o: { from: string; to: string; n: number }): { title: string; description: string } {
  return { title: t("content.planBoard.rejectConfirmTitle", { from: o.from, to: o.to }), description: t("content.planBoard.rejectConfirmText", { n: o.n }) };
}

/**
 * «Прежний план на 14 дек — 20 дек отклонён · Вернуть план»: the persistent way back after the toast is gone. Round 6: a light plate of
 * its own (not inside the collapsed «Убранные идеи»), shown only on its own week (`rejectedOnWeek`); with a newer plan of that week it
 * says «На эту неделю уже есть новый план» and offers no «Вернуть план» (the server refuses it).
 */
export function PlanRejectedBanner({ from, to, n, canRestore, busy, onRestore, newer = false }: { from: string; to: string; n: number; canRestore: boolean; busy: boolean; onRestore: () => void; newer?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-stone-2/60 px-3 py-2 text-sm" role="status" data-testid="plan-rejected">
      <span className="min-w-0 flex-1">
        <span className="text-ink-2">{t("content.planBoard.rejectedBanner", { from: nbsp(from), to: nbsp(to) })}</span>
        <span className="block text-micro text-muted">{newer ? t("content.planBoard.rejectedNewer") : t("content.planBoard.rejectedIdeas", { n })}</span>
      </span>
      {canRestore && !newer && <button type="button" className="btn-ghost px-3" disabled={busy} onClick={onRestore} data-testid="plan-restore">{busy ? "…" : t("content.planBoard.restorePlan")}</button>}
    </div>
  );
}

/** Round 6: a date never breaks inside («пн 14 дек» stays on one line). */
export const nbsp = (s: string): string => s.replace(/ /g, "\u00a0");

/** Round 6: the rejected plan's plate is shown on the week it was for (the screen shows one week at a time). */
export const rejectedOnWeek = (r: { from: string; to: string } | null | undefined, monday: string, sunday: string): boolean => !!r && r.from <= sunday && r.to >= monday;
