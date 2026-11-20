import type { ReactNode } from "react";

export type TrendPoint = { label: string; value: number };

/**
 * Small line chart in pure SVG (no client code). `role="img"` with a text summary, and a table of the same numbers under «Показать таблицей»
 * for screen readers and for anyone who wants the digits. The previous period is a dashed line of the same length.
 */
export function TrendChart({ title, unit, points, prev, fmt = (n) => String(n), summary }: {
  title: string; unit?: string; points: TrendPoint[]; prev?: TrendPoint[] | null; fmt?: (n: number) => string; summary?: ReactNode;
}) {
  const W = 320, H = 84, PAD = 4;
  const all = [...points.map((p) => p.value), ...(prev ?? []).map((p) => p.value)];
  const max = Math.max(1, ...all);
  const xs = (i: number, n: number) => PAD + (n <= 1 ? (W - 2 * PAD) / 2 : (i / (n - 1)) * (W - 2 * PAD));
  const ys = (v: number) => H - PAD - (v / max) * (H - 2 * PAD);
  const path = (pts: TrendPoint[]) => pts.map((p, i) => `${i ? "L" : "M"}${xs(i, pts.length).toFixed(1)},${ys(p.value).toFixed(1)}`).join(" ");
  const total = points.reduce((a, p) => a + p.value, 0);
  const alt = points.length ? `${title}: ${points.length} дн., всего ${fmt(total)}${unit ? ` ${unit}` : ""}, максимум ${fmt(Math.max(...points.map((p) => p.value)))} (${points.find((p) => p.value === Math.max(...points.map((q) => q.value)))?.label}).` : `${title}: данных нет.`;
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 flex items-baseline justify-between gap-2 text-sm"><span className="font-semibold">{title}</span>{summary && <span className="text-muted">{summary}</span>}</figcaption>
      {points.length === 0 ? <p className="text-sm text-muted">Данных нет.</p> : (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-24 w-full" role="img" aria-label={alt} preserveAspectRatio="none">
          <line x1={PAD} x2={W - PAD} y1={H - PAD} y2={H - PAD} stroke="currentColor" strokeOpacity="0.15" />
          {prev && prev.length > 1 && <path d={path(prev)} fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.5" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
          <path d={path(points)} fill="none" stroke="rgb(var(--brand))" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {points.length === 1 && <circle cx={xs(0, 1)} cy={ys(points[0].value)} r="3" fill="rgb(var(--brand))" />}
        </svg>
      )}
      {points.length > 0 && (
        <details className="mt-1 text-xs text-muted">
          <summary className="cursor-pointer">Показать таблицей</summary>
          <table className="mt-1 w-full">
            <thead><tr><th className="text-left font-semibold">День</th><th className="text-right font-semibold">{title}</th>{prev && <th className="text-right font-semibold">Раньше</th>}</tr></thead>
            <tbody>{points.map((p, i) => <tr key={p.label}><td>{p.label}</td><td className="num text-right">{fmt(p.value)}</td>{prev && <td className="num text-right">{prev[i] ? fmt(prev[i].value) : "—"}</td>}</tr>)}</tbody>
          </table>
        </details>
      )}
    </figure>
  );
}
