/**
 * Карточки правил рекламы (`marketing_cards`, G/M/K/A) → `ai_proposals(source='rule')` (03-spec §7.1).
 * Зеркалирование идёт отдельной задачей (`ai-loop` / `cards`, каждые 15 минут), чтобы не трогать движок правил П7:
 * у каждой карточки одно предложение (dedupe `card:<id>`), его статус следует за карточкой и её решением.
 * Факты — числа карточки (`evidence.facts`, без названий кампаний: это недоверенный текст).
 */
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { AiProposalStatus, MarketingCard } from "../../db/schema";
import { proposeAction } from "./proposals";

const P = () => schema.aiProposals;

/** fn по виду действия карточки. */
export function fnOfCard(c: Pick<MarketingCard, "proposal" | "objectPlatform">): string {
  const k = c.proposal.kind;
  if (k === "pause") return "ads.pause";
  if (k === "budget") return "ads.budget";
  if (k === "creative") return "marketing.idea";
  return "ads.card";
}

/** Факты карточки: только числа и ключи (без названий объектов). */
export function cardFacts(c: Pick<MarketingCard, "evidence" | "ruleKey" | "confidence">): Record<string, unknown> {
  const out: Record<string, unknown> = { rule: c.ruleKey, confidence: c.confidence, window: c.evidence.window, sufficiency: c.evidence.sufficiency };
  for (const f of c.evidence.facts) if (typeof f.value === "number") out[f.key] = { label: f.label, value: f.value, unit: f.unit };
  return out;
}

const CARD_STATUS: Partial<Record<MarketingCard["status"], AiProposalStatus>> = {
  applied: "done", dismissed: "rejected", expired: "expired",
};

export async function mirrorRuleCards(now = new Date(), days = 3): Promise<{ created: number; updated: number }> {
  const C = schema.marketingCards;
  const cards = await db().select().from(C).where(gte(C.createdAt, new Date(now.getTime() - days * 86_400_000)));
  let created = 0, updated = 0;
  for (const c of cards) {
    const fn = fnOfCard(c);
    const r = await proposeAction({
      agentKey: `rule:${c.ruleKey}`, fn, business: c.business, subject: c.objectExternalId ? { type: `${c.objectPlatform}_object`, id: c.objectExternalId } : null,
      source: c.explainMode === "ai" ? "rule+ai" : "rule", facts: cardFacts(c), payload: { cardId: c.id, kind: c.proposal.kind, title: c.title },
      why: c.observation.slice(0, 500), risk: c.confidence === "high" ? "low" : "medium", amountCents: c.moneyEffectHighCents, reversible: true,
      // карточка правила уже на экране «Реклама»: предложение — только запись, без второй карточки «Да/Нет»
      effect: "manual", visible: true, dedupeKey: `card:${c.id}`, aiRunId: c.aiRunId, now: c.createdAt,
    });
    if (r.created) created++;
    const target = CARD_STATUS[c.status];
    if (r.proposal && target && r.proposal.status !== target && ["pending", "shadow"].includes(r.proposal.status)) {
      await db().update(P()).set({
        status: target, decidedBy: c.decidedBy, decidedAt: c.decidedAt, decidedVia: c.decidedBy ? "web" : "system", approvalId: c.approvalId ?? r.proposal.approvalId,
        reasonCode: c.status === "dismissed" ? "other" : null, decisionComment: c.status === "dismissed" ? c.dismissReason : null,
        feedbackState: c.status === "dismissed" && c.dismissReason?.trim() ? "pending" : null,
        ...(target === "done" ? { executedAt: c.decidedAt ?? now, outcomeDueAt: new Date((c.decidedAt ?? now).getTime() + 7 * 86_400_000), actionRef: c.actionId ? { type: "ads_actions", id: c.actionId } : null } : {}),
        updatedAt: now,
      }).where(and(eq(P().id, r.proposal.id), inArray(P().status, ["pending", "shadow"])));
      updated++;
    }
  }
  return { created, updated };
}

/** Сколько карточек правил уже записано (для журнала). */
export async function ruleProposalCount(since: Date): Promise<number> {
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(P()).where(and(eq(P().source, "rule"), gte(P().createdAt, since)));
  return r?.n ?? 0;
}
