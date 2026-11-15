import { notFound } from "next/navigation";
import { normBusiness, type PublicBusiness } from "@/lib/links";
import { PublicShell } from "../_components/shell";
import { demoAllowed } from "./_demo";
import { DemoBody } from "./demo-body";

export const metadata = { title: "Пример публичной страницы" };

/** `/p` — the public shell without a link (like /book): brand switch `?b=homestory`, a form with honeypot. Demo only. */
export default async function PublicDemo({ searchParams }: { searchParams: Promise<{ b?: string; sent?: string }> }) {
  if (!demoAllowed()) notFound();
  const sp = await searchParams;
  const business: PublicBusiness = normBusiness(sp.b);
  return (
    <PublicShell business={business}>
      <DemoBody business={business} action={`/p/send?b=${business}`} sent={!!sp.sent} title="Пример публичной страницы" lead="Так выглядят страницы для клиентов: без меню панели, с цветом бизнеса только в логотипе и кнопке." />
    </PublicShell>
  );
}
