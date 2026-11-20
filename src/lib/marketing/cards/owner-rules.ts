/**
 * Правила владельца (`design_lessons.constraint`, 03-spec §7.2) для карточек рекламы: «эту не трогай» (`never_touch`) и
 * «бюджет не выше …» (`budget_cap`) проверяются кодом ДО показа — в движке карточек (`runCardsEngine`), в «Сделайте сами»
 * (`requestSelfDo`) и в «Подготовить» (`prepareFromCard`). Объект узнаём и по внешнему id кабинета, и по id в панели
 * (`ads_objects.id`), и по кампании-родителю: правило могло быть записано из любой карточки.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business } from "../../db/schema";
import { constraintsFor } from "../../ai/loop/lessons";
import { violations, type ConstraintHit } from "../../ai/loop/constraints";
import { fnOfCard } from "../../ai/loop/rule-cards";

export type CardLike = {
  proposal: { kind: string; budgetDailyCents?: number | null } & Record<string, unknown>;
  objectPlatform: string;
  objectExternalId: string | null;
};

/** Нарушения правил владельца для карточки (пусто — можно показывать). */
export async function cardRuleHits(business: Business, card: CardLike, now = new Date()): Promise<ConstraintHit[]> {
  const fn = fnOfCard(card as never);
  const cons = await constraintsFor(business, fn, now);
  if (!cons.length) return [];
  const ids = new Set<string>();
  if (card.objectExternalId) {
    ids.add(card.objectExternalId);
    const objs = await db().select({ id: schema.adsObjects.id, campaign: schema.adsObjects.campaignExternalId, parent: schema.adsObjects.parentExternalId })
      .from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, card.objectPlatform as never), eq(schema.adsObjects.externalId, card.objectExternalId)));
    for (const o of objs) { ids.add(o.id); if (o.campaign) ids.add(o.campaign); if (o.parent) ids.add(o.parent); }
  }
  const budget = typeof card.proposal.budgetDailyCents === "number" ? card.proposal.budgetDailyCents : undefined;
  return violations(cons, { fn, objectIds: [...ids], ...(budget !== undefined ? { dailyBudgetCents: budget } : {}) });
}
