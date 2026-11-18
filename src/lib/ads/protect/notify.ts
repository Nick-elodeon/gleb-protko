/**
 * Messages of the protection (M4-6, F.3, `12` §6): who gets what, when.
 *   - «Внимание» (type 1): one silent message per business and Riga day — the digest of open lines; quiet hours hold it back;
 *   - «Тревога» (type 2) and «Автопауза» (type 3): with sound, bypassing quiet hours (`notify.critical_bypass`, on by default only for
 *     these two) — EXCEPT during calibration (critic P0-3): then the alarm is a silent line of the daily digest;
 *   - one message per campaign and 30 minutes (send.ts), a higher level re-notifies once.
 * Telegram buttons answer only safe things (ignore 24 h, label true / false, keep paused); everything that moves money opens the panel.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAlert, Business } from "@/lib/db/schema";
import { ymd } from "@/lib/time";
import { fmtMoney } from "@/lib/money";
import * as T from "@/lib/marketing/notify/templates";
import { registerMktAction, sendMarketing, type SendResult } from "@/lib/marketing/notify/send";
import { getBypass } from "./settings";

const eur = (c: number | null | undefined) => (c == null ? null : fmtMoney(c));

/** Type 1: (re)build the day's digest; the dedupe key makes it ONE message per business and day. */
export async function sendAttentionDigest(business: Business, now: Date): Promise<SendResult> {
  const A = schema.adsAlerts;
  const day = ymd(now);
  const open = await db().select().from(A).where(and(eq(A.business, business), eq(A.status, "open"))).orderBy(A.createdAt);
  const today = open.filter((a) => ymd(a.createdAt) === day && (a.level === "attention" || a.calibrating));
  if (!today.length) return { created: [], skipped: [] };
  const lines = today.map((a) => `${a.calibrating && a.level !== "attention" ? "(калибровка) " : ""}${a.objectName || a.objectExternalId}: ${a.evidence.reasons?.[0] ?? a.signals.find((s) => s.on)?.text ?? "аномалия"}`);
  const r = T.protectAttention(business, lines);
  return sendMarketing({ ...r, business, dedupeKey: `mkt:protect:attn:${business}:${day}`, entity: { type: "ads_alert", id: today[0].id }, now });
}

export async function notifyAlert(a: AdsAlert, now: Date): Promise<SendResult> {
  if (!a.business) {
    // an unassigned campaign: the owner only (P0-2)
    const owners = await db().select().from(schema.users).where(and(eq(schema.users.active, true), eq(schema.users.role, "owner")));
    const quiet = a.level === "attention" || a.calibrating || !(await getBypass()).mkt_alarm;
    const r = T.protectAlarm("polar", alarmFacts(a, quiet));
    return sendMarketing({ ...r, title: r.title.replace(/^[^:]+:/, "Не распределено:"), business: null, to: owners, campaignKey: `${a.platform}:${a.objectExternalId}`, dedupeKey: `mkt:protect:${a.id}:${a.level}`, entity: { type: "ads_alert", id: a.id }, now });
  }
  if (a.level === "attention" || a.calibrating) return sendAttentionDigest(a.business, now);
  const bypass = await getBypass();
  if (a.level === "autopause" && a.outcome === "autopause") {
    const until = a.evidence.reasons ? untilText(a) : "";
    const r = T.protectAutopause(a.business, { platform: a.platform, campaign: a.objectName, until, reason: (a.evidence.reasons ?? []).join("; ") });
    const kind = bypass.mkt_autopause ? r.kind : "mkt_attention";
    return sendMarketing({ ...r, kind, business: a.business, campaignKey: `${a.platform}:${a.objectExternalId}`, dedupeKey: `mkt:protect:${a.id}:autopause`, entity: { type: "ads_alert", id: a.id }, now });
  }
  const r = T.protectAlarm(a.business, alarmFacts(a, !bypass.mkt_alarm));
  return sendMarketing({ ...r, business: a.business, campaignKey: `${a.platform}:${a.objectExternalId}`, dedupeKey: `mkt:protect:${a.id}:${a.level}`, entity: { type: "ads_alert", id: a.id }, now });
}

