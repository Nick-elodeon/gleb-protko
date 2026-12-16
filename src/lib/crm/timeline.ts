/**
 * Одна лента клиента: все переписки всех каналов (в т.ч. приехавшие при склейке), заметки, файлы, записи из Битрикса и события карточки.
 * Читает только данные клиента; права на показ проверяет страница (клиент и его предприятия).
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db";

export type TimelineItem = {
  id: string;
  at: Date;
  kind: "message" | "note" | "file" | "bitrix" | "system";
  /** whatsapp | instagram | email | telegram | … — канал переписки; null у заметок и событий */
  channel: string | null;
  business: string | null;
  dir: "in" | "out" | "note" | null;
  who: string | null;
  text: string;
  files: { name: string; url: string }[];
};

export const TIMELINE_LIMIT = 200;

export async function loadClientTimeline(contactId: string, limit = TIMELINE_LIMIT): Promise<TimelineItem[]> {
  const M = schema.messages, V = schema.conversations, U = schema.users;
  const [msgs, comments, acts, files] = await Promise.all([
    db().select({ id: M.id, at: M.createdAt, dir: M.direction, text: M.text, atts: M.attachments, author: U.name, channel: V.channel, business: V.business })
      .from(M).innerJoin(V, eq(V.id, M.conversationId)).leftJoin(U, eq(U.id, M.authorId))
      .where(eq(V.contactId, contactId)).orderBy(desc(M.createdAt)).limit(limit),
    db().select({ id: schema.comments.id, at: schema.comments.createdAt, text: schema.comments.body, author: U.name })
      .from(schema.comments).leftJoin(U, eq(U.id, schema.comments.authorId))
      .where(and(eq(schema.comments.entityType, "contact"), eq(schema.comments.entityId, contactId), isNull(schema.comments.deletedAt))).orderBy(desc(schema.comments.createdAt)).limit(limit),
    db().select().from(schema.activities).where(eq(schema.activities.contactId, contactId)).orderBy(desc(schema.activities.createdAt)).limit(limit),
    db().select({ id: schema.attachments.id, at: schema.attachments.createdAt, label: schema.attachments.label, name: schema.assets.originalName, key: schema.assets.storageKey, author: U.name })
      .from(schema.attachments).innerJoin(schema.assets, eq(schema.assets.id, schema.attachments.assetId)).leftJoin(U, eq(U.id, schema.attachments.createdBy))
      .where(and(eq(schema.attachments.entityType, "contact"), eq(schema.attachments.entityId, contactId), isNull(schema.attachments.deletedAt))).orderBy(desc(schema.attachments.createdAt)).limit(limit),
  ]);
  const items: TimelineItem[] = [
    ...msgs.map((m): TimelineItem => ({
      id: `m:${m.id}`, at: m.at, kind: m.dir === "note" ? "note" : "message", channel: m.channel, business: m.business, dir: m.dir, who: m.author,
      text: m.text, files: (m.atts ?? []).map((a) => ({ name: a.name ?? a.url.split("/").pop() ?? "", url: a.url })),
    })),
    ...comments.map((c): TimelineItem => ({ id: `c:${c.id}`, at: c.at, kind: "note", channel: null, business: null, dir: "note", who: c.author, text: c.text, files: [] })),
    // «message» в журнале событий дублирует сами сообщения; согласия и т.п. остаются как события
    ...acts.filter((a) => a.kind !== "message").map((a): TimelineItem => ({
      id: `a:${a.id}`, at: a.createdAt, kind: a.actor === "bitrix" ? "bitrix" : a.kind === "note" ? "note" : "system", channel: null, business: a.business, dir: null, who: null, text: a.text, files: [],
    })),
    ...files.map((f): TimelineItem => ({ id: `f:${f.id}`, at: f.at, kind: "file", channel: null, business: null, dir: null, who: f.author, text: "", files: [{ name: f.label || f.name || f.key.split("/").pop() || "", url: `/api/attachments/${f.id}` }] })),
  ];
  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}

/** Какой группе фильтра принадлежит запись. */
export function timelineGroups(i: TimelineItem): string[] {
  const g: string[] = [];
  if (i.kind === "message" && i.channel) g.push(i.channel);
  if (i.kind === "note") g.push("notes");
  if (i.kind === "file" || (i.kind === "message" && i.files.length)) g.push("files");
  return g;
}
