import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader, Pill, type Tone } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { listRuns, type AnalysisResult } from "@/lib/ads/analysis";
import { AnalysisControls } from "@/components/ads/analysis-controls";

export const dynamic = "force-dynamic";
const STATUS: Record<string, [string, Tone]> = { queued: ["В очереди", "neutral"], running: ["Считается", "neutral"], done: ["Готово", "ok"], failed: ["Ошибка", "bad"], cancelled: ["Отменён", "neutral"], manual: ["Нужен ваш шаг", "warn"] };
const MODE: Record<string, string> = { ai: "ИИ + правила кода", rules: "правила кода", manual: "правила кода, шаг ИИ — вручную" };

export default async function Analysis() {
  const s = await getSession();
  if (!s || !can(s, "ads.read") || (await loadFeatureFlags())["ads.analysis"] !== true) notFound();
  const runs = await listRuns(s, 10);
  const active = runs.find((r) => r.status === "queued" || r.status === "running") ?? null;
  return (
    <div className="page-wide">
      <PageHeader title="Анализ рекламы" sub="Числа считает код. Модель только объясняет и предлагает гипотезы: это предположения, а не доказанные причины." />
      {can(s, "ads.analyze") && <AnalysisControls days={30} business="all" activeId={active?.id ?? null} businesses={s.businesses} />}
      {runs.length === 0 ? <div className="card px-6 py-8 text-sm text-muted">Анализов пока нет. Нажмите «Проанализировать»: понадобятся данные объявлений (загрузка CSV на вкладке «Обзор»).</div> : (
        <ul className="space-y-4">{runs.map((r) => {
          const res = (r.result ?? null) as AnalysisResult | null; const [label, tone] = STATUS[r.status] ?? [r.status, "neutral" as Tone];
          return (
            <li key={r.id} className="card p-4">
              <div className="flex flex-wrap items-center gap-2"><Pill tone={tone}>{label}</Pill><span className="text-sm font-semibold">{r.periodFrom} — {r.periodTo}</span>{res && <span className="text-xs text-muted">{MODE[res.mode] ?? res.mode}</span>}{(r.status === "running" || r.status === "queued") && <span className="num text-xs text-muted">{r.progress}%</span>}</div>
              {r.error && <p role="alert" className="mt-2 text-sm text-bad-text">{r.error}</p>}
              {res && !res.enoughData && <p className="mt-2 text-sm text-muted">Мало данных для выводов: гипотез нет, чтобы не гадать. Подождите, пока наберётся расход и результаты.</p>}
              {res?.summary?.length ? <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">{res.summary.map((x) => <li key={x}>{x}</li>)}</ul> : null}
              {res?.hypotheses?.length ? (
                <div className="mt-3"><h3 className="text-sm font-semibold">Гипотезы</h3>
                  <ul className="mt-1 space-y-2">{res.hypotheses.map((h) => (
                    <li key={h.title} className="rounded-lg border border-line p-3 text-sm"><div className="font-medium">{h.title}</div><div className="text-muted">Видно: {h.observation}</div><div>Гипотеза: {h.hypothesis}</div><div className="text-xs text-muted">Сравним {h.windows.before.from} — {h.windows.before.to} и {h.windows.after.from} — {h.windows.after.to}. Уверенность: {h.confidence === "medium" ? "средняя" : "низкая"}.</div></li>))}</ul>
                  <p className="mt-2 text-xs text-muted">Гипотезы попадают в Лабораторию только после вашего согласования. <Link className="font-semibold text-primary" href="/decisions">Открыть «Решения»</Link></p></div>) : null}
              {r.status === "manual" && <p className="mt-3 text-sm">Ключ ИИ не подключён или исчерпан: правила уже посчитали, а шаг ИИ ждёт вас в задачах. <Link className="font-semibold text-primary" href="/tasks">Открыть задачи</Link></p>}
            </li>);
        })}</ul>)}
    </div>
  );
}
