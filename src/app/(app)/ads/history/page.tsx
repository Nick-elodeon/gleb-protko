import { notFound } from "next/navigation";
import { PageHeader, Pill, type Tone } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { ACTIVITY_CATEGORIES, listActivity, listAdLessons } from "@/lib/ads/history";
import { BACKTEST_RU, type BacktestVerdict } from "@/lib/ads/core";
import { ActivityForm, BacktestButton, LessonButton } from "@/components/ads/activity-form";

export const dynamic = "force-dynamic";
const TONE: Record<string, Tone> = { better: "ok", worse: "warn", unclear: "neutral", too_little_data: "neutral" };
const LESSON: Record<string, string> = { candidate: "ждёт решения", active: "действует", archived: "в архиве" };

export default async function History() {
  const s = await getSession();
  if (!s || !can(s, "ads.read") || (await loadFeatureFlags())["ads.analysis"] !== true) notFound();
  const [items, lessons] = await Promise.all([listActivity(s, 100), listAdLessons(s)]);
  const write = can(s, "ads.analyze");
  return (
    <div className="page-wide">
      <PageHeader title="История действий" sub="Что вы меняли в рекламном кабинете и что было потом. Мы ничего не меняем в Meta: записываем и сравниваем 7 дней до и после." />
      {write && <ActivityForm businesses={s.businesses} />}
      {items.length === 0 ? <div className="card mb-8 px-6 py-8 text-sm text-muted">Записей пока нет. Записывайте изменения бюджета, креатива и аудитории: через неделю можно сравнить результат.</div> : (
        <ul className="card mb-8 divide-y divide-line">{items.map((a) => {
          const v = a.backtest?.verdict as BacktestVerdict | undefined; const m = a.backtest?.metrics as { before?: { cpa: number | null; days: number }; after?: { cpa: number | null; days: number }; changePct?: number | null } | undefined;
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
              <span className="num w-24 shrink-0 text-muted">{a.occurredAt.toISOString().slice(0, 10)}</span>
              <span className="min-w-0 flex-1"><span className="font-medium">{String((a.data as { what?: string }).what ?? a.eventType)}</span><span className="ml-2 text-muted">{(ACTIVITY_CATEGORIES as Record<string, string>)[a.category] ?? a.category}{a.objectName ? ` · ${a.objectName}` : ""}</span></span>
              {v && <span className="flex items-center gap-2"><Pill tone={TONE[v] ?? "neutral"}>{BACKTEST_RU[v]}</Pill>{m?.before && m.after && <span className="num text-xs text-muted">цена {m.before.cpa ?? "—"} → {m.after.cpa ?? "—"}{m.changePct != null ? ` (${m.changePct > 0 ? "+" : ""}${m.changePct}%)` : ""}</span>}</span>}
              {write && <BacktestButton id={a.id} />}
              {write && a.backtest && (v === "better" || v === "worse") && <LessonButton backtestId={a.backtest.id} />}
            </li>);
        })}</ul>)}
      <h2 className="mb-2 text-lg font-semibold">Чему научились</h2>
      {lessons.length === 0 ? <div className="card px-6 py-6 text-sm text-muted">Уроков пока нет. Они появляются из сравнений «до и после» и проверенных гипотез, после вашего согласования.</div> : (
        <ul className="card divide-y divide-line">{lessons.map((l) => <li key={l.id} className="flex flex-wrap gap-3 p-3 text-sm"><span className="min-w-0 flex-1">{l.rule}</span><Pill tone={l.status === "active" ? "ok" : "neutral"}>{LESSON[l.status] ?? l.status}</Pill></li>)}</ul>)}
    </div>
  );
}
