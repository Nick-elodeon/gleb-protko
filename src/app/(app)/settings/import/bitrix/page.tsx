import { getSession } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { BitrixImport } from "@/components/settings/bitrix-import";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** Настройки → «Перенос из Bitrix24» (только владелец): приём пачек сборщика из окна Bitrix и прогресс по видам данных. */
export default async function BitrixImportPage() {
  const s = await getSession();
  const head = <PageHeader title={t("orders.bitrix.page.title")} sub={t("orders.bitrix.page.sub")} back={{ href: "/settings", label: t("nav.common.nastroyki") }} />;
  if (s?.role !== "owner") return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">{t("orders.bitrix.page.ownerOnly")}</div></div>;
  return <div className="page-form">{head}<BitrixImport /></div>;
}
