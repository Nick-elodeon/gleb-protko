/**
 * «Сделайте сами» (П7, §10.3). Когда панель не может поставить паузу сама (у кабинета только чтение, действия выключены),
 * карточка G2/M6 «выключите убыточное» всё равно попадает в общую ленту решений — через тот же механизм approvals,
 * как ручная карточка: заголовок с цифрами, ссылка туда, где нажать, кнопка «Передать исполнителю».
 * В кабинет ничего не уходит: «Сделано» в ленте означает «я поставил паузу сам».
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsObject, Business, MarketingCard } from "@/lib/db/schema";
import { withTx } from "@/lib/mutate";
import { requestApproval } from "@/lib/approvals/service";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { BIZ } from "@/lib/scope";
import { googleAdsUrl, metaAdsManagerUrl } from "@/lib/ads/links";
import { cardObject } from "./cards";

export const SELF_DO_RULES = ["G2", "M6"] as const;
const kindOf = (o: Pick<AdsObject, "level">) => (o.level === "keyword" ? "ads.keyword_pause" : "ads.pause");
const eur = (c: number) => `${Math.round(c / 100).toLocaleString("ru-RU")} €`;
const fact = (c: Pick<MarketingCard, "evidence">, key: string) => c.evidence.facts.find((f) => f.key === key)?.value;

/** Может ли панель сама поставить паузу на этой платформе? Нет → показываем «Сделайте сами». */
export async function panelCanPause(platform: string): Promise<boolean> {
  const f = await loadFeatureFlags();
  if (f["ads.actions"] !== true) return false;
  if (platform === "google" && f["ads.actions.google"] !== true) return false;
  return platform === "meta" || platform === "google";
}

export function selfDoTitle(card: Pick<MarketingCard, "objectName" | "evidence" | "ruleKey">): string {
  const name = (card.objectName ?? "объект").slice(0, 40);
  const spend = Number(fact(card, "spend") ?? 0);
  const days = Math.max(1, Math.round((Date.parse(card.evidence.window.to) - Date.parse(card.evidence.window.from)) / 86_400_000) + 1);
  return `Поставьте на паузу «${name}»: ${eur(spend)} за ${days} дн., 0 заявок`;
}

export function selfDoLink(obj: Pick<AdsObject, "platform" | "level" | "externalId" | "accountId" | "campaignExternalId">): string {
  if (obj.platform === "google") return googleAdsUrl(obj.campaignExternalId ?? obj.externalId);
  const level = obj.level === "campaign" ? "campaign" : obj.level === "adset" ? "adset" : "ad";
  return metaAdsManagerUrl(level, obj.externalId, obj.accountId);
}

/** Создаёт (или обновляет) решение «Сделайте сами» для карточки. Возвращает id решения. */
export async function requestSelfDo(card: MarketingCard, now = new Date(), opts: { markPrepared?: boolean } = {}): Promise<string | null> {
  const obj = await cardObject(card);
  if (!obj) return null;
  // Правило владельца «эту не трогай» / потолок бюджета: такую паузу не просим вовсе.
  if (card.business && (await (await import("@/lib/marketing/cards/owner-rules")).cardRuleHits(card.business, card, now)).length) return null;
  const spend = Number(fact(card, "spend") ?? 0);
  const where = card.objectPlatform === "google" ? "Google Ads" : "Ads Manager";
  const why = `${card.observation} Период: ${card.evidence.window.from} — ${card.evidence.window.to}, по данным ${card.objectPlatform === "google" ? "Google" : "Meta"}.`;
  const ap = await withTx((tx) => requestApproval(tx, {
    kind: kindOf(obj) as `${string}.${string}`, entity: { type: "ads_object", id: obj.id }, title: selfDoTitle(card),
    summary: `Сумма за период: ${eur(spend)}. В ${where} откройте объект и нажмите «Выключить». Панель сама этого не делает.`,
    payload: { actionKind: obj.level === "keyword" ? "keyword_pause" : "pause", after: { status: "PAUSED" }, cardId: card.id, selfDo: true, name: obj.name },
    preview: { name: obj.name, manualHref: selfDoLink(obj), rows: [["Где", where], ["Потрачено", eur(spend)], ["Заявок", "0"]] },
    risk: "low", reversible: true, amountCents: Math.round(spend), requestedBy: null, business: obj.business as Business | null, why, now,
    checks: [{ label: "Панель в кабинет ничего не отправит: паузу ставите вы", ok: true }],
    notify: false,
  }));
  // из пересчёта правил карточка остаётся «активной» (лимит карточек не трогаем), из кнопки «Подготовить» — становится «подготовленной»
  await db().update(schema.marketingCards).set(opts.markPrepared ? { status: "prepared", approvalId: ap.id } : { approvalId: ap.id }).where(and(eq(schema.marketingCards.id, card.id), inArray(schema.marketingCards.status, ["active", "queued", "snoozed"])));
  return ap.id;
}

/** После пересчёта правил: каждой живой карточке G2/M6 с достаточными данными — решение «Сделайте сами». */
export async function syncSelfDoCards(business: Business, now = new Date()): Promise<number> {
  const cards = await db().select().from(schema.marketingCards).where(and(eq(schema.marketingCards.business, business), inArray(schema.marketingCards.ruleKey, [...SELF_DO_RULES]), inArray(schema.marketingCards.status, ["active", "queued"])));
  let n = 0;
  await closeStaleSelfDo(business, now);
  for (const c of cards) {
    if (c.proposal.kind !== "pause" || c.evidence.sufficiency !== "enough" || c.expiresAt.getTime() <= now.getTime()) continue;
    if (await panelCanPause(c.objectPlatform)) continue;
    if (await requestSelfDo(c, now)) n++;
  }
  return n;
}

/** Карточка устарела или больше не сработала: её «Сделайте сами» из ленты убираем, чтобы не просить то, что уже не нужно. */
async function closeStaleSelfDo(business: Business, now: Date): Promise<void> {
  const A = schema.approvals;
  const open = await db().select().from(A).where(and(eq(A.business, business), eq(A.status, "pending"), inArray(A.kind, ["ads.pause", "ads.keyword_pause"])));
  for (const ap of open) {
    const p = ap.payload as { selfDo?: boolean; cardId?: string | null };
    if (!p.selfDo || !p.cardId) continue;
    const [card] = await db().select({ status: schema.marketingCards.status }).from(schema.marketingCards).where(eq(schema.marketingCards.id, p.cardId));
    if (card && ["active", "queued", "snoozed", "prepared"].includes(card.status)) continue;
    await db().update(A).set({ status: "superseded", closedReason: "Объект больше не тратит впустую или карточка закрыта", decidedAt: now, decidedVia: "web" }).where(and(eq(A.id, ap.id), eq(A.status, "pending")));
    await db().update(schema.notifications).set({ resolvedAt: now }).where(and(eq(schema.notifications.entityType, "approval"), eq(schema.notifications.entityId, ap.id)));
  }
}
