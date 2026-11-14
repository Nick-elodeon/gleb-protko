import { getSession } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { appUrlIsLocal } from "@/lib/quote";
import { PageHeader } from "@/components/ui";
import { CompanyForm } from "@/components/finance/company-form";

export const dynamic = "force-dynamic";

export default async function Page() {
  const [session, company, prepayPercent, quoteValidDays, quoteLinkGraceDays, vat, reviewUrl, quoteTexts] = await Promise.all([
    getSession(), getSetting("homestory.company"), getSetting("homestory.prepayPercent"), getSetting("homestory.quoteValidDays"), getSetting("homestory.quoteLinkGraceDays"),
    getSetting("homestory.vat"), getSetting("homestory.reviewUrl"), getSetting("homestory.quoteTexts"),
  ]);
  const empty = !company.name || !company.address || (!company.phone && !company.email);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Реквизиты" back={{ href: "/settings", label: "Настройки" }} sub="Что клиент видит в КП: данные компании, условия и тексты." />
      {empty && <p className="mb-4 rounded-xl border border-warn/30 bg-warn/[0.06] px-4 py-3 text-sm">Реквизиты не заполнены. КП можно печатать и без них, но клиент не увидит названия компании, адреса и контактов: редактор КП напомнит об этом.</p>}
      {appUrlIsLocal() && <p className="mb-4 rounded-xl border border-bad/30 bg-bad/5 px-4 py-3 text-sm text-bad">Публичный адрес панели (APP_URL) указывает на localhost: ссылки на КП, отправленные клиентам, не откроются. Укажите настоящий адрес в настройках сервера.</p>}
      <CompanyForm canEdit={session?.role === "owner"} initial={{ company, prepayPercent, quoteValidDays, quoteLinkGraceDays, vat, reviewUrl, quoteTexts }} />
    </div>
  );
}
