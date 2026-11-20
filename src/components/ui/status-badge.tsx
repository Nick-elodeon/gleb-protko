import clsx from "clsx";
import type { ReactNode } from "react";

/** StatusBadge (SPEC §6.3): иконка + слово, 24 px, 13 px, переносится без обрезки. Цвет не единственный носитель. */
export type BadgeTone = "good" | "warn" | "bad" | "progress" | "muted";
export const BADGE_TONES: BadgeTone[] = ["good", "warn", "bad", "progress", "muted"];

export const BADGE_GLYPH: Record<BadgeTone, string> = { good: "✓", warn: "!", bad: "✕", progress: "●", muted: "○" };
/** Фон — заливка статуса 10 %, текст — только *-text токены (AA). */
export const BADGE_CLASS: Record<BadgeTone, string> = {
  good: "bg-ok/10 text-ok-text",
  warn: "bg-warn/10 text-warn-text",
  bad: "bg-bad/10 text-bad-text",
  progress: "bg-stone-2 text-ink-2",
  muted: "border border-line bg-transparent text-muted",
};

export function StatusBadge({ tone, label, className }: { tone: BadgeTone; label: ReactNode; className?: string }) {
  return (
    <span data-tone={tone} className={clsx("inline-flex min-h-6 max-w-full items-start gap-1.5 rounded-full px-2.5 py-0.5 text-small font-medium", BADGE_CLASS[tone], className)}>
      <span aria-hidden className="shrink-0 font-bold">{BADGE_GLYPH[tone]}</span>
      <span className="min-w-0 break-words">{label}</span>
    </span>
  );
}
