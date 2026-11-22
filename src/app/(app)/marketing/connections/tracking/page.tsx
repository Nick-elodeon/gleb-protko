import { redirect } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { PageHeader } from "@/components/ui";
import { TechFold, AskExecutor } from "@/components/ui/tech-fold";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { listSites } from "@/lib/tracking/site";
import { listDestinations, isConversionsPaused } from "@/lib/conversions/state";
import { SitesPanel, DestinationsPanel } from "@/components/marketing/tracking-settings";

export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = { queued: "в очереди", sending: "отправляется", sent: "отправлено", rejected: "отклонено", skipped_consent: "без согласия", expired: "просрочено", unknown: "неизвестно", blocked_sensitive: "заблокировано (здоровье)" };

/** «Сайты и конверсии» (M6-1, M6-4, M6-5): только владелец. Журнал отправки без персональных данных. */
export default async function TrackingConnections() {
  const s = await getSession();
  if (!s) redirect("/login");
  if (!can(s, "tracking.manage", {})) redirect("/marketing");
  const [sites, dests, paused] = await Promise.all([listSites(s), listDestinations(s), isConversionsPaused()]);
  const D = schema.conversionDeliveries, E = schema.conversionEvents;
  const journal = await db().select({ id: D.id, destination: D.destination, status: D.status, reason: D.reason, error: D.error, kind: E.kind, business: E.business, at: E.occurredAt, validateOnly: D.validateOnly })
    .from(D).innerJoin(E, eq(E.id, D.conversionEventId)).orderBy(desc(D.updatedAt)).limit(50);
  return (
    <div className="page-form space-y-5">
      <PageHeader title="Сайты и возврат заявок" sub="Откуда пришёл человек и какие заявки дала реклама. Настраивает исполнитель; всё выключено, пока вы не включите." back={{ href: "/marketing/connections", label: "Подключения" }} />
      <section className="card space-y-3 p-4">
        <h2 className="font-semibold">Как это работает</h2>
        <p className="text-sm text-ink-2">На сайте запоминается, из какой рекламы пришёл человек. Когда он станет клиентом, об этом сообщается рекламному кабинету, и реклама учится находить похожих людей. Сайтов подключено: {sites.length}. Отправка сейчас {paused ? "на паузе" : "работает"}.</p>
        <AskExecutor />
      </section>
      <TechFold title="Для исполнителя: сайты, отправка заявок, журнал">
      <SitesPanel sites={sites.map((x) => ({ id: x.id, business: x.business, domain: x.domain, siteKey: x.siteKey, allowedOrigins: x.allowedOrigins, active: x.active, cmpVendor: x.cmpVendor, gtmContainerId: x.gtmContainerId }))} appUrl={env().APP_URL ?? ""} />
      <DestinationsPanel dests={dests.map((d) => ({ id: d.id, business: d.business, platform: d.platform, externalAccountId: d.externalAccountId, mode: d.mode, hasCredential: d.hasCredential, liveAllowedAt: d.liveAllowedAt, actions: d.actions, testEventCode: d.testEventCode }))} paused={paused} />
      <section className="card p-4" aria-label="Журнал отправки">
        <h2 className="font-semibold">Журнал отправки (последние 50)</h2>
        {journal.length === 0 ? <p className="mt-1 text-sm text-muted">Пока ничего не отправлялось.</p> : (
          <ul className="mt-2 divide-y divide-line text-sm">{journal.map((j) => <li key={j.id} className="flex flex-wrap justify-between gap-2 py-1.5"><span>{j.business === "polar" ? "Polar" : "HomeStory"} · {j.kind} · {j.destination}{j.validateOnly ? " (тест)" : ""} · {j.at.toLocaleDateString("ru-RU")}</span><span className={j.status === "sent" ? "text-ok-text" : j.status === "rejected" || j.status === "unknown" ? "text-bad-text" : "text-muted"}>{STATUS[j.status] ?? j.status}{j.reason ? `: ${j.reason}` : ""}{j.error ? ` (${j.error.slice(0, 120)})` : ""}</span></li>)}</ul>
        )}
      </section>
      </TechFold>
    </div>
  );
}
