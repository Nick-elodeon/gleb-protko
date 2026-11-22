import { redirect } from "next/navigation";
import { formatInTimeZone } from "date-fns-tz";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { env } from "@/lib/env";
import { PageHeader } from "@/components/ui";
import { AltegioPanel } from "@/components/settings/altegio-panel";
import { altegioConnectionView, DEFAULT_LOCATION_ID } from "@/lib/altegio/creds";
import { importOverview } from "@/lib/altegio/import";
import { stepWords } from "@/lib/altegio/words";
import { clientMessagesBy } from "@/lib/altegio/messages";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** «Настройки → Altegio (Polar)»: connection, the import and what is already moved. The owner only. */
export default async function AltegioSettings() {
  const s = await getSession();
  if (!s) redirect("/login");
  const head = <PageHeader title={t("altegio.page.title")} back={{ href: "/settings", label: t("altegio.page.back") }} />;
  if (!can(s, "integration.manage", {})) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">{t("altegio.page.ownerOnly")}</div></div>;
  const [conn, ov, messagesBy] = await Promise.all([altegioConnectionView(), importOverview(), clientMessagesBy()]);
  const tz = env().TZ_BUSINESS;
  const at = (d: Date | null | undefined) => (d ? formatInTimeZone(d, tz, "dd.MM.yyyy HH:mm") : null);
  return (
    <div className="page-form space-y-5">
      {head}
      <AltegioPanel
        connection={conn.credential ? { status: conn.credential.status, health: conn.credential.health, hint: conn.credential.secretHint, checkedAt: at(conn.credential.healthCheckedAt) } : null}
        envFallback={conn.source === "env"} messagesBy={messagesBy} companyId={conn.companyId} defaultCompanyId={DEFAULT_LOCATION_ID} totals={ov.totals}
        last={ov.last ? { status: ov.last.status, step: stepWords(ov.last.step), startedAt: at(ov.last.createdAt) ?? "", finishedAt: at(ov.last.finishedAt), counts: ov.last.counts as Record<string, number>, errors: ov.last.errors.map((e) => e.text) } : null}
        lastNightly={ov.lastNightly ? { status: ov.lastNightly.status, finishedAt: at(ov.lastNightly.finishedAt) } : null}
      />
    </div>
  );
}
