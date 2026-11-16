/**
 * Consumers of package E (engine `defineConsumer`, no autopilot level: they only notify people and keep deliveries in sync).
 *   post.approved             → safety net: the post has its deliveries (they are normally created in `approvePost`)
 *   delivery.status_changed   → failed → in-app notification; unknown → alert with Telegram (the person must reconcile)
 *   social.connection_changed → broken → alert (reconnect), expiring → in-app
 * Notification texts come from delivery rows that were already scrubbed by `redact`.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import { defineConsumer, ownerIds } from "../../engine/consumers";
import type { EventRow } from "../../engine/registry";
import { withTx } from "../../mutate";
import { notify } from "../../notify";
import { alertFailure } from "../../tgpult/alerts";
import { deliveryLabel, ensureDeliveries } from "./deliveries";
import { NETWORK_LABEL, type Network } from "./types";

defineConsumer({
  key: "publish.plan_safety_net",
  on: ["post.approved"],
  run: async (ev: EventRow) => {
    const p = ev.payload as { postId: string; channels: string[]; when: string; format: "feed" | "story" };
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, p.postId));
    if (!post || !["approved", "scheduled"].includes(post.status)) return;
    const live = await db().select({ id: schema.publicationDeliveries.id }).from(schema.publicationDeliveries)
      .where(and(eq(schema.publicationDeliveries.postId, p.postId), sql`${schema.publicationDeliveries.status} <> 'cancelled'`)).limit(1);
    if (!live.length) await ensureDeliveries(p.postId, { channels: p.channels, format: p.format, at: new Date(p.when) });
  },
});

defineConsumer({
  key: "publish.delivery_alert",
  on: ["delivery.status_changed"],
  run: async (ev: EventRow) => {
    const p = ev.payload as { deliveryId: string; postId: string; to: string };
    if (p.to !== "failed" && p.to !== "unknown") return;
    const [d] = await db().select().from(schema.publicationDeliveries).where(eq(schema.publicationDeliveries.id, p.deliveryId));
    if (!d || d.errorCode === "cancelled" || d.errorCode === "connection_revoked") return;
    const [post] = await db().select({ createdBy: schema.posts.createdBy }).from(schema.posts).where(eq(schema.posts.id, p.postId));
    const entity = { type: "publication_delivery", id: d.id };
    if (p.to === "unknown") {
      // The dangerous one: it may be live. Owner gets it in «Решения» and in Telegram, with the question «опубликовано или нет?».
      await alertFailure({
        title: `Итог публикации неизвестен: ${deliveryLabel(d)}`, body: "Сеть не подтвердила результат. Проверьте аккаунт и ответьте в панели: опубликовано или нет. Повтора не будет, пока вы не решите.",
        entity, dedupeKey: `delivery:${d.id}:unknown`,
      });
      return;
    }
    const to = [...new Set([...(await ownerIds()), ...(post?.createdBy ? [post.createdBy] : [])])];
    await withTx((tx) => notify(tx, {
      to, kind: "run_failed", entity, actorId: null, title: `Не опубликовано: ${deliveryLabel(d)}`, body: (d.error ?? "").slice(0, 300),
      actions: [{ key: "open", label: "Открыть" }], dedupeKey: `delivery:${d.id}:failed:${d.attempts}`,
    }));
  },
});

defineConsumer({
  key: "publish.connection_alert",
  on: ["social.connection_changed"],
  run: async (ev: EventRow) => {
    const p = ev.payload as { connectionId: string; channel: string; status: string };
    if (p.status !== "broken" && p.status !== "expiring") return;
    const [c] = await db().select().from(schema.socialConnections).where(eq(schema.socialConnections.id, p.connectionId));
    if (!c || c.status !== "active") return;
    const name = `${NETWORK_LABEL[c.channel as Network] ?? c.channel}${c.username ? ` @${c.username}` : ""}`;
    const day = new Date().toISOString().slice(0, 10);
    if (p.status === "broken") {
      await alertFailure({ title: `Нужно переподключить: ${name}`, body: "Токен недействителен или истёк. Публикации этого аккаунта пойдут в ручную выгрузку, пока вы не подключите его заново.", entity: { type: "social_connection", id: c.id }, dedupeKey: `connection:${c.id}:broken:${day}` });
      return;
    }
    const owners = await ownerIds();
    await withTx((tx) => notify(tx, {
      to: owners, kind: "watcher_update", entity: { type: "social_connection", id: c.id }, actorId: null,
      title: `Скоро истечёт подключение: ${name}`, body: "Переподключите аккаунт заранее, чтобы публикации не остановились.", actions: [{ key: "open", label: "Открыть" }], dedupeKey: `connection:${c.id}:expiring:${day}`,
    }));
  },
});
