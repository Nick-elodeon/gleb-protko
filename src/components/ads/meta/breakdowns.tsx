import Link from "next/link";
import clsx from "clsx";
import type { BreakdownRow } from "@/lib/ads/meta-view";
import { DOW, DOW_ORDER, eur, num, pct, segmentLabel } from "./fmt";
import { href, type Q } from "./parts";

export const DIMS = [["age_gender", "Возраст и пол"], ["placement", "Где показывали"], ["device", "Устройство"], ["region", "Регион"], ["dow", "День недели"]] as const;
export type Dim = (typeof DIMS)[number][0];

type DowRow = { dow: number; spendCents: number | null; impressions: number; clicks: number; leads: number | null; fewData: boolean };

function Bars({ rows, label }: { rows: { key: string; label: string; spend: number | null; impressions: number; clicks: number; leads: number | null; few: boolean }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.spend ?? r.impressions));
  return (
    <div className="card divide-y divide-line">
      {rows.map((r) => (
        <div key={r.key} className="px-3 py-2.5">
          <div className="flex items-baseline justify-between gap-2"><span className="text-sm font-semibold">{r.label}</span><span className="num text-sm">{r.spend != null ? eur(r.spend) : `${num(r.impressions)} показов`}</span></div>
          <div className="mt-1 h-1.5 rounded-full bg-stone-2" role="img" aria-label={`${label}: ${r.label}`}><div className="h-1.5 rounded-full bg-primary" style={{ width: `${Math.max(2, Math.round(((r.spend ?? r.impressions) / max) * 100))}%` }} /></div>
          <p className="mt-1 text-xs text-muted">
            Показы {num(r.impressions)} · кликабельность {pct(r.impressions > 0 ? r.clicks / r.impressions : null, 2)}{r.leads != null ? ` · заявок Meta ${num(r.leads)}` : ""}
            {r.few && <span className="ml-1 font-semibold text-warn-text">мало данных (меньше 1 000 показов)</span>}
          </p>
        </div>
      ))}
    </div>
  );
}

export function Breakdowns({ q, dim, rows, dow }: { q: Q; dim: Dim; rows: BreakdownRow[]; dow: DowRow[] }) {
  return (
    <section aria-label="Срезы">
      <div className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0" role="group" aria-label="Срез">
        {DIMS.map(([k, l]) => <Link key={k} href={href(q, { v: "breakdowns", dim: k })} aria-pressed={dim === k} className={clsx("inline-flex min-h-[44px] shrink-0 items-center rounded-xl border px-3 text-sm font-semibold", dim === k ? "border-primary bg-primary/10" : "border-line text-ink-2")}>{l}</Link>)}
      </div>
      {dim === "dow"
        ? dow.length === 0 ? <Empty /> : <Bars label="День недели" rows={DOW_ORDER.flatMap((d) => { const r = dow.find((x) => x.dow === d); return r ? [{ key: String(d), label: DOW[d], spend: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads, few: r.fewData }] : []; })} />
        : rows.length === 0 ? <Empty /> : <Bars label={DIMS.find(([k]) => k === dim)![1]} rows={rows.map((r) => ({ key: r.value, label: segmentLabel(dim, r.value), spend: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads, few: r.fewData }))} />}
      <p className="mt-2 text-xs text-muted">Срезы за выбранный период, обновляются ночью. Сегменты меньше 1 000 показов не стоит сравнивать между собой.</p>
    </section>
  );
}
const Empty = () => <div className="card px-5 py-8 text-center text-sm text-muted">Срезов пока нет: они загружаются ночью после подключения Meta.</div>;
