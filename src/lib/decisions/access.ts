/**
 * Что панель реально может сделать сама (решает тип карточки: «Да/Нет» или «Сделайте сами», 03-spec §4.3).
 * Читает подключения; ничего не пишет. Один раз на загрузку экрана.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { legacyInstagram } from "@/lib/content/publish/connections";

export type Capabilities = {
  /** Реклама: у токена Meta есть `ads_management`. Иначе панель только читает, правки делает человек в Ads Manager. */
  adsWrite: boolean;
  /** Есть канал, через который панель сама отправляет сообщения клиентам (WhatsApp Business API и т. п.). Сейчас нет ни одного. */
  messageChannel: boolean;
  /** Подключён аккаунт Instagram для публикации по бизнесам. */
  instagram: Record<"polar" | "homestory", boolean>;
};

export async function loadCapabilities(): Promise<Capabilities> {
  const [meta, ig, legacy] = await Promise.all([
    db().select({ scopes: schema.integrationCredentials.scopes }).from(schema.integrationCredentials)
      .where(and(eq(schema.integrationCredentials.provider, "meta_ads"), eq(schema.integrationCredentials.status, "active"))),
    db().select({ business: schema.socialConnections.business }).from(schema.socialConnections)
      .where(and(eq(schema.socialConnections.channel, "instagram"), eq(schema.socialConnections.status, "active"), inArray(schema.socialConnections.health, ["ok", "expiring", "unknown"]))),
    legacyInstagram().catch(() => null),
  ]);
  const have = new Set(ig.map((r) => r.business));
  // the old single-account key publishes only for the business it belongs to (same rule as `resolveTargets` and the card label)
  const own = legacy?.configured ? legacy.business : null;
  return {
    adsWrite: meta.some((m) => m.scopes.includes("ads_management")),
    messageChannel: false,
    instagram: { polar: own === "polar" || have.has("polar"), homestory: own === "homestory" || have.has("homestory") },
  };
}
