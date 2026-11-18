import Link from "next/link";
import clsx from "clsx";
import type { CardView } from "@/lib/marketing/cards/store";
import type { CardEvidence } from "@/lib/db/schema";
import { fmtMoney } from "@/lib/money";
import { Pill, BizChip } from "@/components/ui";
import { TrendChart } from "./trend-chart";

const CONF: Record<string, { label: string; tone: "ok" | "warn" | "neutral" }> = { high: { label: "Уверенность высокая", tone: "ok" }, medium: { label: "Уверенность средняя", tone: "neutral" }, low: { label: "Уверенность низкая", tone: "warn" } };

export function factText(f: CardEvidence["facts"][number]): string {
  if (f.unit === "cents" && typeof f.value === "number") return fmtMoney(f.value);
  if (f.unit === "pct") return `${f.value} %`;
  if (f.unit === "ratio") return `${f.value}`;
  return String(f.value);
}

/** One card: what we see, the numbers behind it, what to do and what it risks. The buttons are a client component passed in `actions`. */
export function CardBody({ c, showBiz, actions, compact = false }: { c: CardView; showBiz?: boolean; actions?: React.ReactNode; compact?: boolean }) {
  const conf = CONF[c.confidence] ?? CONF.medium;
  const series = c.evidence.series;
  return (
    <article className={clsx("card p-4", c.urgency === "urgent" && "border-bad/40")} aria-label={c.title}>
      <header className="flex flex-wrap items-center gap-2">
        {showBiz && c.business && <BizChip biz={c.business} />}
        {c.urgency === "urgent" && <Pill tone="bad">Срочно</Pill>}
        <Pill tone={conf.tone}>{conf.label}</Pill>
        {c.evidence.sufficiency === "preliminary" && <Pill tone="warn">Предварительно</Pill>}
      </header>
      <h3 className="mt-2 text-base font-semibold">{c.title}</h3>
      <p className="mt-1 text-sm text-ink-2">{c.observation}</p>
      {!compact && c.evidence.facts.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
          {c.evidence.facts.map((f) => <div key={f.key}><dt className="text-xs text-muted">{f.label}</dt><dd className="num font-semibold">{factText(f)}</dd></div>)}
        </dl>
      )}
      {!compact && series && series.length > 1 && <div className="mt-3"><TrendChart title="Расход за 14 дней" points={series.map((p) => ({ label: p.day.slice(5).split("-").reverse().join("."), value: p.spendCents }))} fmt={(n) => fmtMoney(n)} /></div>}
      <div className="mt-3 rounded-lg bg-stone-2/60 p-3 text-sm">
        <p><span className="font-semibold">Что сделать:</span> {c.proposal.action}</p>
        {c.proposal.risk && <p className="mt-1 text-muted">Риск: {c.proposal.risk}</p>}
        {c.effect && <p className="mt-1 text-muted">Оценка эффекта: {fmtMoney(c.effect.lowCents)}–{fmtMoney(c.effect.highCents)} в месяц</p>}
        {(c.proposal.assumptions?.length ?? 0) > 0 && <p className="mt-1 text-xs text-muted">Допущения: {c.proposal.assumptions!.join("; ")}</p>}
      </div>
      <footer className="mt-3 flex flex-wrap items-center gap-2">
        {actions}
        <Link href="/ads" className="btn-ghost" prefetch={false}>Открыть в кабинете</Link>
      </footer>
    </article>
  );
}
