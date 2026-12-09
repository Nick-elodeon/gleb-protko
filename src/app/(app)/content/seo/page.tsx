import Link from "next/link";
import { notFound } from "next/navigation";
import { Pill, type Tone } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { listSeoRuns, seoView } from "@/lib/seo/runs";
import { CATEGORY_LABELS, entryText, sparklinePoints, type Report } from "@/lib/content-core/seo-audit-report";
import { SeoActions, SeoStart } from "@/components/seo/controls";
import { t as tl } from "@/i18n";
import { formatInTimeZone } from "date-fns-tz";
import { TZ } from "@/lib/time";
import { getScope } from "@/lib/scope";
import { getBrand } from "@/lib/posts";

export const dynamic = "force-dynamic";
const SEV: Record<string, [string, Tone]> = { critical: ["Критично", "bad"], warning: ["Важно", "warn"], info: ["Заметка", "neutral"] };
const GROUP: Record<string, string> = { get now() { return tl("content.seo.sdelatSnachala"); }, get soon() { return tl("content.seo.skoro"); }, get later() { return tl("content.seo.potom"); } };
const STATUS: Record<string, string> = { get queued() { return tl("content.seo.vOcheredi"); }, get running() { return tl("content.seo.idetProverka"); }, get done() { return tl("content.seo.gotovo"); }, get failed() { return tl("content.seo.neUdalos"); }, get cancelled() { return tl("content.seo.ostanovlena"); } };
const BAND: Record<string, [string, Tone]> = { great: ["Отлично", "ok"], good: ["Хорошо", "ok"], fair: ["Есть что улучшить", "warn"], bad: ["Нужна работа", "bad"] };
const REASON: Record<string, string> = { get "page-limit"() { return tl("content.seo.dostignutLimitStranic"); }, get "time-limit"() { return tl("content.seo.vyshloVremyaObhodaSekund"); }, get "robots-unavailable"() { return tl("content.seo.neUdalosProchitatRobots"); }, get cancelled() { return tl("content.seo.proverkuOstanovili"); }, get "discovery-limit"() { return tl("content.seo.vSitemapBolsheAdresov"); }, get "link-frontier-capped"() { return tl("content.seo.slishkomMnogoSsylokDlya"); } };

