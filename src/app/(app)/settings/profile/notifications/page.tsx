import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { PageHeader } from "@/components/ui";
import { listPrefs } from "@/lib/marketing/notify/catalog";
import { MarketingNotifyForm } from "./form";

export const dynamic = "force-dynamic";

/** Уведомления «Маркетинга» в Telegram: по типам; критичные (деньги, остановки, сбои) отключить нельзя. */
export default async function MarketingNotifications() {
  const s = await getSession();
  if (!s) redirect("/login");
  if (!can(s, "ads.read")) redirect("/settings/profile");
  const prefs = await listPrefs(s.userId);
  return (
    <div className="page-form space-y-6">
      <PageHeader title="Уведомления маркетинга" back={{ href: "/settings/profile", label: "Профиль" }} sub="Что приходит в Telegram. Режим и тихие часы задаются в Профиле." />
      <MarketingNotifyForm initial={prefs.map(({ type, n, label, hint, critical, enabled }) => ({ type, n, label, hint, critical, enabled }))} />
    </div>
  );
}
