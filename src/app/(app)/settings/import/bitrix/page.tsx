import { eq, sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { bitrixSummary } from "@/lib/import/bitrix/importer";
import { PageHeader } from "@/components/ui";
import { BitrixImport } from "@/components/settings/bitrix-import";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** Настройки → «Перенос из Bitrix24» (только владелец): приём пачек сборщика из окна Bitrix и прогресс по видам данных. */
export default async function BitrixImportPage() {
  const s = await getSession();
  const head = <PageHeader title={t("orders.bitrix.page.title")} sub={t("orders.bitrix.page.sub")} back={{ href: "/settings", label: t("nav.common.nastroyki") }} />;
  if (s?.role !== "owner") return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">{t("orders.bitrix.page.ownerOnly")}</div></div>;
  // Прошлый перенос: когда и сколько (раньше итоги были видны только до перезагрузки страницы).
  const [[last], summary] = await Promise.all([
    db().select({ at: sql<string | null>`max(${schema.sourceArchive.updatedAt})::text` }).from(schema.sourceArchive).where(eq(schema.sourceArchive.system, "bitrix")),
    bitrixSummary(),
  ]);
  const previous = last?.at ? { at: new Date(last.at).toISOString(), contacts: summary.contacts, deals: summary.pipelines.reduce((n, p) => n + p.deals, 0), pipelines: summary.pipelines.filter((p) => p.deals > 0).map((p) => ({ key: p.key, name: p.name, deals: p.deals })) } : null;
  return <div className="page-form">{head}<BitrixImport previous={previous} /></div>;
}
