/**
 * «Активность» projection (1B.5): comments + audit_log + attachments + client messages (contact/deal/order/booking)
 * for one `(entity_type, entity_id)`, newest first, cursor pages of 50. Changes by one person within 5 minutes are
 * folded into one item. Automation/AI rows (actor automation/agent) go to the «ИИ и автоматика» chip (wave 2+).
 */
import { and, desc, eq, inArray, isNull, lt, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { canOnEntity, entityDef, entityRef, isEntityType } from "../entities";
import { seesMoney } from "../auth/can";
import { CHANNEL_LABEL } from "../crm/constants";
import { loadTarget, type EntityKey } from "./comments";
import { attachmentsByComment, toDTO } from "./files";
import { usersByIds } from "./subscriptions";
import { changeSummary, formatChanges, impersonalSummary } from "./format";
import {
  COMMENT_EDIT_MS, FEED_PAGE, FOLD_MS,
  type ActivityFilter, type ActivityItem, type ActivityPage, type ChangeItem, type CommentItem, type FieldChange,
} from "./types";

/** Audit actions not shown in the feed (security/journal only). */
const HIDDEN_ACTIONS = ["read_c3", "login", "export"] as const;
const AUTO_ACTORS = ["automation", "agent"] as const;

/** The client whose messages belong in this object's feed. */
export function clientOf(type: string, row: Record<string, unknown>): string | null {
  if (type === "contact") return String(row.id);
  if (["deal", "order", "booking"].includes(type)) return (row.contactId as string | null) ?? null;
  return null;
}

/** Staff (except SMM) do not read client conversations; others do. */
const canSeeClient = (s: Session) => s.role !== "staff" || s.job === "smm";

export type FeedOptions = { filter?: ActivityFilter; cursor?: string | null; limit?: number; now?: Date };

export async function activityFeed(session: Session, e: EntityKey, opts: FeedOptions = {}): Promise<ActivityPage> {
  const row = await loadTarget(session, e);
  const filter = opts.filter ?? "all";
  const limit = Math.min(Math.max(opts.limit ?? FEED_PAGE, 1), 100);
  const before = opts.cursor ? new Date(opts.cursor) : null;
  if (before && isNaN(before.getTime())) throw new Error("bad cursor");
  const now = opts.now ?? new Date();
  const def = entityDef(e.type);
  const C = schema.comments, L = schema.auditLog, A = schema.attachments, S = schema.assets, M = schema.messages, V = schema.conversations;
  const contactId = canSeeClient(session) ? clientOf(e.type, row) : null;
  // Money in the history (order total/paid, deal value, payment amount…) only for people who may see finances:
  // a master on his order sees «Этап», «Срок», not «Сумма 920 € → 880 €».
  const seeMoney = seesMoney(session);
  const isMoney = (k: string) => def.fields[k]?.kind === "money" || /cents$/i.test(k) || /^(amount|total|paid|prepaid|price|value|debt)$/i.test(k);
  const visibleChanges = (c: Record<string, unknown> | null | undefined) =>
    seeMoney ? c ?? {} : Object.fromEntries(Object.entries(c ?? {}).filter(([k]) => !isMoney(k)));

  const want = (k: ActivityFilter) => filter === "all" || filter === k;
  const lt_ = (col: typeof C.createdAt | typeof L.createdAt | typeof A.createdAt | typeof M.createdAt): SQL | undefined => (before ? lt(col, before) : undefined);

  // История клиента (этапы сделки и заказа, оплаты, КП) — та же лента, а не вторая ниже (аудит w6 «две ленты»).
  const histWhere = historyWhere(e.type, e.id, clientOf(e.type, row));
  const H = schema.activities;
  const [comments, audits, files, msgs, hist] = await Promise.all([
    want("comments")
      ? db().select().from(C).where(and(eq(C.entityType, e.type), eq(C.entityId, e.id), isNull(C.parentId), lt_(C.createdAt))).orderBy(desc(C.createdAt)).limit(limit + 1)
      : [],
    want("changes") || want("auto")
      ? db().select().from(L).where(and(
        eq(L.entityType, e.type), eq(L.entityId, e.id), notInArray(L.action, [...HIDDEN_ACTIONS]), lt_(L.createdAt),
        filter === "changes" ? notInArray(L.actorKind, [...AUTO_ACTORS]) : filter === "auto" ? inArray(L.actorKind, [...AUTO_ACTORS]) : undefined,
      )).orderBy(desc(L.createdAt), desc(L.id)).limit(limit + 1)
      : [],
    want("files")
      ? db().select({ att: A, asset: S }).from(A).innerJoin(S, eq(S.id, A.assetId))
        .where(and(eq(A.entityType, e.type), eq(A.entityId, e.id), isNull(A.commentId), isNull(A.deletedAt), isNull(S.deletedAt), lt_(A.createdAt)))
        .orderBy(desc(A.createdAt)).limit(limit + 1)
      : [],
    want("client") && contactId
      ? db().select({ m: M, channel: V.channel, conversationId: V.id }).from(M).innerJoin(V, eq(V.id, M.conversationId))
        .where(and(eq(V.contactId, contactId), lt_(M.createdAt))).orderBy(desc(M.createdAt)).limit(limit + 1)
      : [],
    want("changes") && histWhere
      ? db().select().from(H).where(and(histWhere, seeMoney ? undefined : and(notInArray(H.kind, ["payment", "quote"]), sql`${H.text} not like '%€%'`), before ? lt(H.createdAt, before) : undefined))
        .orderBy(desc(H.createdAt)).limit(limit + 1)
      : [],
  ]);

  // Replies of the comments on this page (one level), oldest first.
  const replies = comments.length
    ? await db().select().from(C).where(inArray(C.parentId, comments.map((c) => c.id))).orderBy(C.createdAt)
    : [];
  const allComments = [...comments, ...replies];
  const userIds = new Set<string>();
  for (const c of allComments) { if (c.authorId) userIds.add(c.authorId); c.mentions.forEach((m) => userIds.add(m)); c.seenBy.forEach((m) => userIds.add(m)); }
  for (const l of audits) {
    if (l.actorId) userIds.add(l.actorId);
    for (const [k, v] of Object.entries(l.changes ?? {})) {
      if (def.fields[k]?.kind === "user" && Array.isArray(v)) v.forEach((x) => typeof x === "string" && userIds.add(x));
    }
  }
  for (const f of files) if (f.att.createdBy) userIds.add(f.att.createdBy);
  for (const m of msgs) if (m.m.authorId) userIds.add(m.m.authorId);
  const users = await usersByIds([...userIds]);
  const uname = (id: string | null | undefined) => (id ? users.get(id) ?? "Сотрудник" : "Система");

  let clientName = "Клиент";
  if (msgs.length && contactId) {
    const [ct] = await db().select({ name: schema.contacts.name, phone: schema.contacts.phone }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
    clientName = ct?.name || ct?.phone || "Клиент";
  }

  const commentFiles = await attachmentsByComment(session, allComments.map((c) => c.id), row, e.type);
  const refCache = new Map<string, CommentItem["refs"][number] | null>();
  async function refsOf(list: { type: string; id: string }[]) {
    const out: CommentItem["refs"] = [];
    for (const r of list) {
      const k = `${r.type}:${r.id}`;
      if (!refCache.has(k)) {
        const ref = isEntityType(r.type) ? await entityRef(r.type, r.id).catch(() => null) : null;
        refCache.set(k, ref ? { type: ref.type, id: ref.id, label: ref.label, title: ref.title, href: ref.href } : null);
      }
      const v = refCache.get(k);
      if (v) out.push(v);
    }
    return out;
  }
  const replyCount = new Map<string, number>();
  for (const r of replies) if (!r.deletedAt) replyCount.set(r.parentId!, (replyCount.get(r.parentId!) ?? 0) + 1);

  async function toComment(c: typeof comments[number]): Promise<CommentItem> {
    const mine = c.authorId === session.userId;
    const deleted = Boolean(c.deletedAt);
    return {
      kind: "comment", id: c.id, at: c.createdAt.toISOString(),
      actor: { kind: c.authorKind === "agent" ? "agent" : c.authorKind === "system" ? "system" : "user", id: c.authorId, name: c.authorKind === "user" ? uname(c.authorId) : c.authorKind === "agent" ? "ИИ" : "Система" },
      parentId: c.parentId, body: deleted ? "" : c.body, deleted, editedAt: c.editedAt?.toISOString() ?? null,
      mentions: c.mentions.map((id) => ({ id, name: uname(id) })),
      refs: deleted ? [] : await refsOf(c.entityRefs ?? []),
      seenBy: c.seenBy.map((id) => ({ id, name: uname(id) })),
      seenByMe: c.seenBy.includes(session.userId), mine,
      attachments: deleted ? [] : commentFiles.get(c.id) ?? [],
      replies: [],
      canEdit: mine && !deleted && now.getTime() - c.createdAt.getTime() <= COMMENT_EDIT_MS,
      canDelete: !deleted && ((mine && !replyCount.get(c.id)) || session.role === "owner"),
    };
  }

  const items: ActivityItem[] = [];
  for (const c of comments) {
    const item = await toComment(c);
    for (const r of replies.filter((x) => x.parentId === c.id)) item.replies.push(await toComment(r));
    items.push(item);
  }
  for (const l of audits) {
    const raw = visibleChanges(l.changes as Record<string, unknown> | null);
    // An update that only touched money is hidden entirely from people without finance access.
    if (!seeMoney && l.action === "update" && Object.keys(l.changes ?? {}).length && !Object.keys(raw).length) continue;
    const changes = formatChanges(raw as typeof l.changes, def.fields, users, e.type);
    const auto = (AUTO_ACTORS as readonly string[]).includes(l.actorKind);
    const actor = { kind: l.actorKind as ActivityItem["actor"]["kind"], id: l.actorId, name: l.actorKind === "user" ? uname(l.actorId) : l.actorKind === "agent" ? "ИИ" : l.actorKind === "automation" ? "Автопилот" : l.actorKind === "integration" ? "Интеграция" : l.actorKind === "client_link" ? "Клиент по ссылке" : "Система" };
    if (!auto && l.actorKind !== "user") {
      // Без человека: безличная фраза («Изменено «Срок»», «Согласие на рассылки WhatsApp: дано»), без «Система изменил(а)».
      items.push({ kind: "change", id: `a${l.id}`, at: l.createdAt.toISOString(), actor, action: "note", summary: impersonalSummary(l.action, def.label, changes), changes: l.action === "create" ? [] : changes, folded: 1 });
      continue;
    }
    if (auto) {
      items.push({ kind: l.actorKind === "agent" ? "ai" : "automation", id: `a${l.id}`, at: l.createdAt.toISOString(), actor, text: `${changeSummary(l.action, def.label, changes)}${changes.length ? `: ${changes.map((x) => `${x.label} ${x.from} → ${x.to}`).join("; ")}` : ""}` });
    } else {
      items.push({ kind: "change", id: `a${l.id}`, at: l.createdAt.toISOString(), actor, action: l.action, summary: changeSummary(l.action, def.label, changes), changes, folded: 1 });
    }
  }
  for (const f of files) {
    items.push({ kind: "attachment", id: `f${f.att.id}`, at: f.att.createdAt.toISOString(), actor: { kind: "user", id: f.att.createdBy, name: uname(f.att.createdBy) }, attachment: toDTO(session, f.att, f.asset, users, row, e.type) });
  }
  for (const m of msgs) {
    const inbound = m.m.direction === "in";
    items.push({
      kind: "client_message", id: `m${m.m.id}`, at: m.m.createdAt.toISOString(),
      actor: inbound ? { kind: "client", id: contactId, name: clientName } : { kind: m.m.authorId ? "user" : "system", id: m.m.authorId, name: m.m.authorId ? uname(m.m.authorId) : "Отправлено" },
      text: m.m.text || (m.m.attachments.length ? "📎 Вложение" : ""), channel: CHANNEL_LABEL[m.channel] ?? m.channel,
      direction: inbound ? "in" : "out", conversationId: m.conversationId, href: `/inbox/${m.conversationId}`,
    });
  }

  for (const h of hist) {
    const person = h.actor && h.actor !== "system" ? h.actor : "";
    items.push({ kind: "change", id: `h${h.id}`, at: h.createdAt.toISOString(), actor: { kind: person ? "user" : "system", id: null, name: person }, action: "note", summary: h.text, changes: [], folded: 1 });
  }

  items.sort((a, b) => b.at.localeCompare(a.at));
  let take = Math.min(limit, items.length);
  // Keep items of the same millisecond together, so the cursor never splits them.
  while (take > 0 && take < items.length && items[take].at === items[take - 1].at) take++;
  const page = items.slice(0, take);
  const more = items.length > take || comments.length > limit || audits.length > limit || files.length > limit || msgs.length > limit || hist.length > limit;

  return {
    items: foldChanges(page),
    nextCursor: more && page.length ? page[page.length - 1].at : null,
    has: await has(session, e, contactId, histWhere),
    canComment: canOnEntity(session, "comment.create", e.type, row),
  };
}

/** Fold consecutive changes by the same person within 5 minutes (input newest first). Pure; unit tested. */
export function foldChanges(items: ActivityItem[]): ActivityItem[] {
  const out: ActivityItem[] = [];
  for (const it of items) {
    const prev = out[out.length - 1];
    if (it.kind === "change" && prev?.kind === "change" && it.action === "update" && prev.action === "update"
      && prev.actor.kind === it.actor.kind && prev.actor.id === it.actor.id
      && Date.parse(prev.at) - Date.parse(it.at) <= FOLD_MS) {
      // `prev` is newer: keep its «to», take the older «from» for the same field.
      const byField = new Map<string, FieldChange>(prev.changes.map((c) => [c.field, c]));
      for (const c of it.changes) {
        const cur = byField.get(c.field);
        byField.set(c.field, cur ? { ...cur, from: c.from } : c);
      }
      const changes = [...byField.values()].filter((c) => c.from !== c.to);
      const merged: ChangeItem = { ...prev, changes, folded: prev.folded + it.folded, summary: changeSummary("update", "", changes) };
      out[out.length - 1] = merged;
      continue;
    }
    if (it.kind === "attachment" && prev?.kind === "attachment" && prev.actor.id === it.actor.id && Date.parse(prev.at) - Date.parse(it.at) <= FOLD_MS) {
      out[out.length - 1] = { ...prev, more: [...(prev.more ?? []), it.attachment] };
      continue;
    }
    out.push(it);
  }
  return out;
}

/**
 * Строки истории клиента (`activities`) для ленты объекта: сделка — её события, заказ — его события и оплаты,
 * клиент — вся история. Сообщения не берутся: они идут отдельным видом («Клиент»).
 */
function historyWhere(type: string, id: string, contactId: string | null): SQL | null {
  const H = schema.activities;
  if (!contactId) return null;
  const base = and(eq(H.contactId, contactId), ne(H.kind, "message"));
  if (type === "contact") return base ?? null;
  if (type === "deal") return and(base, eq(H.ref, `deal:${id}`)) ?? null;
  if (type === "order") return and(base, or(eq(H.ref, `order:${id}`), sql`${H.ref} in (select 'payment:' || p.id::text from payments p where p.order_id = ${id})`)) ?? null;
  return null;
}

async function has(_session: Session, e: EntityKey, contactId: string | null, histWhere: SQL | null = null): Promise<ActivityPage["has"]> {
  const C = schema.comments, L = schema.auditLog, A = schema.attachments;
  const one = async (q: Promise<unknown[]>) => (await q).length > 0;
  const [comments, changesAudit, auto, files, client, hist] = await Promise.all([
    one(db().select({ x: sql`1` }).from(C).where(and(eq(C.entityType, e.type), eq(C.entityId, e.id))).limit(1)),
    one(db().select({ x: sql`1` }).from(L).where(and(eq(L.entityType, e.type), eq(L.entityId, e.id), notInArray(L.actorKind, [...AUTO_ACTORS]), notInArray(L.action, [...HIDDEN_ACTIONS]))).limit(1)),
    one(db().select({ x: sql`1` }).from(L).where(and(eq(L.entityType, e.type), eq(L.entityId, e.id), inArray(L.actorKind, [...AUTO_ACTORS]))).limit(1)),
    one(db().select({ x: sql`1` }).from(A).where(and(eq(A.entityType, e.type), eq(A.entityId, e.id), isNull(A.deletedAt))).limit(1)),
    contactId
      ? one(db().select({ x: sql`1` }).from(schema.messages).innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId)).where(eq(schema.conversations.contactId, contactId)).limit(1))
      : Promise.resolve(false),
    histWhere ? one(db().select({ x: sql`1` }).from(schema.activities).where(histWhere).limit(1)) : Promise.resolve(false),
  ]);
  return { comments, changes: changesAudit || hist, auto, files, client };
}

/** Plain history (GET /api/entities/:type/:id/history): audit rows only, formatted. */
export async function entityHistory(session: Session, e: EntityKey, opts: { cursor?: string | null } = {}) {
  const page = await activityFeed(session, e, { filter: "changes", cursor: opts.cursor });
  return { items: page.items, nextCursor: page.nextCursor };
}
