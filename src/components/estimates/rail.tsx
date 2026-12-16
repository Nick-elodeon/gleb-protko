"use client";
/**
 * The right edge of the estimate: a fixed column of round buttons (always on screen, 52 px, a small label under each) —
 * «Помощник», «Вопросы» (with the number of open questions), «Жалюзи» (supplier price for the active window), «Маржа» (owner
 * only) — and the floating panel each opens (~400 px, stays in view while the estimate scrolls, × or Esc closes it).
 * Also the two simple panels: «Вопросы» (every default the fill took, asked as a question: option chips, or «Верно» / «Изменить…»
 * which points at the row; «Подтвердить все»; «Всё проверено ✓» when none) and «Маржа» (the internal cost section «Pašizmaksas
 * aprēķins»: the owner and the estimators, never the client's PDF).
 * A phone (< 640 px): the rail is a compact row fixed above the app's bottom navigation (the totals bar sits on it), and a panel
 * is a full-screen sheet between the app's top bar and that navigation (`PHONE_RAIL`, `PHONE_PANEL`).
 */
import { useEffect, useRef, type ReactNode } from "react";
import clsx from "clsx";
import { fmtMoney } from "@/lib/money";
import type { EstimateResult, Warning } from "@/lib/estimates/calc";
import type { EstimateDoc } from "@/lib/estimates/types";
import { questionRow, questionsOf, questionText, windowTitle, type Question } from "@/lib/estimates/ui";
import { checkCount } from "@/lib/estimates/pdf-check";
import { NumCell } from "./fields";
import { t } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
export type PanelId = "assistant" | "questions" | "margin";

/** Phone: the rail as one row of 56 px over the app's bottom navigation (64 px + the safe area); bar.tsx stands on it. */
export const PHONE_RAIL = "max-sm:inset-x-0 max-sm:top-auto max-sm:bottom-[calc(4rem_+_env(safe-area-inset-bottom))] max-sm:h-14 max-sm:flex-row max-sm:items-center max-sm:justify-around max-sm:gap-0 max-sm:border-t max-sm:border-line max-sm:bg-white/95 max-sm:px-2 max-sm:backdrop-blur";
/** Phone: a panel is a full-screen sheet between the app's top bar (56 px, above it) and its bottom navigation, over the rail and the bar. */
export const PHONE_PANEL = "max-sm:inset-x-0 max-sm:top-14 max-sm:bottom-[calc(4rem_+_env(safe-area-inset-bottom))] max-sm:w-auto max-sm:max-h-none max-sm:rounded-none max-sm:border-x-0 max-sm:border-t-0";

const ICON: Record<"assistant" | "questions" | "blinds" | "margin", ReactNode> = {
  assistant: <path d="M4 5h16v11H9l-5 4z" />,
  questions: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5M12 17h.01" /></>,
  blinds: <path d="M4 4h16M5 8h14M5 12h14M5 16h14M12 16v5" />,
  margin: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
};

export function Rail({ panel, onPanel, onBlinds, questions, canCost, canWrite }: {
  panel: PanelId | null; onPanel: (p: PanelId | null) => void; onBlinds: () => void; questions: number; canCost: boolean; canWrite: boolean;
}) {
  const btn = (id: PanelId | "blinds", label: string, aria: string, onClick: () => void, badge?: number) => {
    const on = id === panel;
    return (
      <div key={id} className="flex flex-col items-center gap-1 max-sm:flex-1 max-sm:gap-0.5">
        <button type="button" data-rail={id} aria-label={aria} aria-pressed={id === "blinds" ? undefined : on} title={aria} onClick={onClick}
          className={clsx("relative flex h-[52px] w-[52px] items-center max-sm:h-8 max-sm:w-12 justify-center rounded-full border shadow-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
            id === "assistant" || on ? "border-ink bg-ink text-white hover:bg-ink-2" : "border-line bg-white text-ink hover:border-ink")}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{ICON[id]}</svg>
          {!!badge && <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-warn px-1 text-micro font-semibold text-ink tabular-nums" data-badge="">{badge}</span>}
        </button>
        <span className="text-micro text-ink-2">{label}</span>
      </div>
    );
  };
  const toggle = (p: PanelId) => () => onPanel(panel === p ? null : p);
  return (
    <nav aria-label={t("estimates.rail.label")} className={clsx("fixed right-3 top-28 z-fab flex flex-col items-center gap-3 print:hidden", PHONE_RAIL)} data-rail-nav="">
      {canWrite && btn("assistant", t("estimates.rail.assistant"), t("estimates.rail.assistantHint"), toggle("assistant"))}
      {btn("questions", t("estimates.rail.questions"), t("estimates.rail.questionsHint", { n: questions }), toggle("questions"), questions)}
      {canWrite && btn("blinds", t("estimates.rail.blinds"), t("estimates.rail.blindsHint"), onBlinds)}
      {canCost && btn("margin", t("estimates.rail.margin"), t("estimates.rail.marginHint"), toggle("margin"))}
    </nav>
  );
}

/** The floating panel next to the rail: header with ×, scrolling body, optional footer; Esc closes; focus goes in and back. */
export function Panel({ id, title, onClose, children, footer, tall }: { id: PanelId; title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; /** From under the header down to the bar (the assistant). */ tall?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.querySelector<HTMLElement>(`[data-rail="${id}"]`);
    requestAnimationFrame(() => (box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? box.current?.querySelector<HTMLElement>("button"))?.focus());
    return () => { if (box.current?.contains(document.activeElement) || document.activeElement === document.body) opener?.focus(); };
  }, [id]);
  return (
    <div ref={box} role="dialog" aria-modal="false" aria-label={typeof title === "string" ? title : undefined} data-panel={id}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); onClose(); } }}
      className={clsx("fixed right-[84px] top-20 z-sheet flex w-[min(420px,calc(100vw-108px))] flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-pop print:hidden",
        // never over the bottom bar (its totals and «Скачать PDF» stay visible)
        tall ? "bottom-[104px]" : "max-h-[calc(100vh-200px)]", PHONE_PANEL)}>
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1 text-body font-semibold">{title}</div>
        <button type="button" aria-label={t("estimates.rail.close")} title={t("estimates.rail.close")} onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full text-h text-muted hover:bg-stone hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink">×</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      {footer && <div className="border-t border-line">{footer}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ «Вопросы»

