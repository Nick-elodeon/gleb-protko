/**
 * Web push of personal notifications (0058). Hooked into the generic delivery path (`notify/index.ts` → `deliver`, and `telegram.deliverMany`):
 * any notification with a push-eligible kind for a user with a subscription becomes one push.
 *
 * The body NEVER carries the text of a client's message (Polar: nothing about health, ever). The title is a fixed phrase with the business
 * («Новое сообщение · Polar»), the body is the client's name only; a click opens the conversation. Quiet hours (Europe/Riga) and the
 * notify mode of the person are respected; a dead subscription (404/410) is deleted.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { t } from "@/i18n";
import { withLocale } from "@/i18n/server";
import { normalizeLocale, type Locale } from "@/i18n/core";
import { notificationHref, inQuietHours } from "../notify/telegram";
import { sendPush, type PushTarget } from "./webpush";

/** Kinds that go to the phone. `new_message`, `conversation_assigned`, `lead` are written by the inbox; `lead_unrouted` already exists. */
export const PUSH_KINDS = ["new_message", "conversation_assigned", "lead", "lead_unrouted", "ai_reply"] as const;
const ASSIGN_KINDS = new Set<string>(["conversation_assigned", "assigned", "lead_unrouted"]);
export const isPushKind = (k: string) => (PUSH_KINDS as readonly string[]).includes(k);

const BRAND: Record<Business, string> = { homestory: "HomeStory", polar: "Polar" };

export type PushPayload = { title: string; body: string; url: string; tag: string; kind: string };

/** What the phone shows. Pure: no message text, only the business and the client's name. */
export function buildPayload(p: { kind: string; locale: Locale; business: Business | null; clientName: string; url: string; id: string }): PushPayload {
  const brand = p.business ? BRAND[p.business] : "Gleb Protko";
  const title = withLocale(p.locale, () => (p.kind === "new_message" ? t("push.title.newMessage", { brand })
    : p.kind === "conversation_assigned" ? t("push.title.assigned", { brand })
    : p.kind === "ai_reply" ? t("push.title.aiReply", { brand })
    : t("push.title.lead", { brand })));
  return { title, body: p.clientName.trim().slice(0, 60), url: p.url, tag: `n:${p.id}`, kind: p.kind };
}

export type PushDecision = "send" | "quiet" | "mode" | "kind";
export function pushDecision(u: { notifyMode: string; quietHours: { from: string; to: string } | null }, kind: string, now: Date): PushDecision {
  if (!isPushKind(kind)) return "kind";
  if (inQuietHours(u.quietHours, now)) return "quiet";
  if (u.notifyMode === "hourly") return "mode";
  if (u.notifyMode === "important" && !ASSIGN_KINDS.has(kind)) return "mode";
  return "send";
}

export type PushDelivery = "sent" | "already" | "skipped" | "no_subscription" | "missing" | "error";

