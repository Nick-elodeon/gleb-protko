import clsx from "clsx";
import type { ReactNode } from "react";

/** 6 тонов статуса сущности (SPEC §8.1). Других цветов для статусов нет. */
export type StatusTone = "neutral" | "progress" | "waiting" | "done" | "problem" | "muted";
export const STATUS_TONES: StatusTone[] = ["neutral", "progress", "waiting", "done", "problem", "muted"];

/** Классы тона: фон + текст. `muted` — рамка без заливки (отменён, архив). */
export const STATUS_TONE_CLASS: Record<StatusTone, string> = {
  neutral: "bg-surface-sunken text-ink-2",
  progress: "bg-stone-2 text-ink-2",
  waiting: "bg-warn/10 text-warn-text",
  done: "bg-ok/10 text-ok-text",
  problem: "bg-bad/10 text-bad-text",
  muted: "border border-line bg-transparent text-muted",
};
export const STATUS_DOT_CLASS: Record<StatusTone, string> = {
  neutral: "bg-ink-2/60", progress: "bg-ink-2", waiting: "bg-warn", done: "bg-ok", problem: "bg-bad", muted: "bg-muted/50",
};

export type StatusOption<V extends string = string> = { value: V; label: string; tone: StatusTone };

type Common = { tone: StatusTone; className?: string; dot?: boolean };

/** Статичная плашка статуса. */
export function StatusPill({ tone, children, className, dot = true }: Common & { children: ReactNode }) {
  return (
    <span className={clsx("chip", STATUS_TONE_CLASS[tone], className)} data-tone={tone}>
      {dot && <span className={clsx("h-1.5 w-1.5 shrink-0 rounded-full", STATUS_DOT_CLASS[tone])} aria-hidden />}
      {children}
    </span>
  );
}

