import { getSession } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { MigrationView } from "@/components/settings/migration-view";
import { migrationState } from "@/lib/import/bitrix/migration";
import { lastDoneRun, latestRun, runView } from "@/lib/import/bitrix/export";
import { webhookView } from "@/lib/import/bitrix/webhook";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** Настройки → «Переезд из Битрикса» (только владелец): план на две недели, выгрузка по вебхуку, что куда переезжает, чек-лист дня WhatsApp. */
export default async function MigrationPage() {
  const s = await getSession();
  const head = <PageHeader title={t("migration.page.title")} sub={t("migration.page.sub")} back={{ href: "/settings", label: t("nav.common.nastroyki") }} />;
  if (s?.role !== "owner") return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">{t("migration.page.ownerOnly")}</div></div>;
  const [state, webhook, run, done] = await Promise.all([migrationState(), webhookView(), latestRun(), lastDoneRun()]);
  const sinceDefault = (done?.startedAt ?? done?.createdAt)?.toISOString().slice(0, 10) ?? null;
  return <div className="page-form">{head}<MigrationView state={state} webhook={webhook} run={run ? runView(run) : null} sinceDefault={sinceDefault} userName={s.name || ""} /></div>;
}
