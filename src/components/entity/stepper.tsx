"use client";
import type { ReactNode } from "react";
import clsx from "clsx";

export type StepperProps = { steps: { key: string; label: string }[]; current: string; compact?: boolean };

/** Индекс текущего шага и подпись «Этап 3 из 8: КП → Предоплата». Вынесено для тестов. */
export function stepperText(steps: StepperProps["steps"], current: string): { index: number; text: string } {
  const i = steps.findIndex((s) => s.key === current);
  if (i < 0) return { index: -1, text: steps.length ? `Вне этапов (${steps.length})` : "" };
  const next = steps[i + 1];
  return { index: i, text: `Этап ${i + 1} из ${steps.length}: ${steps[i].label}${next ? ` → ${next.label}` : ""}` };
}

/**
 * Этапы только для чтения. Обычный вид — сегменты с подписями; `compact` (и всегда на телефоне) —
 * строка «Этап 3 из 8: КП → Предоплата» и тонкая полоса прогресса. Смена этапа — через меню статуса в шапке.
 */
export function Stepper({ steps, current, compact }: StepperProps): ReactNode {
  const { index, text } = stepperText(steps, current);
  const pct = index < 0 || steps.length === 0 ? 0 : Math.round(((index + 1) / steps.length) * 100);
  const line = (
    <div className={clsx(!compact && "sm:hidden")}>
      <p className="text-sm font-semibold text-ink">{text}</p>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={index + 1} aria-label="Этапы">
        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
  if (compact) return line;
  return (
    <div data-stepper>
      {line}
      <ol className="hidden overflow-hidden rounded-xl border border-line bg-white sm:flex" aria-label="Этапы">
        {steps.map((s, i) => (
          <li key={s.key} aria-current={i === index ? "step" : undefined}
            className={clsx("min-w-0 flex-1 truncate border-r border-line px-3 py-2 text-[13px] font-semibold last:border-r-0",
              i < index && "bg-primary/[0.07] text-ink", i === index && "bg-primary text-white", i > index && "text-muted")}>
            <span className="num mr-1.5 opacity-60">{i + 1}</span>{s.label}
          </li>
        ))}
      </ol>
    </div>
  );
}
