import { notFound } from "next/navigation";
import { openLinkPage, normBusiness, normLang, PURPOSE_LABEL } from "@/lib/links";
import { LinkGoneView, PublicShell } from "../../_components/shell";
import { demoAllowed } from "../_demo";
import { DemoBody } from "../demo-body";

export const metadata = { title: "Проверка ссылки" };

/**
 * `/p/<token>` — diagnostics page for any client link (demo only): shows that the link resolves, counts the view
 * and posts a form through `publicPost`. Real pages live in /q, /o, /measure, /f, /w (packages 4A–4C).
 */
export default async function LinkDemo({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ sent?: string }> }) {
  if (!demoAllowed()) notFound();
  const { token } = await params;
  const sp = await searchParams;
  const r = await openLinkPage(token, null, { count: !sp.sent });
  if (!r.ok) return <LinkGoneView />;
  const business = normBusiness(r.link.business);
  return (
    <PublicShell business={business} lang={normLang(r.link.lang)}>
      <DemoBody
        business={business} action={`/p/${token}/send`} sent={!!sp.sent}
        title="Ссылка работает"
        lead={`Назначение: ${PURPOSE_LABEL[r.link.purpose]}. Так клиент увидит страницу по своей ссылке.`}
        meta={<p className="mt-2 text-[14px] text-muted">Открытий: {r.view?.views ?? r.link.views}{r.link.expiresAt ? ` · действует до ${r.link.expiresAt.toLocaleDateString("ru-RU", { timeZone: "Europe/Riga" })}` : ""}</p>}
      />
    </PublicShell>
  );
}
