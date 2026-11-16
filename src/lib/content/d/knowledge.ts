/**
 * Brand knowledge (SOCIAL-ASSIST-PORT F17, rows 55–58 of the checklist, D part): documents, rules and lessons of a brand
 * (`knowledge_entries`), a page of the brand's site as a source (through `safeFetch`, always starts as a draft: web text is not
 * trusted until a person reads and activates it). Design lessons (`design_lessons`, package C) are shown read-only next to them.
 * Active rules and lessons go into the facts of the content agents (plan writer); documents are reference text.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { NotFound, UserError } from "@/lib/crm/errors";
import { mutate, userActor, withTx, diff } from "@/lib/mutate";
import { safeFetch, SafeFetchError } from "@/lib/safe-fetch";
import { assertContent, assertScope } from "./access";

type Entry = typeof schema.knowledgeEntries.$inferSelect;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const KNOWLEDGE_KINDS = ["document", "rule", "lesson"] as const;
export { KNOWLEDGE_KIND_LABEL, KNOWLEDGE_STATUS_LABEL, KNOWLEDGE_SOURCE_LABEL } from "./knowledge-labels";
const MAX_CONTENT = 20_000;

/** HTML → readable text: no scripts, styles, tags; entities decoded; whitespace collapsed. Pure. */
export function htmlToText(html: string, max = 8000): string {
  const text = html
    .replace(/<(script|style|noscript|svg|template|head)[\s\S]*?<\/\1>/giu, " ")
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/giu, "\n").replace(/<br\s*\/?>/giu, "\n")
    .replace(/<[^>]+>/gu, " ")
    .replace(/&nbsp;/gu, " ").replace(/&amp;/gu, "&").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#0?39;|&apos;/gu, "'")
    .replace(/&#(\d{1,6});/gu, (_, n: string) => { const c = Number(n); return c > 31 && c < 0x10ffff ? String.fromCodePoint(c) : " "; })
    .replace(/[ \t ]+/gu, " ").replace(/\s*\n\s*/gu, "\n").replace(/\n{3,}/gu, "\n\n").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export async function listKnowledge(s: Session, o: { business?: Business; kind?: string; status?: string } = {}): Promise<Entry[]> {
  const biz = o.business ? (s.businesses.includes(o.business) ? [o.business] : []) : s.businesses;
  if (!biz.length) return [];
  const K = schema.knowledgeEntries;
  const cond = [inArray(K.business, biz)];
  if (o.kind) cond.push(eq(K.kind, o.kind));
  if (o.status) cond.push(eq(K.status, o.status));
  return db().select().from(K).where(and(...cond)).orderBy(sql`case ${K.status} when 'active' then 0 when 'draft' then 1 else 2 end`, desc(K.updatedAt)).limit(300);
}

async function entryOf(s: Session, id: string): Promise<Entry> {
  if (!UUID.test(id)) throw new NotFound("Запись не найдена.");
  const [e] = await db().select().from(schema.knowledgeEntries).where(eq(schema.knowledgeEntries.id, id));
  if (!e || !s.businesses.includes(e.business)) throw new NotFound("Запись не найдена.");
  return e;
}

export type KnowledgeInput = { business: Business; kind: (typeof KNOWLEDGE_KINDS)[number]; title: string; content: string; status?: "active" | "draft" | "archived"; source?: string };

export async function createKnowledge(s: Session, input: KnowledgeInput): Promise<Entry> {
  assertContent(s, "content.write", input.business);
  assertScope(s, input.business);
  if (!KNOWLEDGE_KINDS.includes(input.kind)) throw new UserError("Неизвестный вид записи.");
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!title) throw new UserError("Дайте записи название.");
  if (input.content.length > MAX_CONTENT) throw new UserError(`Текст длиннее ${MAX_CONTENT} знаков: разделите на две записи.`);
  return withTx(async (tx) => {
    const [row] = await tx.insert(schema.knowledgeEntries).values({
      business: input.business, kind: input.kind, title, content: input.content.trim(), status: input.status ?? "active", source: input.source ?? "manual", createdBy: s.userId,
    }).returning();
    await mutate(tx, { entityType: "knowledge_entry", entityId: row.id, action: "create", actor: userActor(s.userId), changes: { title: [null, title], kind: [null, row.kind] } });
    return row;
  });
}

