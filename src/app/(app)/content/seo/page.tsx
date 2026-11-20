import Link from "next/link";
import { notFound } from "next/navigation";
import { Pill, type Tone } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { listSeoRuns, seoView } from "@/lib/seo/runs";
import { CATEGORY_LABELS, entryText, sparklinePoints, type Report } from "@/lib/content-core/seo-audit-report";
import { SeoActions, SeoStart } from "@/components/seo/controls";

export const dynamic = "force-dynamic";
const SEV: Record<string, [string, Tone]> = { critical: ["Критично", "bad"], warning: ["Важно", "warn"], info: ["Заметка", "neutral"] };
const GROUP: Record<string, string> = { now: "Сделать сначала", soon: "Скоро", later: "Потом" };
const STATUS: Record<string, string> = { queued: "в очереди", running: "идёт проверка", done: "готово", failed: "не удалось", cancelled: "остановлена" };
const BAND: Record<string, [string, Tone]> = { great: ["Отлично", "ok"], good: ["Хорошо", "ok"], fair: ["Есть что улучшить", "warn"], bad: ["Нужна работа", "bad"] };
const REASON: Record<string, string> = { "page-limit": "достигнут лимит 50 страниц", "time-limit": "вышло время обхода (45 секунд)", "robots-unavailable": "не удалось прочитать robots.txt", cancelled: "проверку остановили", "discovery-limit": "в sitemap больше адресов, чем проверено", "link-frontier-capped": "слишком много ссылок для одного обхода" };

export default async function Seo({ searchParams }: { searchParams: Promise<{ run?: string }> }) {
  const s = await getSession();
  if (!s || !can(s, "seo.run") || (await loadFeatureFlags())["content.seo"] !== true) notFound();
  const sp = await searchParams;
  const runs = await listSeoRuns(s, null, 20);
  const id = sp.run && /^[0-9a-f-]{36}$/.test(sp.run) ? sp.run : runs[0]?.id;
  const view = id ? await seoView(s, id) : null;
  const active = runs.find((r) => r.status === "queued" || r.status === "running") ?? null;
  const report = view?.report as Report | null | undefined;
  const pts = view && view.history.length > 1 ? sparklinePoints(view.history.map((h) => h.score), 160, 40) : [];
  return (
    <div>
      <SeoStart businesses={s.businesses} defaultUrl={view?.run.url ?? runs[0]?.url ?? ""} activeId={active?.id ?? null} />
      {!view ? <div className="card px-6 py-8 text-sm text-muted">Проверок пока нет. Укажите адрес сайта клиента и нажмите «Проверить сайт»: получите балл, список проблем простыми словами и «как исправить».</div> : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3"><h2 className="text-lg font-semibold">{new URL(view.run.url).host}</h2><Pill tone={view.run.status === "done" ? "ok" : view.run.status === "failed" ? "bad" : "neutral"}>{STATUS[view.run.status] ?? view.run.status}</Pill>{(view.run.status === "running" || view.run.status === "queued") && <span className="num text-sm text-muted">{view.run.progress}%</span>}</div>
          {view.run.error && <p role="alert" className="card mb-4 p-4 text-sm text-bad-text">{view.run.error}</p>}
          {report && view.result && (
            <>
              <div className="card mb-4 grid gap-4 p-4 sm:grid-cols-[auto_1fr_auto] sm:items-center">
                <div><div className="text-xs text-muted">Балл</div><div className="num text-4xl font-bold">{report.score}<span className="text-base font-normal text-muted"> / 100</span></div><Pill tone={BAND[report.band][1]}>{BAND[report.band][0]}</Pill></div>
                <div className="text-sm text-ink-2">
                  <p>Проверено страниц: {view.result.coverage.crawled} из лимита {view.result.coverage.limit}.{view.result.coverage.reason ? ` Обход неполный: ${REASON[view.result.coverage.reason] ?? view.result.coverage.reason}.` : ""}</p>
                  {report.preliminary && <p className="text-warn-text">Страниц мало, балл предварительный.</p>}
                  {report.capped && <p className="text-bad-text">Главная недоступна или закрыта от индекса: балл ограничен.</p>}
                  {view.diff && <p>С прошлой проверки: {view.diff.scoreDelta === 0 ? "без изменений" : `${view.diff.scoreDelta > 0 ? "+" : ""}${view.diff.scoreDelta}`}. Исправлено: {view.diff.fixedIssues.length}, новых: {view.diff.newIssues.length}.</p>}
                </div>
                {pts.length > 1 && <svg viewBox="0 0 160 40" className="h-10 w-40" role="img" aria-label={`Динамика балла: ${view.history.map((h) => h.score).join(", ")}`}><polyline fill="none" stroke="currentColor" strokeWidth="2" className="text-primary" points={pts.map((p) => `${p.x},${p.y}`).join(" ")} /></svg>}
              </div>
              <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5">{report.categories.map((c) => (
                <div key={c.id} className="card p-3"><div className="text-xs text-muted">{CATEGORY_LABELS[c.id].ru}</div><div className="num text-xl font-bold">{c.score ?? "—"}</div><div className="text-xs text-muted">{c.issues ? `замечаний: ${c.issues}` : "замечаний нет"}</div></div>))}</div>
              {view.run.status === "done" && <SeoActions runId={view.run.id} />}
              {report.checks.length === 0 ? <div className="card px-6 py-6 text-sm text-muted">Замечаний не найдено.</div> : (["now", "soon", "later"] as const).map((g) => { const list = report.checks.filter((c) => c.group === g); return list.length ? (
                <section key={g} className="mb-6" aria-label={GROUP[g]}><h3 className="mb-2 font-semibold">{GROUP[g]}</h3>
                  <ul className="card divide-y divide-line">{list.map((c) => { const t = entryText(c.code, "ru"); return (
                    <li key={c.code} className="p-3 text-sm"><div className="flex flex-wrap items-center gap-2"><Pill tone={SEV[c.severity][1]}>{SEV[c.severity][0]}</Pill><span className="font-medium">{t.title}</span><span className="text-xs text-muted">{CATEGORY_LABELS[c.category].ru} · страниц: {c.count}</span></div>
                      <p className="mt-1 text-ink-2">{t.why}</p><p className="mt-1"><span className="font-semibold">Как исправить: </span>{t.how}</p>
                      {c.urls.length > 0 && <details className="mt-1 text-xs text-muted"><summary className="cursor-pointer">Где ({c.urls.length})</summary><ul className="mt-1 space-y-0.5 break-all">{c.urls.slice(0, 10).map((u) => <li key={u}>{u}</li>)}</ul></details>}</li>); })}</ul></section>) : null; })}
            </>
          )}
        </>
      )}
      {runs.length > 1 && <section className="mt-8" aria-label="Прошлые проверки"><h3 className="mb-2 font-semibold">Прошлые проверки</h3>
        <ul className="card divide-y divide-line">{runs.map((r) => <li key={r.id}><Link href={`/content/seo?run=${r.id}`} className="row-link flex flex-wrap gap-3 p-3 text-sm"><span className="num text-muted">{r.createdAt.toISOString().slice(0, 16).replace("T", " ")}</span><span className="min-w-0 flex-1 truncate">{new URL(r.url).host}</span><span className="text-muted">{STATUS[r.status] ?? r.status}</span><span className="num font-semibold">{r.score ?? "—"}</span></Link></li>)}</ul></section>}
    </div>
  );
}
