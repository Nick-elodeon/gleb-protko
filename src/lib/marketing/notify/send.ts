/**
 * Sending of the marketing notifications (M1-10). Everything goes through notify() + deliverMany(), so quiet hours, modes, the hourly digest
 * and the self-notification rule are the same as for every other notification.
 *   - recipients: active users of the business with `ads.read`, whose Profile has the type switched on (critical types: always);
 *   - dedupe: exact `dedupeKey` (unique per user) and «одно сообщение на кампанию за 30 минут» (`CAMPAIGN_WINDOW_MS`);
 *   - callbacks: `mk_seen`, `mk_snooze`; a button pressed after the matter is closed answers «Уже сделано: …».
 */
import { and, eq, gt, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business, NotificationKind, User } from "../../db/schema";
import { withTx } from "../../mutate";
import { notify } from "../../notify";
import { deliverMany } from "../../notify/telegram";
import { sessionFromUser, type Session } from "../../auth";
import { can } from "../../auth/can";
import { ymd } from "../../time";
import { isMktKind, prefEnabled } from "./catalog";
import * as T from "./templates";

export const CAMPAIGN_WINDOW_MS = 30 * 60_000;
export const MORNING_LIMIT = 3;

/** Active users of the business who may see marketing numbers. */
export async function recipientsFor(business: Business | null, kind: NotificationKind, need: "ads.read" | "marketing.assistant.chat" = "ads.read"): Promise<User[]> {
  const rows = await db().select().from(schema.users).where(eq(schema.users.active, true));
  const out: User[] = [];
  for (const u of rows) {
    if (business && !(u.businesses as Business[]).includes(business)) continue;
    const s = await sessionFromUser(u);
    if (!can(s, need, business ? { business } : undefined)) continue;
    // M0-9 / M1 review: a matter without a business (unassigned spend, a shared connection) is the owner's only
    if (!business && !can(s, "marketing.view_all")) continue;
    if (!(await prefEnabled(u.id, kind))) continue;
    out.push(u);
  }
  return out;
}

export type SendInput = T.Rendered & {
  business: Business | null;
  /** Campaign (or any object) the message is about: one message per 30 minutes per object and user. */
  campaignKey?: string;
  dedupeKey?: string;
  entity?: { type: string; id: string };
  to?: User[];
  now?: Date;
};
export type SendResult = { created: string[]; skipped: { userId: string; why: "dedupe" | "recent" | "pref" }[] };

async function recent(userId: string, campaignKey: string, now: Date): Promise<boolean> {
  const n = schema.notifications;
  const rows = await db().select({ id: n.id }).from(n).where(and(eq(n.userId, userId), like(n.kind, "mkt_%"), eq(n.entityId, campaignKey), gt(n.createdAt, new Date(now.getTime() - CAMPAIGN_WINDOW_MS)))).limit(1);
  return rows.length > 0;
}

export async function sendMarketing(m: SendInput): Promise<SendResult> {
  const now = m.now ?? new Date();
  const users = m.to ?? (await recipientsFor(m.business, m.kind));
  const created: string[] = []; const skipped: SendResult["skipped"] = [];
  for (const u of users) {
    if (!(await prefEnabled(u.id, m.kind))) { skipped.push({ userId: u.id, why: "pref" }); continue; }
    if (m.campaignKey && (await recent(u.id, m.campaignKey, now))) { skipped.push({ userId: u.id, why: "recent" }); continue; }
    const entity = m.entity ?? (m.campaignKey ? { type: "marketing_object", id: m.campaignKey } : undefined);
    const ids = await withTx((tx) => notify(tx, { to: u.id, kind: m.kind, entity, title: m.title, body: m.body, actorId: "system", actions: T.stepUp(m.actions), dedupeKey: m.dedupeKey ?? null }));
    if (!ids.length) { skipped.push({ userId: u.id, why: "dedupe" }); continue; }
    // the notification belongs to the moment of the event (the 30-minute window and quiet hours count from it)
    if (m.now) await db().update(schema.notifications).set({ createdAt: now }).where(inArray(schema.notifications.id, ids));
    created.push(...ids);
  }
  await deliverMany(created);
  return { created, skipped };
}

/** Type 4. Called by the daily rule right after the engine: one message per user and day, at most three cards, only what this user may see. */
export async function sendDailyRecommendations(business: Business, now = new Date()): Promise<SendResult> {
  const { listCards } = await import("../cards/store");
  const day = ymd(now);
  // Everyone who sees cards (the SMM too): `listCards` below hides money cards and money facts from those without `ads.read`.
  const users = await recipientsFor(business, "mkt_recommend", "marketing.assistant.chat");
  const out: SendResult = { created: [], skipped: [] };
  for (const u of users) {
    const s = await sessionFromUser(u);
    const cards = await listCards(s, [business], { statuses: ["active"], limit: 50, now });
    const r = T.recommendations(business, cards.map((c) => ({ title: c.title, objectName: c.objectName, urgent: c.urgency === "urgent", effect: c.effect })), { total: cards.length });
    if (!r) continue;
    const first = cards[0];
    const res = await sendMarketing({ ...r, business, to: [u], dedupeKey: `mkt:rec:${business}:${day}`, entity: { type: "marketing_card", id: first.id }, now });
    out.created.push(...res.created); out.skipped.push(...res.skipped);
  }
  return out;
}

