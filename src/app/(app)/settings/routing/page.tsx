/** «Настройки → Распределение» (Channels.dc.html, блок «Распределение»): часы, первый ответ, автоответ, переключатели. Владелец. */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz } from "@/lib/scope";
import { PageHeader } from "@/components/ui";
import { routingSettings } from "@/lib/crm/routing";
import { RoutingSettingsForm } from "@/components/settings/routing-settings";
import { replyLessons, replyReadiness } from "@/lib/messaging/reply-learn";
import { pendingDraftCount } from "@/lib/messaging/first-reply";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

export default async function Routing() {
  const s = await getSession();
  const head = <PageHeader title={t("inbox.routing.title")} back={{ href: "/settings", label: t("inbox.routing.back") }} sub={t("inbox.routing.sub")} />;
  if (s?.role !== "owner") return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-body text-muted">{t("inbox.routing.ownerOnly")}</div></div>;
  const biz = scopeBiz(await getScope());
  const all = await Promise.all(biz.map((b) => routingSettings(b)));
  const ai = await Promise.all(biz.map(async (b) => ({
    readiness: await replyReadiness(b), rules: (await replyLessons(b, 100)).length, pending: await pendingDraftCount([b]),
  })));
  const L = schema.inboxLeads, D = schema.deals;
  const [noOwner] = biz.length ? await db().select({ n: sql<number>`count(*)::int` }).from(L).innerJoin(D, eq(D.id, L.dealId))
    .where(and(inArray(L.business, biz), eq(L.status, "pending"), isNull(D.ownerId))) : [{ n: 0 }];
  return (
    <div className="page-form">
      {head}
      <RoutingSettingsForm initial={all.map((r, i) => ({ business: r.business, hours: r.hours, reminderMin: r.reminderMin, escalationMin: r.escalationMin, autoReplyOn: r.autoReplyOn, autoReply: r.autoReply, autoLead: r.autoLead, skipOffShift: r.skipOffShift, autoAccept: r.autoAccept,
        aiReplyMode: r.aiReplyMode, aiReply: { ...ai[i], forced: Boolean(r.aiReplyForcedAt) } }))} noOwner={noOwner?.n ?? 0} />
    </div>
  );
}
