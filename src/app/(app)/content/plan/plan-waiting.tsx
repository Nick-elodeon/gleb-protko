/**
 * The plan's decision banners (incident 14.12: the banner came after the first paint, pushed the page down, and a click meant for «⋯»
 * landed on «Отклонить», which dropped the whole week in one click). Now:
 *  - the page renders the banner with its first paint (the run is read on the server); while the run is unknown a fixed-height
 *    placeholder keeps its place;
 *  - «Одобрить план» stays top-right, «Отклонить план…» is a quiet link at the bottom-left of the card, and it only opens a confirmation
 *    («Отмена» has the focus); after the «Нет» the toast has «Отменить» and the banner «План … отклонён · Вернуть план» stays.
 * Pure components (no hooks): the screen owns the state, the tests read the element tree.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { t } from "@/i18n";

/** The text of the confirmation: «Отклонить план на 14 дек — 20 дек?» + «Уберём 13 идей недели. Вернуть можно кнопкой «Вернуть план».» */
export function planRejectText(o: { from: string; to: string; n: number }): { title: string; description: string } {
  return { title: t("content.planBoard.rejectConfirmTitle", { from: o.from, to: o.to }), description: t("content.planBoard.rejectConfirmText", { n: o.n }) };
}

/** While the open run is not known yet (the server could not read it): the banner's place is kept, nothing below moves when it comes. */
export function PlanBannerPlaceholder() {
  return <div className="card h-[148px] animate-pulse bg-stone-2/40" aria-hidden data-testid="plan-banner-placeholder" />;
}

export function PlanWaitingCard({ title, children, note, canApprove, approvePrimary, busy, decisionsHref, onApprove, onAskReject }: {
  title: string; children?: ReactNode; note?: ReactNode; canApprove: boolean; approvePrimary: boolean; busy: boolean; decisionsHref: string;
  onApprove: () => void; /** opens the confirmation; never rejects by itself */ onAskReject: () => void;
}) {
  return (
    <div className="card space-y-3 border-primary/40 p-4" data-testid="plan-waiting">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="h2">{title}</p>
        {canApprove
          ? <button type="button" className={approvePrimary ? "btn-primary px-3" : "btn-ghost px-3"} disabled={busy} onClick={onApprove} data-testid="plan-approve">{t("content.planBoard.utverditPlan")}</button>
          : <Link href={decisionsHref} className="btn-ghost px-3">{t("content.planBoard.otkrytVResheniyah")}</Link>}
      </div>
      {children}
      {(note || canApprove) && (
        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-line pt-3">
          {/* «Отклонить» is far from every other control: bottom-left of the card, quiet, and it asks first */}
          {canApprove && <button type="button" className="btn-quiet order-first -ml-2 text-xs text-muted hover:text-bad-text" disabled={busy} onClick={onAskReject} data-testid="plan-reject">{t("content.planBoard.rejectAsk")}</button>}
          {/* round 6: left-aligned text (right-aligned it broke as «…на неделе пн 14 дек / — вс 20 дек — …»); dates never break */}
          {note && <div className="min-w-0 flex-1 basis-64 text-left text-xs text-muted" data-testid="plan-note">{note}</div>}
        </div>
      )}
    </div>
  );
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