/** Type 6 for a Meta token (and any other connection): once per day per connection. */
export async function sendConnectionFailure(o: { business: Business | null; platform: string; problem: T.ConnectionProblem; daysLeft?: number; now?: Date }): Promise<SendResult> {
  const now = o.now ?? new Date();
  const r = T.connection(o.business, o.platform, o.problem, { daysLeft: o.daysLeft });
  const users = o.business ? await recipientsFor(o.business, "mkt_connection") : (await db().select().from(schema.users).where(and(eq(schema.users.active, true), eq(schema.users.role, "owner"))));
  return sendMarketing({ ...r, business: o.business, to: users, dedupeKey: `mkt:conn:${o.platform}:${o.problem}:${o.business ?? "all"}:${ymd(now)}`, now });
}

/** Days before expiry at which the token warning is sent (the plan: 6 days, then every day to the end). */
export const TOKEN_WARN_DAYS = 6;
/** Daily safety net next to `checkMetaCredential`: the stored Meta token (`integration_credentials.expires_at`) runs out within `TOKEN_WARN_DAYS`. Same dedupe key, so no second message. */
export async function checkTokenExpiry(now = new Date()): Promise<number> {
  const C = schema.integrationCredentials;
  const rows = await db().select().from(C).where(and(eq(C.provider, "meta_ads"), eq(C.status, "active"), sql`${C.expiresAt} is not null`));
  let sent = 0;
  for (const a of rows) {
    if (!a.expiresAt) continue;
    const left = Math.ceil((a.expiresAt.getTime() - now.getTime()) / 86_400_000);
    if (left > TOKEN_WARN_DAYS) continue;
    const r = await sendConnectionFailure({ business: a.business, platform: "Meta", problem: "token_expiring", daysLeft: Math.max(0, left), now });
    sent += r.created.length;
  }
  return sent;
}

// ------------------------------------------------------------------ callbacks

export type MktActionResult = { text: string; clear?: boolean };
export type MktActionHandler = (ctx: { notification: typeof schema.notifications.$inferSelect; session: Session; user: User }) => Promise<MktActionResult>;
const registry = new Map<string, MktActionHandler>();
/** The pool lane (type 8) registers its own buttons here: `registerMktAction("mkt_pool_bot", "attach", handler)`. */
export function registerMktAction(kind: NotificationKind, action: string, h: MktActionHandler) { registry.set(`${kind}:${action}`, h); }

const STATUS_TEXT: Record<string, string> = { snoozed: "отложено", dismissed: "закрыто", expired: "устарело", executed: "выполнено", prepared: "подготовлено", queued: "в очереди" };

/** What stands behind the notification now. Returns a «Уже сделано: …» line when the matter is closed. */
export async function staleReason(n: typeof schema.notifications.$inferSelect): Promise<string | null> {
  if (n.resolvedAt) return "Уже сделано: вы уже отметили это.";
  if (n.entityType === "marketing_card" && n.entityId) {
    const [c] = await db().select().from(schema.marketingCards).where(eq(schema.marketingCards.id, n.entityId));
    if (!c) return "Уже сделано: карточка больше не актуальна.";
    if (c.status !== "active") return `Уже сделано: ${STATUS_TEXT[c.status] ?? c.status}.`;
    if (c.expiresAt.getTime() < Date.now()) return "Уже сделано: карточка устарела.";
  }
  // M4: a protection alert that a person already handled (ignored, labelled, kept paused) answers «Уже сделано»
  if (n.entityType === "ads_alert" && n.entityId) {
    const [a] = await db().select({ status: schema.adsAlerts.status }).from(schema.adsAlerts).where(eq(schema.adsAlerts.id, n.entityId));
    if (!a) return "Уже сделано: тревога больше не актуальна.";
    if (a.status !== "open") return `Уже сделано: ${a.status === "ignored" ? "игнорируем" : a.status === "true_positive" ? "отмечено как верное" : a.status === "false_positive" ? "отмечено как ложное" : "решено"}.`;
  }
  return null;
}

export async function runMktAction(user: User, notificationId: string, action: string): Promise<MktActionResult> {
  const [n] = await db().select().from(schema.notifications).where(and(eq(schema.notifications.id, notificationId), eq(schema.notifications.userId, user.id)));
  if (!n || !isMktKind(n.kind)) return { text: "Уведомление не найдено." };
  if (T.DANGEROUS_ACTIONS.includes(action as never)) return { text: "Это действие делается в панели: нужно подтверждение." };
  const stale = await staleReason(n);
  if (stale) return { text: stale, clear: true };
  const session = await sessionFromUser(user);
  // M4: the protection's buttons are registered by its module (loaded lazily: it imports this file)
  if (action.startsWith("mk_pr_")) await import("../../ads/protect/notify");
  const custom = registry.get(`${n.kind}:${action}`);
  if (custom) return custom({ notification: n, session, user });
  if (action === T.MK_SEEN) {
    await db().update(schema.notifications).set({ resolvedAt: new Date(), readAt: new Date() }).where(eq(schema.notifications.id, n.id));
    return { text: "Отмечено", clear: true };
  }
  if (action === T.MK_SNOOZE && n.entityType === "marketing_card" && n.entityId) {
    const { snoozeCard } = await import("../cards/store");
    await snoozeCard(session, n.entityId);
    await db().update(schema.notifications).set({ resolvedAt: new Date(), readAt: new Date() }).where(eq(schema.notifications.id, n.id));
    return { text: "Отложено на 3 дня", clear: true };
  }
  return { text: "Откройте в кабинете." };
}
