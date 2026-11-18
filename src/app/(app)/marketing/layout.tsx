import { redirect } from "next/navigation";
import { guardNav } from "@/lib/page-guard";
import { StateBanner } from "@/components/marketing/state-banner";

export const dynamic = "force-dynamic";

/** Раздел «Маркетинг v2»: право `nav.marketing` и флаг-каркас `marketing.v2` (выключен — вернуть в «Контент»). */
export default async function MarketingLayout({ children }: { children: React.ReactNode }) {
  const s = await guardNav("marketing");
  if (s.features?.["marketing.v2"] !== true) redirect("/content");
  return <div className="page-wide"><StateBanner />{children}</div>;
}