export async function deliverPush(notificationId: string, now = new Date()): Promise<PushDelivery> {
  const n = schema.notifications;
  const [row] = await db().select({ n, u: schema.users }).from(n).innerJoin(schema.users, eq(schema.users.id, n.userId)).where(eq(n.id, notificationId));
  if (!row) return "missing";
  if (!isPushKind(row.n.kind)) return "skipped";
  if (row.n.pushedAt) return "already";
  if (row.n.resolvedAt || !row.u.active) return "skipped";
  if (pushDecision(row.u, row.n.kind, now) !== "send") return "skipped";
  const subs = await db().select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, row.u.id));
  if (!subs.length) return "no_subscription";
  const [claimed] = await db().update(n).set({ pushedAt: now }).where(and(eq(n.id, notificationId), isNull(n.pushedAt))).returning({ id: n.id });
  if (!claimed) return "already";
  // client and business come from the conversation / deal the notification points at; no message text is read
  let business: Business | null = null, clientName = "";
  if (row.n.entityType === "conversation" && row.n.entityId) {
    const [c] = await db().select({ business: schema.conversations.business, name: schema.contacts.name }).from(schema.conversations)
      .innerJoin(schema.contacts, eq(schema.contacts.id, schema.conversations.contactId)).where(eq(schema.conversations.id, row.n.entityId)).catch(() => []);
    if (c) { business = c.business; clientName = c.name; }
  } else if (row.n.entityType === "deal" && row.n.entityId) {
    const [d] = await db().select({ business: schema.deals.business, name: schema.contacts.name }).from(schema.deals)
      .innerJoin(schema.contacts, eq(schema.contacts.id, schema.deals.contactId)).where(eq(schema.deals.id, row.n.entityId)).catch(() => []);
    if (d) { business = d.business; clientName = d.name; }
  }
  const payload = buildPayload({ kind: row.n.kind, locale: normalizeLocale(row.u.locale), business, clientName, url: notificationHref(row.n), id: row.n.id });
  let any = false;
  for (const s of subs) {
    try {
      const r = await sendPush(s as PushTarget, payload);
      if (r.gone) await db().delete(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, s.id));
      else if (r.ok) { any = true; await db().update(schema.pushSubscriptions).set({ lastOkAt: now, failCount: 0 }).where(eq(schema.pushSubscriptions.id, s.id)); }
      else await db().update(schema.pushSubscriptions).set({ failCount: sql`${schema.pushSubscriptions.failCount} + 1` }).where(eq(schema.pushSubscriptions.id, s.id));
    } catch { await db().update(schema.pushSubscriptions).set({ failCount: sql`${schema.pushSubscriptions.failCount} + 1` }).where(eq(schema.pushSubscriptions.id, s.id)); }
  }
  if (!any) await db().update(n).set({ pushedAt: null }).where(eq(n.id, notificationId));
  return any ? "sent" : "error";
}

// ------------------------------------------------------------------ subscriptions

export type SubscribeInput = { endpoint: string; keys: { p256dh: string; auth: string }; userAgent?: string };

export function validEndpoint(e: string): boolean {
  try { const u = new URL(e); return u.protocol === "https:" && u.hostname.includes("."); } catch { return false; }
}

/** One endpoint belongs to one person: a second sign-in on the same phone moves it. Returns true when the subscription is new. */
export async function saveSubscription(userId: string, i: SubscribeInput): Promise<boolean> {
  const t = schema.pushSubscriptions;
  const [prev] = await db().select({ id: t.id }).from(t).where(eq(t.endpoint, i.endpoint));
  await db().insert(t).values({ userId, endpoint: i.endpoint, p256dh: i.keys.p256dh, auth: i.keys.auth, userAgent: (i.userAgent ?? "").slice(0, 200) })
    .onConflictDoUpdate({ target: t.endpoint, set: { userId, p256dh: i.keys.p256dh, auth: i.keys.auth, userAgent: (i.userAgent ?? "").slice(0, 200), failCount: 0 } });
  return !prev;
}
export async function removeSubscription(userId: string, endpoint: string): Promise<void> {
  const t = schema.pushSubscriptions;
  await db().delete(t).where(and(eq(t.userId, userId), eq(t.endpoint, endpoint)));
}
export async function subscriptionCount(userId: string): Promise<number> {
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, userId));
  return r?.n ?? 0;
}

/** «Уведомления включены»: the first push after the phone subscribed. Title only, nothing about clients. */
export async function sendWelcome(userId: string, locale: Locale): Promise<void> {
  const subs = await db().select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, userId));
  for (const s of subs) await sendPush(s as PushTarget, { ...withLocale(locale, () => ({ title: t("push.welcome.title"), body: t("push.welcome.body") })), url: "/inbox", tag: "welcome", kind: "welcome" }, { ttl: 300 }).catch(() => undefined);
}

/** Housekeeping: subscriptions that failed 10 times in a row are dropped. */
export async function pruneSubscriptions(): Promise<void> {
  await db().delete(schema.pushSubscriptions).where(sql`${schema.pushSubscriptions.failCount} >= 10`);
}