function alarmFacts(a: AdsAlert, quiet: boolean) {
  return {
    platform: a.platform, campaign: a.objectName || a.objectExternalId, spendWindow: eur(a.evidence.spend6hCents) ?? "—", hours: 6,
    signs: a.signals.filter((s) => s.on).map((s) => s.text), loss: eur(a.lossEstimateCents), quiet,
  };
}
const untilText = (a: AdsAlert) => {
  const at = (a.evidence as { revertAt?: string }).revertAt;
  return at ? new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit" }).format(new Date(at)) : "срока";
};

/** «Пропозиция» без ответа: ONE reminder (F.1 «Предлагать паузу»: the campaign is not paused by silence). */
export async function remindProposals(now: Date, afterMs = 2 * 3_600_000): Promise<number> {
  const A = schema.adsAlerts;
  const rows = await db().select().from(A).where(and(eq(A.status, "open"), eq(A.outcome, "propose")));
  let n = 0;
  for (const a of rows) {
    if (a.reminderAt || !a.approvalId || !a.business || now.getTime() - a.createdAt.getTime() < afterMs) continue;
    const [ap] = await db().select({ status: schema.approvals.status }).from(schema.approvals).where(eq(schema.approvals.id, a.approvalId));
    if (ap?.status !== "pending") continue;
    const r = T.attention(a.business, `Напоминание: по «${a.objectName}» ждёт решение о паузе (защита бюджета). Без ответа кампания продолжит работать.`);
    await sendMarketing({ ...r, href: "/marketing/protect", business: a.business, dedupeKey: `mkt:protect:remind:${a.id}`, entity: { type: "ads_alert", id: a.id }, now });
    await db().update(A).set({ reminderAt: now }).where(eq(A.id, a.id));
    n++;
  }
  return n;
}

// ------------------------------------------------------------------ Telegram buttons (the bot checks the private chat, P0-4)

async function alertOf(entityType: string | null, entityId: string | null): Promise<AdsAlert | null> {
  if (entityType !== "ads_alert" || !entityId) return null;
  const [a] = await db().select().from(schema.adsAlerts).where(eq(schema.adsAlerts.id, entityId));
  return a ?? null;
}
for (const kind of ["mkt_alarm", "mkt_attention", "mkt_autopause"] as const) {
  registerMktAction(kind, T.PR_IGNORE, async ({ notification, session }) => {
    const a = await alertOf(notification.entityType, notification.entityId);
    if (!a) return { text: "Тревога не найдена." };
    const { ignoreAlert } = await import("./actions");
    await ignoreAlert(session, a.id, 24);
    return { text: "Игнорируем 24 ч", clear: true };
  });
  for (const [key, label] of [[T.PR_TRUE, "true"], [T.PR_FALSE, "false"]] as const) {
    registerMktAction(kind, key, async ({ notification, session }) => {
      const a = await alertOf(notification.entityType, notification.entityId);
      if (!a) return { text: "Тревога не найдена." };
      const { labelAlert } = await import("./actions");
      await labelAlert(session, a.id, label);
      return { text: label === "true" ? "Отмечено: верно" : "Отмечено: ложная тревога", clear: true };
    });
  }
  registerMktAction(kind, T.PR_KEEP, async ({ notification, session }) => {
    const a = await alertOf(notification.entityType, notification.entityId);
    if (!a) return { text: "Тревога не найдена." };
    const { keepAutopause } = await import("./actions");
    const r = await keepAutopause(session, a.id);
    return { text: r, clear: true };
  });
}

/** Ids of open alerts of these businesses (for staleness of buttons). */
export async function openAlertIds(businesses: Business[]): Promise<string[]> {
  if (!businesses.length) return [];
  const rows = await db().select({ id: schema.adsAlerts.id }).from(schema.adsAlerts).where(and(inArray(schema.adsAlerts.business, businesses), eq(schema.adsAlerts.status, "open")));
  return rows.map((r) => r.id);
}
