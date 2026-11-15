/** Выпуск и отзыв ссылок клиенту из внутренних карточек (КП, заказ): общий вход для `/api/client-links`. */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import { HttpError } from "../auth";
import { createLink, revokeLink, revokeLinksFor, linksFor, type CreatedLink, type ClientLink, type LinkPurpose } from "../links";
import { withTx, type Actor } from "../mutate";
import { issueQuoteLink, revokeQuoteLinks } from "../quote-public";

/** Какие ссылки можно выпустить из карточки и на какой тип объекта. */
export const CARD_LINKS = {
  quote: { refType: "quote", label: "КП" },
  order: { refType: "order", label: "Статус заказа" },
  measure: { refType: "order", label: "Выбор окон для замера" },
} as const satisfies Partial<Record<LinkPurpose, { refType: string; label: string }>>;
export type CardPurpose = keyof typeof CARD_LINKS;
export const isCardPurpose = (v: unknown): v is CardPurpose => typeof v === "string" && Object.prototype.hasOwnProperty.call(CARD_LINKS, v);

/** Новая ссылка клиенту; прежняя живая ссылка того же назначения отзывается. Токен возвращается один раз. */
export async function issueCardLink(purpose: CardPurpose, refId: string, actor: Actor): Promise<CreatedLink> {
  if (purpose === "quote") return issueQuoteLink(refId, actor);
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, refId));
  if (!o) throw new HttpError(404, "Заказ не найден");
  if (o.stage === "cancelled") throw new HttpError(409, "Заказ отменён: ссылку выдавать не нужно.");
  const [c] = await db().select({ language: schema.contacts.language }).from(schema.contacts).where(eq(schema.contacts.id, o.contactId));
  return withTx(async (tx) => {
    await revokeLinksFor(tx, { type: "order", id: o.id }, actor, purpose);
    return createLink(tx, { purpose, ref: { type: "order", id: o.id }, contactId: o.contactId, business: "homestory", lang: (c?.language ?? "ru") as "ru" | "lv" | "en" }, actor);
  });
}

/** Отзыв одной ссылки по её id. */
export async function revokeCardLink(linkId: string, actor: Actor): Promise<{ refType: string; refId: string }> {
  const [l] = await db().select().from(schema.clientLinks).where(eq(schema.clientLinks.id, linkId));
  if (!l) throw new HttpError(404, "Ссылка не найдена");
  if (!isCardPurpose(l.purpose)) throw new HttpError(403, "Эту ссылку отзывают в её разделе.");
  if (l.purpose === "quote") await revokeQuoteLinks(l.refId, actor);
  else await withTx((tx) => revokeLink(tx, l.id, actor));
  return { refType: l.refType, refId: l.refId };
}

export type CardLinkRow = {
  id: string; purpose: LinkPurpose; createdAt: string; expiresAt: string | null; revokedAt: string | null; views: number; submits: number;
  firstSeenAt: string | null; lastSeenAt: string | null; state: "live" | "revoked" | "expired";
};
const row = (l: ClientLink, now: Date): CardLinkRow => ({
  id: l.id, purpose: l.purpose, createdAt: l.createdAt.toISOString(), expiresAt: l.expiresAt?.toISOString() ?? null, revokedAt: l.revokedAt?.toISOString() ?? null,
  views: l.views, submits: l.submits, firstSeenAt: l.firstSeenAt?.toISOString() ?? null, lastSeenAt: l.lastSeenAt?.toISOString() ?? null,
  state: l.revokedAt ? "revoked" : l.expiresAt && l.expiresAt <= now ? "expired" : "live",
});
/** Ссылки объекта для карточки (без токенов), новые первыми, не больше 8. */
export async function cardLinks(ref: { type: string; id: string }, now = new Date()): Promise<CardLinkRow[]> {
  return (await linksFor(ref)).filter((l) => isCardPurpose(l.purpose)).slice(0, 8).map((l) => row(l, now));
}