export async function updateKnowledge(s: Session, id: string, patch: Partial<Pick<KnowledgeInput, "title" | "content" | "status" | "kind">>): Promise<Entry> {
  const cur = await entryOf(s, id);
  assertContent(s, "content.write", cur.business);
  const set: Partial<typeof schema.knowledgeEntries.$inferInsert> = { updatedAt: new Date() };
  if (patch.title !== undefined) { const t = patch.title.replace(/\s+/g, " ").trim().slice(0, 160); if (!t) throw new UserError("Название не может быть пустым."); set.title = t; }
  if (patch.content !== undefined) { if (patch.content.length > MAX_CONTENT) throw new UserError(`Текст длиннее ${MAX_CONTENT} знаков.`); set.content = patch.content.trim(); }
  if (patch.status) { if (!["active", "draft", "archived"].includes(patch.status)) throw new UserError("Неизвестный статус."); set.status = patch.status; }
  if (patch.kind) { if (!KNOWLEDGE_KINDS.includes(patch.kind)) throw new UserError("Неизвестный вид записи."); set.kind = patch.kind; }
  return withTx(async (tx) => {
    const [row] = await tx.update(schema.knowledgeEntries).set(set).where(eq(schema.knowledgeEntries.id, id)).returning();
    await mutate(tx, { entityType: "knowledge_entry", entityId: id, actor: userActor(s.userId), changes: diff(cur as never, row as never, ["title", "content", "status", "kind"]) });
    return row;
  });
}

export async function deleteKnowledge(s: Session, id: string): Promise<void> {
  const cur = await entryOf(s, id);
  assertContent(s, "content.write", cur.business);
  await withTx(async (tx) => {
    await tx.delete(schema.knowledgeEntries).where(eq(schema.knowledgeEntries.id, id));
    await mutate(tx, { entityType: "knowledge_entry", entityId: id, action: "delete", actor: userActor(s.userId), changes: { title: [cur.title, null] } });
  });
}

/** A page of the brand's own site as a draft document. Fetched through `safeFetch` (SSRF-safe); the person reads it and activates it. */
export async function importKnowledgeUrl(s: Session, business: Business, url: string, o: { fetcher?: typeof safeFetch } = {}): Promise<Entry> {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  let page;
  try {
    page = await (o.fetcher ?? safeFetch)(url.trim(), { accept: /^text\/html|^application\/xhtml|^text\/plain/, maxBytes: 1_500_000, timeoutMs: 10_000 });
  } catch (e) {
    if (e instanceof SafeFetchError) throw new UserError(e.userText, 422);
    throw e;
  }
  if (!page.ok) throw new UserError(`Страница ответила ошибкой ${page.status}: текст не получен.`, 422);
  const html = page.text();
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/iu)?.[1]?.replace(/\s+/g, " ").trim() || new URL(page.finalUrl).hostname;
  const text = htmlToText(html);
  if (text.length < 40) throw new UserError("На странице почти нет текста (возможно, она рисуется скриптом). Вставьте текст вручную.", 422);
  return createKnowledge(s, { business, kind: "document", title: htmlToText(title, 120), content: `Источник: ${page.finalUrl}\n\n${text}`, status: "draft", source: "site" });
}

/** Active rules and lessons of a business: the text the content agents get as facts. */
export async function activeRules(business: Business): Promise<{ title: string; text: string }[]> {
  const rows = await db().select({ title: schema.knowledgeEntries.title, text: schema.knowledgeEntries.content }).from(schema.knowledgeEntries)
    .where(and(eq(schema.knowledgeEntries.business, business), eq(schema.knowledgeEntries.status, "active"), inArray(schema.knowledgeEntries.kind, ["rule", "lesson"]))).limit(20);
  return rows.map((r) => ({ title: r.title, text: r.text.slice(0, 400) }));
}

/** Design lessons of package C, read-only here (activation is the owner's card `content.lesson`). */
export async function designLessonsOf(s: Session, business: Business) {
  if (!s.businesses.includes(business)) return [];
  return db().select().from(schema.designLessons).where(and(eq(schema.designLessons.business, business), inArray(schema.designLessons.status, ["candidate", "active"]))).orderBy(desc(schema.designLessons.updatedAt)).limit(30);
}