/** Count shown on the rail: the open questions and the warnings of the check (pdf-check.ts) — the same number everywhere. */
export const openCount = (doc: EstimateDoc, r: EstimateResult) => checkCount(doc, r);

export function QuestionsPanel({ doc, r, ro, busy, onClose, onAnswer, onKeep, onKeepAll, onShow, onEdit, onShowWarning, warnText, focus }: {
  doc: EstimateDoc; r: EstimateResult; ro: boolean; busy: string | null; onClose: () => void;
  onAnswer: (q: Question, value: string) => void; onKeep: (q: Question) => void; onKeepAll: () => void;
  /** Scroll to the question's row and point at it; `onEdit` also puts the cursor into its cell. */
  onShow: (q: Question) => void; onEdit: (q: Question) => void;
  /** «Показать» of a «Важно» item: scroll to its line. */ onShowWarning?: (w: Warning) => void;
  warnText: (w: Warning) => string;
  /** The row whose questions are asked about (from its amber dot): those first. */ focus?: string | null;
}) {
  const all = questionsOf(doc);
  const qs = focus ? [...all.filter((q) => questionRow(doc, q) === focus), ...all.filter((q) => questionRow(doc, q) !== focus)] : all;
  const n = all.length + r.warnings.length;
  return (
    <Panel id="questions" title={n ? t("estimates.q.title", { n }) : t("estimates.q.titleNone")} onClose={onClose}
      footer={all.length > 1 && !ro ? <div className="flex justify-end px-3 py-2"><button type="button" className="btn-ghost min-h-10" onClick={onKeepAll}>{t("estimates.q.keepAll", { n: all.length })}</button></div> : undefined}>
      {n === 0 && <p className="px-4 py-10 text-center text-body text-ok-text" data-q-empty="">{t("estimates.q.none")}</p>}
      {r.warnings.length > 0 && (
        <div className="border-b border-line px-4 py-3" data-q-important="">
          <div className="text-small font-semibold text-warn-text">{t("estuxe.q.important", { n: r.warnings.length })}</div>
          <p className="text-micro text-muted">{t("estuxe.q.importantHint")}</p>
          <ul className="mt-1.5 space-y-1.5">
            {r.warnings.map((w, i) => (
              <li key={i} className="flex items-start gap-2 text-small" data-warning={w.code}>
                <span className="flex-1 text-warn-text">⚠ {warnText(w)}</span>
                <button type="button" className="min-h-9 shrink-0 rounded-full border border-line px-3 text-small hover:border-ink" onClick={() => onShowWarning?.(w)}>{t("estuxe.q.show")}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {qs.length > 0 && (
        <div className="border-b border-line bg-stone/50 px-4 py-2" data-q-check="">
          <div className="text-small font-semibold">{t("estuxe.q.check", { n: qs.length })}</div>
          <p className="text-micro text-muted">{t("estuxe.q.checkHint")}</p>
        </div>
      )}
      {qs.map((q) => {
        const p = doc.positions[q.pi];
        const row = questionRow(doc, q);
        const text = questionText(q.text);
        return (
          <div key={`${q.positionId}:${q.index}`} className="border-b border-line px-4 py-3 text-small leading-snug" data-question={q.key}>
            <button type="button" className="block w-full text-left hover:underline" onClick={() => onShow(q)} title={t("estimates.q.showHint")}>
              <span className="block text-micro text-muted">{windowTitle(q.pi)}{p?.room ? ` · ${p.room}` : ""}</span>
              <span className="mt-0.5 block text-body text-ink">{text}</span>
            </button>
            {!ro && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {q.options.map((o) => (
                  <button key={o.value} type="button" disabled={busy === q.positionId} onClick={() => onAnswer(q, o.value)}
                    className="min-h-9 rounded-full border border-line bg-white px-3 text-small hover:border-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink disabled:opacity-50">{o.label}</button>
                ))}
                {!q.options.length && (
                  <button type="button" disabled={busy === q.positionId} onClick={() => onKeep(q)}
                    className="min-h-9 rounded-full border border-ink bg-ink px-3 text-small text-white hover:bg-ink-2 disabled:opacity-50">{t("estimates.q.yes")}</button>
                )}
                {!q.options.length && row && (
                  <button type="button" onClick={() => onEdit(q)} className="min-h-9 rounded-full border border-line px-3 text-small hover:border-ink">{t("estimates.q.edit")}</button>
                )}
                {row && <button type="button" onClick={() => onShow(q)} className="min-h-9 rounded-full px-3 text-small text-ink-2 underline-offset-2 hover:underline">{t("estuxe.q.show")}</button>}
              </div>
            )}
          </div>
        );
      })}
    </Panel>
  );
}

// ------------------------------------------------------------------ «Маржа» (internal, owner)

const COST_LABEL = { fabric: "Audums", work: "Darbs", tape: "Lenta", hooks: "Furnitūra", rail: "Sliedes", other: "Citi" } as const;

export function MarginPanel({ doc, r, ro, onClose, setCostOther }: { doc: EstimateDoc; r: EstimateResult; ro: boolean; onClose: () => void; setCostOther: (v: number) => void }) {
  return (
    <Panel id="margin" title={<span className="flex items-center gap-2">Pašizmaksas aprēķins <span className="rounded-full bg-warn/15 px-2 py-0.5 text-micro text-warn-text">{t("estimates.ui.internal")}</span></span>} onClose={onClose}>
      <div className="space-y-3 px-4 py-3">
        <div className="grid grid-cols-2 gap-2">
          <Stat label={r.cost.complete ? t("estimates.ui.costTotal") : t("estimates.ui.costKnown")} value={eur(r.cost.total)} />
          <Stat label={t("estimates.ui.margin")} value={r.cost.complete ? `${eur(r.cost.margin)}${r.cost.marginPercent !== null ? ` · ${String(r.cost.marginPercent).replace(".", ",")} %` : ""}` : "—"}
            tone={!r.cost.complete ? undefined : r.cost.margin < 0 ? "bad" : "ok"} />
        </div>
        {!r.cost.complete && <p className="text-small text-warn-text">{t("estimates.ui.marginIncomplete", { list: r.cost.missing.slice(0, 6).join(", ") + (r.cost.missing.length > 6 ? "…" : "") })}</p>}
        <div className="flex justify-between text-small"><span className="text-muted">{t("estimates.ui.revenueNet")}</span><span className="tabular-nums">{eur(r.cost.revenueNet)}</span></div>
        <table className="w-full text-small">
          <thead><tr className="text-left text-micro text-muted"><th className="py-1 font-medium">Nosaukums</th><th className="text-right font-medium">Skaits</th><th className="text-right font-medium">Iepirk.</th><th className="text-right font-medium">Summa</th></tr></thead>
          <tbody>
            {r.cost.rows.map((c, i) => (
              <tr key={i} className="border-t border-line align-top">
                <td className="py-1 pr-2">{COST_LABEL[c.key]}{c.name ? <span className="block text-micro text-muted">{c.name}</span> : null}</td>
                <td className="text-right tabular-nums">{String(c.qty).replace(".", ",")}</td>
                <td className={clsx("text-right tabular-nums", !c.unit && "text-warn-text")}>{c.unit ? eur(c.unit) : "?"}</td>
                <td className="text-right tabular-nums">{eur(c.total)}</td>
              </tr>
            ))}
            <tr className="border-t border-line">
              <td className="py-1">Citi</td><td /><td />
              <td className="w-28"><NumCell look="box" label="Citi" money disabled={ro} value={doc.costOther || null} onChange={(v) => setCostOther(v ?? 0)} /></td>
            </tr>
          </tbody>
        </table>
        <p className="text-micro text-muted">{t("estimates.ui.costHint")}</p>
      </div>
    </Panel>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "ok" | "bad" }) {
  return (
    <div className="rounded-xl bg-stone px-3 py-2">
      <div className="text-micro text-muted">{label}</div>
      <div className={clsx("text-body font-semibold tabular-nums", tone === "ok" && "text-ok-text", tone === "bad" && "text-bad-text")}>{value}</div>
    </div>
  );
}
