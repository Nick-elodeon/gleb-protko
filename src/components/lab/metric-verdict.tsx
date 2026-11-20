import clsx from "clsx";
import type { VerdictResult } from "@/lib/lab/verdict";

type Tone = "ok" | "bad" | "wait" | "none";
const TONE: Record<string, Tone> = { works: "ok", doesnt: "bad", unclear: "wait", no_data: "none" };
const CLS: Record<Tone, string> = { ok: "bg-ok/10 text-ok-text", bad: "bg-bad/10 text-bad-text", wait: "bg-warn/10 text-warn-text", none: "border border-line bg-transparent text-muted" };
const DOT: Record<Tone, string> = { ok: "bg-ok", bad: "bg-bad", wait: "bg-warn", none: "bg-muted/50" };

/** The word of the verdict as a chip: «Работает», «Не работает», «Пока неясно», «Данные не пришли». The word is the code's. */
export function VerdictChip({ verdict, word, className }: { verdict: string; word: string; className?: string }) {
  const t = TONE[verdict] ?? "none";
  return <span className={clsx("chip", CLS[t], className)} data-verdict={verdict}><span aria-hidden className={clsx("h-1.5 w-1.5 rounded-full", DOT[t])} />{word}</span>;
}

/**
 * `MetricVerdict` (SPEC §2.4, §3.15): the verdict in words. «Пока неясно — нужно ещё 5 дней», «было 4 → сейчас 4,5 визита/нед»,
 * how far to trust it. No p-value, no intervals, no «значимость»: what is missing and what the rule says.
 * `compact` — one line for cards of the board; the full form shows the rule written before the start.
 */
export function MetricVerdict({ v, compact, className }: { v: Pick<VerdictResult, "verdict" | "word" | "reason" | "wasText" | "nowText" | "trustWord" | "ruleText" | "gates">; compact?: boolean; className?: string }) {
  if (compact) {
    return (
      <div className={clsx("text-[12px] leading-snug", className)} data-metric-verdict>
        <VerdictChip verdict={v.verdict} word={v.word} />
        {v.reason && <span className="ml-1.5 text-muted">{v.reason}</span>}
      </div>
    );
  }
  const g = v.gates;
  return (
    <section className={clsx("rounded-xl border border-line bg-white p-3 sm:p-4", className)} aria-label="Вердикт" data-metric-verdict>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <VerdictChip verdict={v.verdict} word={v.word} className="text-[14px]" />
        <p className="min-w-0 text-[15px] font-semibold text-ink">{v.reason}</p>
      </div>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div><dt className="text-[12px] text-muted">Было → сейчас</dt><dd className="num font-semibold">{v.wasText} → {v.nowText}</dd></div>
        <div><dt className="text-[12px] text-muted">Решение заранее</dt><dd>{v.ruleText}</dd></div>
        <div><dt className="text-[12px] text-muted">Дней в зачёте</dt><dd className="num">{g.daysHave} из нужных {g.daysNeed}</dd></div>
        <div><dt className="text-[12px] text-muted">Насколько можно верить</dt><dd>{v.trustWord}</dd></div>
      </dl>
    </section>
  );
}
