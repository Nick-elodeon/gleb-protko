/**
 * Failures of automation reach the owner in Telegram with [Сделать вручную] [Открыть]: `alertFailure` writes a personal
 * notification (kind `run_failed`, which also feeds «Решения») and delivers it through the 1C transport.
 * «Сделать вручную» = the owner takes the thing over: the alert is resolved (audited) and a link to the object is sent.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import type { User } from "../db/schema";
import { canOnEntity, entityRef, isEntityType, loadEntity } from "../entities";
import { mutate, userActor, withTx } from "../mutate";
import { notify } from "../notify";
import { deliverMany } from "../notify/telegram";
import { answer, clearKeyboard, esc, linkLine, row, say, urlButton } from "./io";
import type { TgCallback } from "./types";

export type FailureAlert = {
  title: string;
  body?: string;
  entity?: { type: string; id: string } | null;
  /** Default: every active owner. */
  to?: string[];
  /** Same key → one alert (a retrying run does not spam). */
  dedupeKey: string;
};

export async function alertFailure(a: FailureAlert): Promise<string[]> {
  const to = a.to ?? (await db().select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true)))).map((r) => r.id);
  if (!to.length) return [];
  const ids = await withTx((tx) => notify(tx, {
    to, kind: "run_failed", entity: a.entity ?? null, title: a.title, body: a.body ?? "", actorId: null, dedupeKey: a.dedupeKey,
    actions: [{ key: "manual", label: "Сделать вручную" }, { key: "open", label: "Открыть" }],
  }));
  await deliverMany(ids).catch(() => undefined);
  return ids;
}

/** `n:<notificationId>:manual` */
export async function handleManualTakeover(q: TgCallback, chatId: string, user: User, session: Session, notificationId: string) {
  const n = schema.notifications;
  const [row0] = await db().select().from(n).where(and(eq(n.id, notificationId), eq(n.userId, user.id)));
  if (!row0) return void await answer(q.id, "Сообщение не найдено");
  let path = "/decisions";
  let label = row0.title;
  if (row0.entityType && row0.entityId && isEntityType(row0.entityType)) {
    const ent = await loadEntity(row0.entityType, row0.entityId);
    if (ent && !canOnEntity(session, "entity.read", row0.entityType, ent)) return void await answer(q.id, "Нет доступа к этому объекту. Откройте панель или попросите владельца.");
    const ref = ent ? await entityRef(row0.entityType, row0.entityId) : null;
    if (ref) { path = ref.href; label = `${ref.label}: ${ref.title}`; }
  }
  const claimed = await withTx(async (tx) => {
    const rows = await tx.update(n).set({ resolvedAt: new Date() }).where(and(eq(n.id, notificationId), isNull(n.resolvedAt))).returning({ id: n.id });
    if (rows.length) await mutate(tx, { entityType: "notification", entityId: notificationId, actor: userActor(user.id), changes: { resolvedAt: [null, "manual"] } });
    return rows.length > 0;
  });
  await clearKeyboard(chatId, q.message?.message_id);
  await answer(q.id, claimed ? "Берёте на себя" : "Уже взято");
  if (claimed) await say(chatId, `Сделайте вручную: ${esc(label)}${linkLine(path)}`, [row(urlButton("Открыть", path))]);
}
