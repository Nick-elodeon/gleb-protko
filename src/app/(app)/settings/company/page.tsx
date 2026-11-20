import { getSession } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { db, schema } from "@/lib/db";
import { desc } from "drizzle-orm";
import { appUrlIsLocal } from "@/lib/quote";
import { PageHeader } from "@/components/ui";
import { CompanyForm } from "@/components/finance/company-form";

export const dynamic = "force-dynamic";

export default async function Page() {
  const [session, company, prepayPercent, quoteValidDays, quoteLinkGraceDays, vat, reviewUrl, quoteTexts] = await Promise.all([
    getSession(), getSetting("homestory.company"), getSetting("homestory.prepayPercent"), getSetting("homestory.quoteValidDays"), getSetting("homestory.quoteLinkGraceDays"),
    getSetting("homestory.vat"), getSetting("homestory.reviewUrl"), getSetting("homestory.quoteTexts"),
  ]);
  const [lastQuote] = await db().select({ token: schema.quotes.token }).from(schema.quotes).orderBy(desc(schema.quotes.createdAt)).limit(1);
  const previewHref = lastQuote ? `/q/${lastQuote.token}` : null;
  return (
    <div className="page-form">
      <PageHeader title="Реквизиты" back={{ href: "/settings", label: "Настройки" }} sub="Что клиент видит в КП: данные компании, условия и тексты." />
      {appUrlIsLocal() && <p title="Переменная APP_URL" className="mb-4 rounded-xl border border-bad/30 bg-bad/5 px-4 py-3 text-sm text-bad-text">Ссылки на КП пока работают только на этом компьютере: клиенты их не откроют. Публичный адрес сайта задаёт тот, кто настраивал сервер: перешлите ему это сообщение.</p>}
      <CompanyForm previewHref={previewHref} canEdit={session?.role === "owner"} initial={{ company, prepayPercent, quoteValidDays, quoteLinkGraceDays, vat, reviewUrl, quoteTexts }} />
    </div>
  );
}
