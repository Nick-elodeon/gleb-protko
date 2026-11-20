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

export const dynamic = "force-dynamic";
type SP = { g?: string; view?: string; days?: string };
const fmtDay = (key: string, tz: string) => key === "none" ? "Без даты" : new Intl.DateTimeFormat("ru-RU", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(new Date(`${key}T12:00:00Z`));
const fmtAt = (iso: string, tz: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

export default async function QueuePage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const s = await getSession();
  if (!s) redirect("/login");
  if (!(await loadFeatureFlags())["content.queue"]) {
    return <EmptyState type="first" title="Очередь публикаций ещё не включена" text="Владелец включает её в настройках функций. Пока посты публикуются по расписанию и вручную из карточки поста." />;
  }
  const scope = await getScope();
  const biz = scopeBiz(scope).filter((b) => s.businesses.includes(b));
  const tz = env().TZ_BUSINESS;
  const view = sp.view === "results" ? "results" : sp.view === "journal" ? "journal" : "queue";
  const tabs = [["queue", "Очередь"], ["results", "Результаты"], ["journal", "Журнал"]] as const;
  const head = (
    <nav aria-label="Раздел очереди" className="mb-4 flex gap-1">
      {tabs.map(([k, l]) => <Link key={k} href={k === "queue" ? "/content/queue" : `/content/queue?view=${k}`} className={clsx("min-h-[44px] rounded-lg px-3 py-2.5 text-sm font-semibold", view === k ? "bg-surface-sunken text-ink" : "text-muted hover:text-ink")}>{l}</Link>)}
    </nav>
  );

  if (view === "results") {
    const days = ([7, 30, 90] as const).includes(Number(sp.days) as 7) ? (Number(sp.days) as ResultsPeriod) : 30;
    const r = await loadResults(biz, days);
    const kpi = [["Создано", r.deltas.created], ["Согласовано", r.deltas.approved], ["Опубликовано", r.deltas.published]] as const;
    return (
      <div>{head}
        <div className="mb-3 flex gap-2">{[7, 30, 90].map((d) => <Link key={d} href={`/content/queue?view=results&days=${d}`} className={clsx("chip min-h-[44px]", d === days ? "bg-primary text-white" : "bg-surface-sunken text-ink-2")}>{d} дней</Link>)}</div>
        <div className="grid gap-3 sm:grid-cols-3">
          {kpi.map(([l, d]) => (
            <div key={l} className="card p-4"><div className="text-sm text-muted">{l}</div><div className="text-[28px] font-bold tabular-nums text-ink">{d.current}</div>
              <div className="text-[13px] text-muted">{d.direction === "same" ? "как в прошлом периоде" : `${d.direction === "up" ? "+" : ""}${d.change} к прошлому периоду${d.percent !== null ? ` (${d.percent}%)` : ""}`}</div></div>
          ))}
        </div>
        <p className="mt-3 text-sm text-muted">{r.approvalRate !== null ? `Доля согласованных: ${r.approvalRate}%. ` : ""}{Object.entries(r.byNetwork).map(([n, c]) => `${n}: ${c}`).join(" · ")}</p>
      </div>
    );
  }
  if (view === "journal") {
    const rows = await loadJournal(biz, 7);
    return (
      <div>{head}
        {rows.length === 0 ? <EmptyState type="first" title="За 7 дней записей нет" text="Здесь видно, что и когда происходило с публикациями." /> : (
          <ul className="card divide-y divide-line">{rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5 text-[14px]">
              <span className="w-[96px] shrink-0 text-muted tabular-nums">{fmtAt(r.at, tz)}</span>
              <Link href={`/content/posts/${r.postId}`} className="font-semibold text-ink hover:underline">{r.title}</Link>
              <span className={clsx("min-w-0 flex-1", r.tone === "bad" ? "text-bad-text" : r.tone === "warn" ? "text-warn-text" : "text-ink-2")}>{r.message}</span>
              <span className="text-muted">{r.actor}</span>
            </li>))}</ul>
        )}
      </div>
    );
  }

  const q = await loadQueue(biz);
  const only = GROUP_ORDER.includes(sp.g as QueueGroup) ? (sp.g as QueueGroup) : null;
  const canWrite = can(s, "content.write", {}), canResolve = can(s, "content.publish", {});
  const items = q.items.filter((i) => !only || i.group === only);
  return (
    <div>{head}
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Фильтр">
        <Link href="/content/queue" className={clsx("chip min-h-[44px]", !only ? "bg-primary text-white" : "bg-surface-sunken text-ink-2")}>Все · {q.total}</Link>
        {GROUP_ORDER.map((g) => <Link key={g} href={`/content/queue?g=${g}`} className={clsx("chip min-h-[44px]", only === g ? "bg-primary text-white" : "bg-surface-sunken text-ink-2")}>{GROUP_LABEL[g]} · {q.counts[g]}</Link>)}
      </div>
      {items.length === 0 ? <EmptyState type={only ? "filtered" : "first"} title={only ? "В этой группе пусто" : "Очередь пуста"} text="Одобренные посты появятся здесь со статусом по каждой сети." /> : (
        <div className="space-y-6">
          {GROUP_ORDER.filter((g) => items.some((i) => i.group === g)).map((g) => (
            <section key={g} aria-label={GROUP_LABEL[g]} className="space-y-3">
              <h2 className="h2">{GROUP_LABEL[g]}</h2>
              {groupByDay(items.filter((i) => i.group === g), tz).map((day) => (
                <div key={day.key} className="space-y-2">
                  <h3 className="text-[13px] font-semibold uppercase tracking-wide text-muted">{fmtDay(day.key, tz)}</h3>
                  {day.rows.map((i) => (
                    <article key={i.id} className="card space-y-2 p-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={clsx("h-2 w-2 rounded-full", BIZ[i.business].dot)} aria-hidden />
                        <Link href={`/content/posts/${i.id}`} className="min-w-0 flex-1 truncate font-semibold text-ink hover:underline">{i.title}</Link>
                        {i.scheduledAt && <span className="text-[13px] text-muted tabular-nums">{fmtAt(i.scheduledAt, tz)}</span>}
                        {i.late && <span className="chip bg-warn/10 text-warn-text">задерживается</span>}
                      </div>
                      <p className="text-[14px] text-muted">{i.recoveryText}</p>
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
