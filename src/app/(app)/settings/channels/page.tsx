import { redirect } from "next/navigation";
import { formatInTimeZone } from "date-fns-tz";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { env } from "@/lib/env";
import { PageHeader } from "@/components/ui";
import { ChannelsPanel, type CardView } from "@/components/settings/channels-panel";
import { channelCards, metaCandidates, webhookUrl } from "@/lib/channels/admin";
import { oauthStatus } from "@/lib/content/publish/oauth";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** «Настройки → Каналы»: всё, откуда пишут клиенты (Channels artboard). Только владелец. */
export default async function ChannelsSettings({ searchParams }: { searchParams: Promise<{ error?: string; staged?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  const sp = await searchParams;
  const head = <PageHeader title={t("channels.page.title")} sub={t("channels.page.sub")} back={{ href: "/settings", label: t("channels.page.back") }} />;
  if (!can(s, "integration.manage", {})) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">{t("channels.page.ownerOnly")}</div></div>;
  const tz = env().TZ_BUSINESS;
  const today = formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
  const yesterday = formatInTimeZone(new Date(Date.now() - 86_400_000), tz, "yyyy-MM-dd");
  const label = (iso: string | null) => {
    if (!iso) return null;
    const d = formatInTimeZone(new Date(iso), tz, "yyyy-MM-dd");
    const hm = formatInTimeZone(new Date(iso), tz, "HH:mm");
    return d === today ? t("channels.when.today", { hm }) : d === yesterday ? t("channels.when.yesterday", { hm }) : formatInTimeZone(new Date(iso), tz, "dd.MM HH:mm");
  };
  const [cards, candidates] = await Promise.all([channelCards(), metaCandidates().catch(() => [])]);
  const meta = oauthStatus().meta_inbox;
  const views: CardView[] = cards.map((c) => ({ ...c, lastLabel: label(c.lastAt) }));
  return (
    <div className="page-wide space-y-5">
      {head}
      <ChannelsPanel cards={views} candidates={candidates} metaReady={meta.configured ? null : meta.reason} hooks={{ meta: webhookUrl("meta"), wa360: webhookUrl("wa360") }} error={sp.error ?? null} />
    </div>
  );
}
