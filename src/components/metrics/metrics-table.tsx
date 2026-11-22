// lint-copy-disable-file: технические подсказки подключения (внутри «Для исполнителя»/«?»), длинные строки старые
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { METRICS, formatMetric, metricPeriod, labBaseline, addDays, todayOf, listGoals } from "@/lib/metrics/index";
import { t } from "@/i18n";
import type { DayRow } from "@/lib/metrics/index";

/** Расчёт тяжёлый (около тридцати метрик по 28 дней): на минуту запоминаем результат для одного набора прав. */
const TTL_MS = 60_000;
const cache = new Map<string, { at: number; v: Promise<unknown> }>();
const cached = <T,>(key: string, f: () => Promise<T>): Promise<T> => {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v as Promise<T>;
  const v = f();
  cache.set(key, { at: Date.now(), v });
  v.catch(() => cache.delete(key));
  if (cache.size > 50) for (const k of cache.keys()) { cache.delete(k); break; }
  return v;
};

function Spark({ rows }: { rows: DayRow[] }) {
  if (rows.length < 2) return <span className="text-xs text-muted">—</span>;
  const max = Math.max(...rows.map((r) => r.value)), min = Math.min(...rows.map((r) => r.value));
  const span = max - min || 1;
  const pts = rows.map((r, i) => `${(i / (rows.length - 1)) * 96},${22 - ((r.value - min) / span) * 20}`).join(" ");
  return <svg viewBox="0 0 96 24" className="h-6 w-24" role="img" aria-label={t("shell.metricsTable.dynamics")}><polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-primary" /></svg>;
}

/** «Метрики и цели» в Аналитике: 28 дней по каталогу, baseline лаборатории и цели. Числа — из `metricPeriod`, как на «Сегодня». */
export async function MetricsTable() {
  const s = await getSession();
  if (!s) return null;
  const money = can(s, "finance.read");
  const now = new Date();
  const to = todayOf(now), from = addDays(to, -27);
  const defs = METRICS.filter((m) => (money || m.unit !== "eur") && (m.business === "all" || s.businesses.includes(m.business)));
  // Одна общая память на все метрики: «28 дней» и «обычно» перекрываются, каждый день каждой метрики считается один раз.
  const rowsKey = `${[...defs.map((d) => d.key)].join(",")}|${todayOf(now)}`;
  const [rows, goals] = await Promise.all([
    cached(rowsKey, async () => {
      const memo = new Map<string, Promise<unknown>>();
      const out: { d: (typeof defs)[number]; p: Awaited<ReturnType<typeof metricPeriod>>; b: Awaited<ReturnType<typeof labBaseline>> }[] = [];
      // по несколько метрик за раз: сотни запросов разом только ставят друг друга в очередь к базе
      for (let i = 0; i < defs.length; i += 6) {
        out.push(...await Promise.all(defs.slice(i, i + 6).map(async (d) => ({ d, p: await metricPeriod(d.key, { from, to }, { now, memo }), b: await labBaseline(d.key, { now, memo }) }))));
      }
      return out;
    }),
    listGoals(),
  ]);
  const goalOf = (key: string) => goals.find((g) => g.metricKey === key);
  return (
    <section id="goals" aria-label={t("shell.metricsTable.title")} className="space-y-2">
      <h2 className="text-lg font-semibold">{t("shell.metricsTable.title")}</h2>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted"><th className="px-3 py-2">Метрика</th><th className="px-3 py-2 text-right">28 дней</th><th className="px-3 py-2">{t("shell.metricsTable.trend")}</th><th className="px-3 py-2 text-right">{t("shell.metricsTable.usual")}</th><th className="px-3 py-2 text-right">Цель</th></tr></thead>
          <tbody className="divide-y divide-line">{rows.map(({ d, p, b }) => {
            const g = goalOf(d.key);
            return (
              <tr key={d.key}>
                <td className="px-3 py-2"><div className="font-semibold">{d.label}</div><div className="text-xs text-muted">{d.how}</div></td>
                <td className="num px-3 py-2 text-right font-semibold">{formatMetric(d, p.value)}</td>
                <td className="px-3 py-2"><Spark rows={p.series} /></td>
                <td className="px-3 py-2 text-right text-xs text-muted">{b.enough ? b.text : "мало данных"}</td>
                <td className="num px-3 py-2 text-right">{g ? formatMetric(d, Number(g.target)) : <span className="text-muted">—</span>}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <p className="text-xs text-muted">Цели задаются кликом по светофору на «Сегодня». «Обычно» — среднее за 4 недели до сегодня; с ним же сравнивается «Что попробовать».</p>
    </section>
  );
}
