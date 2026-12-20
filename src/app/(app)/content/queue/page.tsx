import Link from "next/link";
import { redirect } from "next/navigation";
import clsx from "clsx";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { env } from "@/lib/env";
import { EmptyState } from "@/components/ui/empty-state";
import { DeliveryChip, PackageButton } from "@/components/content/delivery-actions";
import { GROUP_LABEL, GROUP_ORDER, groupByDay, loadJournal, loadQueue, loadResults, type QueueGroup, type ResultsPeriod } from "@/lib/content/publish/queue-view";
import { t } from "@/i18n";
import { contentCounts } from "@/lib/content/counts";
import { countsHeadline } from "@/lib/content/counts-text";
import { withReturnTo } from "@/lib/ui/return-to";
import { NETWORK_LABEL, type Network } from "@/lib/content/publish/types";

export const dynamic = "force-dynamic";
type SP = { g?: string; view?: string; days?: string };
const fmtDay = (key: string, tz: string) => key === "none" ? t("content.queue.bezDaty") : new Intl.DateTimeFormat("ru-RU", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(new Date(`${key}T12:00:00Z`));
const fmtAt = (iso: string, tz: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

export default async function QueuePage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const s = await getSession();
  if (!s) redirect("/login");
  if (!(await loadFeatureFlags())["content.queue"]) {
    return <EmptyState type="first" title={t("content.queue.ocheredPublikaciyEscheNe")} text={t("content.queue.vladelecVklyuchaetEeV")} />;
  }
  const scope = await getScope();
  const biz = scopeBiz(scope).filter((b) => s.businesses.includes(b));
  const tz = env().TZ_BUSINESS;
  const view = sp.view === "results" ? "results" : sp.view === "journal" ? "journal" : "queue";
  // the post page's «Назад» comes back here, to the same tab and group (not to the calendar)
  const back = (() => { const q = new URLSearchParams(); if (view !== "queue") q.set("view", view); if (view === "queue" && sp.g && GROUP_ORDER.includes(sp.g as QueueGroup)) q.set("g", sp.g); const x = q.toString(); return `/content/queue${x ? `?${x}` : ""}`; })();
  const postHref = (id: string) => withReturnTo(`/content/posts/${id}`, back);
  const tabs = [["queue", t("content.queue.ochered")], ["results", t("content.queue.rezultaty")], ["journal", t("content.queue.zhurnal")]] as const;
  const head = (
    <nav aria-label={t("content.queue.razdelOcheredi")} className="mb-4 flex gap-1">
      {tabs.map(([k, l]) => <Link key={k} href={k === "queue" ? "/content/queue" : `/content/queue?view=${k}`} className={clsx("min-h-[44px] rounded-lg px-3 py-2.5 text-sm font-semibold", view === k ? "bg-surface-sunken text-ink" : "text-muted hover:text-ink")}>{l}</Link>)}
    </nav>
  );

  if (view === "results") {
    const days = ([7, 30, 90] as const).includes(Number(sp.days) as 7) ? (Number(sp.days) as ResultsPeriod) : 30;
    const r = await loadResults(biz, days);
    const kpi = [[t("content.queue.sozdano"), r.deltas.created], [t("content.queue.soglasovano"), r.deltas.approved], [t("content.queue.opublikovano"), r.deltas.published]] as const;
    return (
      <div>{head}
        <div className="mb-3 flex gap-2">{[7, 30, 90].map((d) => <Link key={d} href={`/content/queue?view=results&days=${d}`} className={clsx("chip min-h-[44px]", d === days ? "bg-primary text-white" : "bg-surface-sunken text-ink-2")}>{t("content.queue.dney", { d })}</Link>)}</div>
        <div className="grid gap-3 sm:grid-cols-3">
          {kpi.map(([l, d]) => (
            <div key={l} className="card p-4"><div className="text-sm text-muted">{l}</div><div className="text-title font-bold tabular-nums text-ink">{d.current}</div>
              <div className="text-small text-muted">{d.direction === "same" ? t("content.queue.kakVProshlomPeriode") : t("content.queue.kProshlomuPeriodu", { direction: d.direction === "up" ? "+" : "", change: d.change, percent: d.percent !== null ? ` (${d.percent}%)` : "" })}</div></div>
          ))}
        </div>
        <p className="mt-3 text-sm text-muted">{r.approvalRate !== null ? t("content.queue.dolyaSoglasovannyh", { approvalRate: r.approvalRate }) : ""}{Object.entries(r.byNetwork).map(([n, c]) => `${NETWORK_LABEL[n as Network] ?? n}: ${c}`).join(" · ")}</p>
      </div>
    );
  }
  if (view === "journal") {
    const rows = await loadJournal(biz, 7);
    return (
      <div>{head}
        {rows.length === 0 ? <EmptyState type="first" title={t("content.queue.zaDneyZapiseyNet")} text={t("content.queue.zdesVidnoChtoI")} /> : (
          <ul className="card divide-y divide-line">{rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5 text-body">
              <span className="w-[96px] shrink-0 text-muted tabular-nums">{fmtAt(r.at, tz)}</span>
              <Link href={postHref(r.postId)} className="font-semibold text-ink hover:underline">{r.title}</Link>
              <span className={clsx("min-w-0 flex-1", r.tone === "bad" ? "text-bad-text" : r.tone === "warn" ? "text-warn-text" : "text-ink-2")}>{r.message}</span>
              <span className="text-muted">{r.actor}</span>
            </li>))}</ul>
        )}
      </div>
    );
  }

  const [q, cc] = await Promise.all([loadQueue(biz), contentCounts(biz)]);
  const only = GROUP_ORDER.includes(sp.g as QueueGroup) ? (sp.g as QueueGroup) : null;
  const canWrite = can(s, "content.write", {}), canResolve = can(s, "content.publish", {});
  const items = q.items.filter((i) => !only || i.group === only);
  return (
    <div>{head}
      <p className="mb-3 text-sm text-muted" data-testid="content-counts">{countsHeadline(cc)}</p>
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t("content.queue.filtr")}>
        <Link href="/content/queue" className={clsx("chip min-h-[44px]", !only ? "bg-primary text-white" : "bg-surface-sunken text-ink-2")}>{t("content.queue.vse", { total: q.total })}</Link>
        {GROUP_ORDER.map((g) => <Link key={g} href={`/content/queue?g=${g}`} className={clsx("chip min-h-[44px]", only === g ? "bg-primary text-white" : "bg-surface-sunken text-ink-2")}>{GROUP_LABEL[g]} · {g === "review" ? cc.byStatus.waitingApproval : q.counts[g]}</Link>)}
      </div>
      {items.length === 0 ? <EmptyState type={only ? "filtered" : "first"} title={only ? t("content.queue.vEtoyGruppePusto") : t("content.queue.ocheredPusta")} text={t("content.queue.odobrennyePostyPoyavyatsyaZdes")} /> : (
        <div className="space-y-6">
          {GROUP_ORDER.filter((g) => items.some((i) => i.group === g)).map((g) => (
            <section key={g} aria-label={GROUP_LABEL[g]} className="space-y-3">
              <h2 className="h2">{GROUP_LABEL[g]}</h2>
              {groupByDay(items.filter((i) => i.group === g), tz).map((day) => (
                <div key={day.key} className="space-y-2">
                  <h3 className="text-small font-semibold text-muted">{fmtDay(day.key, tz)}</h3>
                  {day.rows.map((i) => (
                    <article key={i.id} className="card space-y-2 p-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={clsx("h-2 w-2 rounded-full", BIZ[i.business].dot)} aria-hidden />
                        <Link href={postHref(i.id)} className="min-w-0 flex-1 truncate font-semibold text-ink hover:underline">{i.title}</Link>
                        {i.scheduledAt && <span className="text-small text-muted tabular-nums">{fmtAt(i.scheduledAt, tz)}</span>}
                        {i.late && <span className="chip bg-warn/10 text-warn-text">{t("content.queue.zaderzhivaetsya")}</span>}
                      </div>
                      <p className="text-body text-muted">{i.recoveryText}{i.status === "failed" && <> <Link href={postHref(i.id)} className="font-semibold text-primary hover:underline">{t("content.queue.prichinaIKnopkaPovtorit")}</Link></>}</p>
                      {i.chips.length > 0 && <div className="grid gap-2 sm:grid-cols-2">{i.chips.map((c) => <DeliveryChip key={c.id} chip={c} canWrite={canWrite} canResolve={canResolve} />)}</div>}
                      {i.chips.some((c) => c.manual && c.status === "queued") && <PackageButton postId={i.id} />}
                    </article>
                  ))}
                </div>
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