export default async function Seo({ searchParams }: { searchParams: Promise<{ run?: string }> }) {
  const s = await getSession();
  if (!s || !can(s, "seo.run") || (await loadFeatureFlags())["content.seo"] !== true) notFound();
  const sp = await searchParams;
  const runs = await listSeoRuns(s, null, 20);
  const id = sp.run && /^[0-9a-f-]{36}$/.test(sp.run) ? sp.run : runs[0]?.id;
  const view = id ? await seoView(s, id) : null;
  const active = runs.find((r) => r.status === "queued" || r.status === "running") ?? null;
  const report = view?.report as Report | null | undefined;
  // lead 09.12: the field starts with the brand's site from «Знания» (brand kit), never an empty «https://example.lv»; the brand is the
  // one of the viewed check, else the header's, else the first
  const scope = await getScope();
  const runBiz = view?.run.business ?? null;
  const startBiz = runBiz && s.businesses.includes(runBiz) ? runBiz : scope !== "all" && s.businesses.includes(scope) ? scope : s.businesses[0];
  const sites = Object.fromEntries(await Promise.all(s.businesses.map(async (b) => [b, (await getBrand(b)).websiteUrl ?? ""] as const)));
  const pts = view && view.history.length > 1 ? sparklinePoints(view.history.map((h) => h.score), 160, 40) : [];
  return (
    <div>
      <SeoStart businesses={s.businesses} defaultBiz={startBiz} sites={sites} defaultUrl={view?.run.business === startBiz ? view.run.url : runs.find((r) => r.business === startBiz)?.url ?? ""} activeId={active?.id ?? null} />
      {!view ? <div className="card px-6 py-8 text-sm text-muted">{tl("content.seo.proverokPokaNetUkazhite")}</div> : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3"><h2 className="text-lg font-semibold">{new URL(view.run.url).host}</h2><Pill tone={view.run.status === "done" ? "ok" : view.run.status === "failed" ? "bad" : "neutral"}>{STATUS[view.run.status] ?? view.run.status}</Pill>{(view.run.status === "running" || view.run.status === "queued") && <span className="num text-sm text-muted">{view.run.progress}%</span>}</div>
          {view.run.error && <p role="alert" className="card mb-4 p-4 text-sm text-bad-text">{view.run.error}</p>}
          {report && view.result && (
            <>
              <div className="card mb-4 grid gap-4 p-4 sm:grid-cols-[auto_1fr_auto] sm:items-center">
                <div><div className="text-xs text-muted">{tl("content.seo.ball")}</div><div className="num text-4xl font-bold">{report.score}<span className="text-base font-normal text-muted"> / 100</span></div><Pill tone={BAND[report.band][1]}>{BAND[report.band][0]}</Pill></div>
                <div className="text-sm text-ink-2">
                  <p>{tl("content.seo.proverenoStranicIzLimita", { crawled: view.result.coverage.crawled, limit: view.result.coverage.limit })}{view.result.coverage.reason ? tl("content.seo.obhodNepolnyy", { reason: REASON[view.result.coverage.reason] ?? view.result.coverage.reason }) : ""}</p>
                  {report.preliminary && <p className="text-warn-text">{tl("content.seo.stranicMaloBallPredvaritelnyy")}</p>}
                  {report.capped && <p className="text-bad-text">{tl("content.seo.glavnayaNedostupnaIliZakryta")}</p>}
                  {view.diff && <p>{tl("content.seo.sProshloyProverki")}{view.diff.scoreDelta === 0 ? tl("content.seo.bezIzmeneniy") : `${view.diff.scoreDelta > 0 ? "+" : ""}${view.diff.scoreDelta}`}{tl("content.seo.ispravlenoNovyh", { length: view.diff.fixedIssues.length, length2: view.diff.newIssues.length })}</p>}
                </div>
                {pts.length > 1 && <svg viewBox="0 0 160 40" className="h-10 w-40" role="img" aria-label={tl("content.seo.dinamikaBalla", { h: view.history.map((h) => h.score).join(", ") })}><polyline fill="none" stroke="currentColor" strokeWidth="2" className="text-primary" points={pts.map((p) => `${p.x},${p.y}`).join(" ")} /></svg>}
              </div>
              <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5">{report.categories.map((c) => (
                <div key={c.id} className="card p-3"><div className="text-xs text-muted">{CATEGORY_LABELS[c.id].ru}</div><div className="num text-xl font-bold">{c.score ?? "—"}</div><div className="text-xs text-muted">{c.issues ? tl("content.seo.zamechaniy", { issues: c.issues }) : tl("content.seo.zamechaniyNet")}</div></div>))}</div>
              {view.run.status === "done" && <><p className="mb-2 text-sm text-ink-2">{tl("content.seo.bolshuyuChastIspravlyaetTot")}</p>
              <p className="mb-2 text-sm text-ink-2">{tl("content.seo.knopkaSozdatZadachiNa")}</p></>}
              {view.run.status === "done" && <SeoActions runId={view.run.id} />}
              {report.checks.length === 0 ? <div className="card px-6 py-6 text-sm text-muted">{tl("content.seo.zamechaniyNeNaydeno")}</div> : (["now", "soon", "later"] as const).map((g) => { const list = report.checks.filter((c) => c.group === g); return list.length ? (
                <section key={g} className="mb-6" aria-label={GROUP[g]}><h3 className="mb-2 font-semibold">{GROUP[g]}</h3>
                  <ul className="card divide-y divide-line">{list.map((c) => { const t = entryText(c.code, "ru"); return (
                    <li key={c.code} className="p-3 text-sm"><div className="flex flex-wrap items-center gap-2"><Pill tone={SEV[c.severity][1]}>{SEV[c.severity][0]}</Pill><span className="font-medium">{t.title}</span><span className="text-xs text-muted">{tl("content.seo.stranic", { ru: CATEGORY_LABELS[c.category].ru, count: c.count })}</span></div>
                      <p className="mt-1 text-ink-2">{t.why}</p><details className="mt-1"><summary className="cursor-pointer font-semibold">{tl("content.seo.dlyaRazrabotchikaKakIspravit")}</summary><p className="mt-1">{t.how}</p></details>
                      {c.urls.length > 0 && <details className="mt-1 text-xs text-muted"><summary className="cursor-pointer">{tl("content.seo.gde", { length: c.urls.length })}</summary><ul className="mt-1 space-y-0.5 break-all">{c.urls.slice(0, 10).map((u) => <li key={u}>{u}</li>)}</ul></details>}</li>); })}</ul></section>) : null; })}
            </>
          )}
        </>
      )}
      {runs.length > 1 && <section className="mt-8" aria-label={tl("content.seo.proshlyeProverki")}><h3 className="mb-2 font-semibold">{tl("content.seo.proshlyeProverki")}</h3>
        <ul className="card divide-y divide-line">{runs.map((r) => <li key={r.id}><Link href={`/content/seo?run=${r.id}`} className="row-link flex flex-wrap gap-3 p-3 text-sm"><span className="num text-muted">{formatInTimeZone(r.createdAt, TZ, "yyyy-MM-dd HH:mm")}</span><span className="min-w-0 flex-1 truncate">{new URL(r.url).host}</span><span className="text-muted">{STATUS[r.status] ?? r.status}</span><span className="num font-semibold">{r.score ?? "—"}</span></Link></li>)}</ul></section>}
    </div>
  );
}
