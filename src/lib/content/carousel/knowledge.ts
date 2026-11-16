/** Brand knowledge (row 58, `knowledge_entries`): documents, rules and lessons of one business, in the brief of the composer. */
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { withTx, mutate, type Actor } from "@/lib/mutate";
import { UserError } from "@/lib/crm/errors";
import { safeSentences } from "./brand";

export const KNOWLEDGE_KINDS = ["document", "rule", "lesson"] as const;
export const KnowledgeInput = z.object({
  kind: z.enum(KNOWLEDGE_KINDS),
  title: z.string().trim().min(2, "Нужен заголовок.").max(120),
  content: z.string().trim().max(12_000).default(""),
  status: z.enum(["active", "draft", "archived"]).default("active"),
});
export const KnowledgePatch = KnowledgeInput.partial();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const K = schema.knowledgeEntries;

export async function listKnowledge(business: Business, includeArchived = false) {
  return db().select().from(K).where(and(eq(K.business, business), includeArchived ? undefined : ne(K.status, "archived"))).orderBy(K.kind, desc(K.updatedAt));
}

export async function addKnowledge(business: Business, input: unknown, actor: Actor, source: "manual" | "site" | "document" = "manual") {
  const v = KnowledgeInput.parse(input);
  return withTx(async (tx) => {
    const [row] = await tx.insert(K).values({ business, ...v, source, createdBy: actor.kind === "user" ? actor.id ?? null : null }).returning();
    await mutate(tx, { entityType: "knowledge_entry", entityId: row.id, actor, action: "create", changes: { title: [null, row.title], kind: [null, row.kind] } });
    return row;
  });
}

export async function updateKnowledge(id: string, business: Business, input: unknown, actor: Actor) {
  if (!UUID.test(id)) throw new UserError("Запись не найдена.", 409);
  const patch = KnowledgePatch.parse(input);
  const [before] = await db().select().from(K).where(and(eq(K.id, id), eq(K.business, business)));
  if (!before) throw new UserError("Запись не найдена: возможно, её уже удалили.", 409);
  return withTx(async (tx) => {
    const [row] = await tx.update(K).set({ ...patch, updatedAt: new Date() }).where(eq(K.id, id)).returning();
    const changes = Object.fromEntries(Object.entries(patch).filter(([k, v]) => (before as Record<string, unknown>)[k] !== v).map(([k, v]) => [k, [(before as Record<string, unknown>)[k], v] as [unknown, unknown]]));
    await mutate(tx, { entityType: "knowledge_entry", entityId: id, actor, changes });
    return row;
  });
}

export async function removeKnowledge(id: string, business: Business, actor: Actor) {
  const [before] = await db().select().from(K).where(and(eq(K.id, id), eq(K.business, business)));
  if (!before) return;
  await withTx(async (tx) => {
    await tx.delete(K).where(eq(K.id, id));
    await mutate(tx, { entityType: "knowledge_entry", entityId: id, actor, action: "delete", changes: { title: [before.title, null] } });
  });
}

/** Active rules and documents for the composer: trimmed, C0/C1 (the owner's own text), never another brand's. */
export async function knowledgeForPrompt(business: Business, maxChars = 6_000) {
  const rows = await db().select().from(K).where(and(eq(K.business, business), eq(K.status, "active"))).orderBy(K.kind, desc(K.updatedAt)).limit(40);
  let budget = maxChars;
  const out: { kind: string; title: string; text: string }[] = [];
  for (const r of rows) {
    const text = safeSentences(r.content).slice(0, Math.max(0, Math.min(1_500, budget)));
    if (!text && !r.title) continue;
    budget -= text.length;
    out.push({ kind: r.kind, title: r.title, text });
    if (budget <= 0) break;
  }
  return out;
}
