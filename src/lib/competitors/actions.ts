/** Actions of the screen «Конкуренты» that are not CRUD of competitors (M5-5): event «видел / не важно», «Предложить ключ» as a CARD, the manual refresh. */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { NotFound, UserError } from "@/lib/crm/errors";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { ymd } from "@/lib/time";

export async function markEvent(business: Business, id: string, what: "seen" | "dismiss", actor: Actor, now = new Date()): Promise<void> {
  const E = schema.competitorEvents;
  const [e] = await db().select().from(E).where(and(eq(E.id, id), eq(E.business, business)));
  if (!e) throw new NotFound("Событие не найдено");
  await withTx(async (tx) => {
    await tx.update(E).set(what === "seen" ? { seenAt: e.seenAt ?? now } : { dismissedAt: now, seenAt: e.seenAt ?? now }).where(eq(E.id, id));
    await mutate(tx, { entityType: "competitor_event", entityId: id, action: "update", actor, changes: { [what === "seen" ? "seen" : "dismissed"]: [null, now.toISOString()] } });
  });
}

/**
 * «Предложить ключ» (12 §2.5): the proposal is a card of the assistant, NOT a change of the cabinet or of the keyword list. One live card per keyword (rule `KG`).
 * The card only says what to look at; adding the keyword to a campaign is a manual step.
 */
export async function proposeKeyCard(business: Business, keywordId: string, actor: Actor, now = new Date()): Promise<{ id: string; created: boolean }> {
  const K = schema.kwKeywords;
  const [k] = await db().select().from(K).where(and(eq(K.id, keywordId), eq(K.business, business)));
  if (!k) throw new NotFound("Ключ не найден");
  if (k.status === "negative" || k.status === "rejected") throw new UserError("Это минус-слово или отклонённый ключ.", 422);
  const key = `KG:${business}:google:${k.id}`;
  const today = ymd(now);
  const [row] = await db().insert(schema.marketingCards).values({
    business, ruleKey: "KG", source: "competitor", objectPlatform: "google", objectExternalId: k.id, objectName: k.text,
    title: `Конкуренты показываются по «${k.text}», а мы нет`, observation: `По ключу «${k.text}» в рекламе регулярно видны конкуренты, нашей рекламы нет. Проверьте, есть ли ключ в кампании и достаточна ли ставка.`,
    evidence: { window: { from: ymd(new Date(now.getTime() - 29 * 86_400_000)), to: today }, facts: [{ key: "kw", label: "Ключ", value: k.text, unit: "text" }], sufficiency: "enough" },
    proposal: { action: "Проверьте ключ в Google Ads и при необходимости добавьте вручную", kind: "check", topic: "money", risk: "Новый ключ — новые траты: добавляйте с лимитом." },
    confidence: "low", urgency: "normal", priorityScore: 0, status: "active", dedupeKey: key, shownOn: today, expiresAt: new Date(now.getTime() + 14 * 86_400_000),
  }).onConflictDoNothing().returning({ id: schema.marketingCards.id });
  if (row) { await db().insert(schema.auditLog).values({ entityType: "marketing_card", entityId: row.id, action: "create", actorKind: actor.kind, actorId: actor.id ?? null, changes: { rule: [null, "KG"], keyword: [null, k.text] } }); return { id: row.id, created: true }; }
  const [ex] = await db().select({ id: schema.marketingCards.id }).from(schema.marketingCards).where(eq(schema.marketingCards.dedupeKey, key));
  return { id: ex?.id ?? "", created: false };
}
