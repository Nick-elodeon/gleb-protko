/**
 * Источники тени (03-spec §7.4, уровень 1 = «ИИ записал, что сделал бы, но вам не показал»). Своих карточек не создают:
 *
 *   recordAdsPauseShadow — G2/M6 «выключите убыточное»: при уровне `ads.pause` = 1 ИИ «поставил бы паузу» на объект.
 *                          Утром `ai-shadow-compare` смотрит, сделал ли владелец то же в кабинете: статус объекта в
 *                          `ads_objects` сменился на паузу, событие статуса в журнале кабинета `ads_activity` или действие в `ads_actions`.
 *   recordReplyShadow    — черновик ответа клиенту HomeStory (`inbound_triage`) при уровне `reply.draft` = 1: что ИИ ответил бы.
 *                          Утром сравниваем с тем, что реально отправил человек в этом диалоге (совпадение слов ≥ 50 %).
 *                          Polar сюда не попадает никогда: его переписка в ИИ не уходит (S9).
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business } from "../../db/schema";
import { proposeAction } from "./proposals";
import { tierFor } from "./autonomy";

export const PAUSE_SHADOW_RULES = ["G2", "M6"] as const;

type PauseCandidate = { ruleKey: string; objectPlatform: string; objectId: string; objectName: string; observation: string; proposal: { kind: string }; evidence: { sufficiency: string } };

/** Тень паузы рекламы по сработавшим G2/M6. Возвращает, сколько записано новых. */
export async function recordAdsPauseShadow(business: Business, candidates: PauseCandidate[], today: string, now = new Date()): Promise<number> {
  const list = candidates.filter((c) => (PAUSE_SHADOW_RULES as readonly string[]).includes(c.ruleKey) && c.proposal.kind === "pause" && c.evidence.sufficiency === "enough");
  if (!list.length || (await tierFor("ads.pause", business, { now })).tier !== 1) return 0;
  let n = 0;
  for (const c of list) {
    const [obj] = await db().select({ status: schema.adsObjects.status, eff: schema.adsObjects.effectiveStatus }).from(schema.adsObjects)
      .where(and(eq(schema.adsObjects.platform, c.objectPlatform as never), eq(schema.adsObjects.externalId, c.objectId))).limit(1);
    const r = await proposeAction({
      agentKey: `rule:${c.ruleKey}`, fn: "ads.pause", business, subject: { type: `${c.objectPlatform}_object`, id: c.objectId }, source: "rule",
      visible: false, effect: "external_reversible", risk: "low", reversible: true,
      facts: { rule: c.ruleKey, statusAtProposal: obj?.eff ?? obj?.status ?? null },
      payload: { title: `Остановить «${c.objectName.slice(0, 60)}»`, platform: c.objectPlatform, objectId: c.objectId },
      why: c.observation.slice(0, 500), dedupeKey: `shadow:ads.pause:${business}:${c.objectPlatform}:${c.objectId}:${today}`, now,
    });
    if (r.created && r.status === "shadow") n++;
  }
  return n;
}

/** Тень черновика ответа HomeStory. Только HomeStory, только уровень 1. */
export async function recordReplyShadow(p: { business: Business; conversationId: string; messageId: string; draft: string; aiRunId: string | null; now?: Date }): Promise<boolean> {
  if (p.business !== "homestory" || !p.draft.trim()) return false;
  const now = p.now ?? new Date();
  if ((await tierFor("reply.draft", p.business, { now })).tier !== 1) return false;
  const r = await proposeAction({
    agentKey: "inbound_triage", fn: "reply.draft", business: p.business, subject: { type: "conversation", id: p.conversationId }, source: "ai",
    visible: false, effect: "external_irreversible", risk: "medium", reversible: false, aiRunId: p.aiRunId,
    facts: { words: p.draft.split(/\s+/).filter(Boolean).length }, payload: { title: "Ответ клиенту HomeStory", draft: p.draft.slice(0, 900) },
    why: "Черновик ответа на новое сообщение клиента.", dedupeKey: `shadow:reply:${p.messageId}`, now,
  });
  return r.created && r.status === "shadow";
}

const words = (s: string) => new Set(s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2));

/** Похожесть двух текстов: доля общих слов (коэффициент Дайса), 0..1. Чистая функция. */
export function textSimilarity(a: string, b: string): number {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return (2 * common) / (A.size + B.size);
}

export const REPLY_MATCH = 0.5;
const PAUSED = /^(PAUSED|CAMPAIGN_PAUSED|ADSET_PAUSED|ARCHIVED|DELETED|REMOVED|ENABLED_PAUSED|paused)$/i;
export const isPausedStatus = (s: string | null | undefined) => !!s && PAUSED.test(s);
