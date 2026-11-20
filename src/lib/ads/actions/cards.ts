/**
 * Карточка → «Решение» (M3-3, MARKETING-PLAN H.3, `12` §2.8). A rule card with a cabinet proposal (`pause`, `budget`) becomes ONE
 * prepared `ads.*` approval. The suggested value is computed by code (−20 % / +20 % of the current daily budget, within the step
 * limit); the person may change it (BeforeAfter) — the server checks it again. A card with «мало данных» or one that expired never
 * becomes a decision.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsObject, MarketingCard } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { NotFound, UserError } from "@/lib/crm/errors";
import { budgetRange, DEFAULT_LIMITS } from "./model";
import { prepareAction, type Prepared } from "./service";
import { panelCanPause, requestSelfDo } from "./self-do";

/** Rules whose budget proposal goes UP (the rest of the budget cards cut). */
const RAISE_RULES = new Set(["G4"]);

export function suggestedBudget(card: Pick<MarketingCard, "ruleKey">, currentCents: number): number {
  const r = budgetRange(currentCents, DEFAULT_LIMITS);
  // round to whole euros inside the allowed range (owners think in euros)
  // whole euros only when they stay inside ±step (a 3 € budget: «+1 €» is +33 % — then the exact edge of the range)
  if (RAISE_RULES.has(card.ruleKey)) { const v = Math.floor(r.max / 100) * 100; return v > currentCents ? v : r.max; }
  const v = Math.ceil(r.min / 100) * 100;
  return v < currentCents ? v : r.min;
}

export async function cardObject(card: MarketingCard): Promise<AdsObject | null> {
  if (!card.objectExternalId) return null;
  const rows = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, card.objectPlatform as AdsObject["platform"]), eq(schema.adsObjects.externalId, card.objectExternalId)));
  return rows.find((r) => !r.removedAt) ?? null;
}

/** Why this card cannot become a decision (null = it can), and which action it would be. */
export function cardActionable(card: Pick<MarketingCard, "status" | "expiresAt" | "evidence" | "proposal">, now = new Date()): { kind: "pause" | "budget" | null; blocker: string | null } {
  const kind = card.proposal.kind === "pause" ? "pause" : card.proposal.kind === "budget" ? "budget" : null;
  if (!kind) return { kind: null, blocker: "Эта карточка — совет без действия в кабинете." };
  if (card.evidence.sufficiency !== "enough") return { kind, blocker: "Данных мало: применять рано." };
  if (!["active", "queued", "snoozed"].includes(card.status)) return { kind, blocker: card.status === "prepared" ? "Решение уже подготовлено." : "Карточка закрыта." };
  if (card.expiresAt.getTime() <= now.getTime()) return { kind, blocker: "Карточка устарела: правила пересчитают её утром." };
  return { kind, blocker: null };
}

export async function prepareFromCard(s: Session, cardId: string, o: { budgetDailyCents?: number; untilHours?: number | null } = {}, now = new Date()): Promise<Prepared> {
  const [card] = await db().select().from(schema.marketingCards).where(eq(schema.marketingCards.id, cardId));
  if (!card || !card.business || !s.businesses.includes(card.business)) throw new NotFound("Карточка не найдена.");
  const { kind, blocker } = cardActionable(card, now);
  if (blocker || !kind) throw new UserError(blocker ?? "Действия нет.", 409);
  const obj = await cardObject(card);
  if (!obj) throw new UserError("Объект карточки не найден в кабинете: дождитесь синхронизации.", 409);
  const hits = await (await import("@/lib/marketing/cards/owner-rules")).cardRuleHits(card.business, card, now);
  if (hits.length) throw new UserError(hits[0]!.text, 409);
  if (kind === "pause" && !(await panelCanPause(obj.platform))) {
    // П7: панель не может ставить паузы (только чтение / действия выключены) → «Сделайте сами» в ленте, а не ошибка
    const id = await requestSelfDo(card, now, { markPrepared: true });
    if (!id) throw new UserError("Не удалось подготовить карточку.", 409);
    return { approvalId: id, actionId: "", plan: { blockers: [], warnings: [], risk: "low", reversible: true, amountCents: null } as unknown as Prepared["plan"], preview: { selfDo: true } };
  }
  if (kind === "pause") return prepareAction(s, { objectId: obj.id, kind: obj.level === "keyword" ? "keyword_pause" : "pause", untilHours: o.untilHours ?? null, cardId, why: card.title }, now);
  // budget: on the object, or on the level that holds the budget (CBO campaign / ABO ad set)
  let target = obj;
  if (obj.budgetDailyCents == null || obj.budgetResource === "none" || (obj.level === "campaign" && obj.budgetResource === "adset")) {
    throw new UserError("Бюджет этой кампании живёт в группах объявлений: подготовьте решение по нужной группе.", 409);
  }
  const current = target.budgetDailyCents!;
  const value = o.budgetDailyCents ?? suggestedBudget(card, current);
  const capHits = await (await import("@/lib/marketing/cards/owner-rules")).cardRuleHits(card.business, { ...card, proposal: { ...card.proposal, budgetDailyCents: value } }, now);
  if (capHits.length) throw new UserError(capHits[0]!.text, 409);
  target = obj;
  return prepareAction(s, { objectId: target.id, kind: "budget", budgetDailyCents: value, cardId, why: card.title }, now);
}
