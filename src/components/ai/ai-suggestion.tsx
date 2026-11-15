"use client";
/**
 * `AISuggestion` (SPEC §2.4, D-33) — the frame of an AI result. States:
 * - loading: skeleton + «обычно 10 с» + «Отменить»;
 * - ready: «✦ Черновик ИИ — проверьте и сохраните» + content;
 * - edited: «✦ Черновик ИИ · изменён вами»;
 * - error: «[Заполнить вручную] [Повторить]»;
 * - unavailable (no key / limit): renders `fallback` (a `HumanStep`) or nothing;
 * - stale: yellow line «… изменился после черновика · [Переделать]», the main action is disabled (`onPrimary` ignored).
 * Colour `ai` / `ai-soft` only for ✦ and the frame.
 */
import type { ReactNode } from "react";

export type AISuggestionState = "loading" | "ready" | "edited" | "error" | "unavailable" | "stale";

export type AISuggestionProps = {
  state: AISuggestionState;
  children?: ReactNode;
  /** Short label of the result («Похоже на чек: 42,50 €, Depo»). */
  title?: string;
  /** Main action («Создать расход»). Disabled when stale. */
  primary?: { label: string; onClick: () => void; busy?: boolean };
  onCancel?: () => void;
  onRetry?: () => void;
  onManual?: () => void;
  /** stale: what changed («Замер изменился после черновика»). */
  staleText?: string;
  onRedo?: () => void;
  error?: string | null;
  /** unavailable: what to show instead (HumanStep). */
  fallback?: ReactNode;
  /** «Почему ИИ так предлагает ▸» */
  why?: ReactNode;
};

export function AISuggestion({ state, children, title, primary, onCancel, onRetry, onManual, staleText, onRedo, error, fallback, why }: AISuggestionProps) {
  if (state === "unavailable") return <>{fallback ?? null}</>;
  if (state === "loading") {
    return (
      <div role="status" aria-live="polite" className="rounded-[10px] border border-ai/30 bg-ai-soft p-3">
        <div className="flex items-center gap-2 text-[14px] text-ink">
          <span aria-hidden className="text-ai">✦</span> ИИ готовит черновик… <span className="text-muted">обычно 10 с</span>
          {onCancel && <button type="button" className="btn-quiet ml-auto min-h-[36px]" onClick={onCancel}>Отменить</button>}
        </div>
        <div aria-hidden className="mt-2 space-y-2">
          <div className="h-3 w-3/4 animate-pulse rounded bg-ai/15" />
          <div className="h-3 w-1/2 animate-pulse rounded bg-ai/15" />
        </div>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div role="alert" className="rounded-[10px] border border-line bg-white p-3 text-[14px]">
        <p className="text-ink"><span aria-hidden className="text-ai">✦</span> {error || "ИИ не справился с этим шагом."}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {onManual && <button type="button" className="btn-ghost min-h-[44px]" onClick={onManual}>Заполнить вручную</button>}
          {onRetry && <button type="button" className="btn-quiet min-h-[44px]" onClick={onRetry}>Повторить</button>}
        </div>
      </div>
    );
  }
  const stale = state === "stale";
  return (
    <div className="rounded-[10px] border border-ai/30 bg-ai-soft p-3 text-[14px]">
      {stale && (
        <p className="-mx-3 -mt-3 mb-2 flex flex-wrap items-center gap-2 rounded-t-[10px] bg-warn/15 px-3 py-2 text-ink">
          {staleText ?? "Данные изменились после черновика"}
          {onRedo && <button type="button" className="btn-quiet min-h-[36px] underline" onClick={onRedo}>Переделать</button>}
        </p>
      )}
      <p className="text-ink">
        <span aria-hidden className="text-ai">✦</span>{" "}
        {title ?? (state === "edited" ? "Черновик ИИ · изменён вами" : "Черновик ИИ — проверьте и сохраните")}
      </p>
      {children && <div className="mt-2">{children}</div>}
      {why && <details className="mt-2 text-muted"><summary className="cursor-pointer">Почему ИИ так предлагает</summary><div className="mt-1">{why}</div></details>}
      {primary && (
        <div className="mt-2">
          <button type="button" className="btn-primary min-h-[44px]" disabled={stale || primary.busy} onClick={stale ? undefined : primary.onClick}>{primary.label}</button>
        </div>
      )}
    </div>
  );
}
