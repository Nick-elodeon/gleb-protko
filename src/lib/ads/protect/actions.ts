/**
 * What the protection and the people do with an alert (M4-4, F.1, F.4):
 *   autopause     mode «Автопауза на N ч» only: the CAMPAIGN (never the account) is paused through the M3 executor with initiator `protect`
 *                 and `revert_at` = N h. The executor refuses when a person's wish is in force («человек > стоп > защита»), the stop
 *                 does not block a pause; limits are the person's limits. The return is M3-11's: only without later actions, with the stop
 *                 off and the same fingerprint, and — like a person's resume — under the business ceiling. «Оставить на паузе»
 *                 (`ads.autopause_confirm`, Telegram allowed) turns it into the person's pause.
 *   proposePause  modes «Предлагать паузу» / alarm: an `ads.pause` «Решение» for N h asked by the system; silence pauses nothing.
 *   pauseFromAlert «Пауза 4 ч» / «Пауза до утра» pressed by the owner / manager: the same «Решение», decided by that person at once
 *                 (a pause is the safe direction; the author rule does not apply because the system asked).
 *   ignore / label / whitelist — journal and accuracy (D-27: thresholds change only by a proposal to the owner).
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAlert, AdsObject, Business } from "@/lib/db/schema";
import type { CanSession } from "@/lib/auth/can";
import { can } from "@/lib/auth/can";
import { NotFound, UserError } from "@/lib/crm/errors";
import { mutate, userActor, withTx, SYSTEM } from "@/lib/mutate";

const A = schema.adsAlerts;
const H = 3_600_000;

async function loadAlert(id: string): Promise<AdsAlert> {
  const [a] = await db().select().from(A).where(eq(A.id, id));
  if (!a) throw new NotFound("Тревога не найдена.");
  return a;
}
function assertMay(s: CanSession, a: AdsAlert) {
  // P0-2: an unassigned campaign is the owner's only
  if (!a.business) { if (s.role !== "owner") throw new UserError("Кампания не привязана к бизнесу: решает только владелец.", 403); return; }
  if (!can(s, "ads.propose", { business: a.business })) throw new UserError("Это решают владелец и менеджер этого бизнеса.", 403);
}
async function audit(by: string | null, a: AdsAlert, changes: Record<string, [unknown, unknown]>) {
  await withTx((tx) => mutate(tx, { entityType: "ads_alert", entityId: a.id, actor: by ? userActor(by) : SYSTEM, changes })).catch(() => undefined);
}
async function objectOf(a: AdsAlert): Promise<AdsObject> {
  const [o] = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, a.platform), eq(schema.adsObjects.externalId, a.objectExternalId), eq(schema.adsObjects.level, "campaign")));
  if (!o || o.removedAt) throw new NotFound("Кампания не найдена в панели.");
  return o;
}

// ------------------------------------------------------------------ automatic

export async function autopause(alert: AdsAlert, obj: AdsObject, hours: number, now: Date): Promise<{ alert: AdsAlert; ok: boolean }> {
  const { systemAction, executeAction } = await import("../actions/executor");
  const revertAt = new Date(now.getTime() + hours * H);
  let r: { status: string; message: string; reason?: string };
  let actionId: string | null = null;
  try {
    const a = await systemAction({ obj, kind: "pause", initiator: "protect", revertAt, origin: `protect:${alert.id}`, now });
    actionId = a.id;
    r = await executeAction(a.id, { now });
  } catch (e) {
    r = { status: "failed", message: (e as Error).message };
    // M4 review: an exception AFTER the request left (worker killed, DB hiccup) must not become a second pause: if the action reached
    // `sent` / `unknown`, the outcome is unknown — the reconciler and a person settle it, nothing is proposed or repeated
    if (actionId) {
      const [row] = await db().select({ status: schema.adsActions.status }).from(schema.adsActions).where(eq(schema.adsActions.id, actionId));
      if (row?.status === "ok") r = { status: "ok", message: "Пауза выполнена." };
      else if (row && ["sent", "unknown"].includes(row.status)) r = { status: "unknown", message: "Неизвестно: проверьте в кабинете" };
    }
  }
  if (r.status === "ok") {
    const ev = { ...alert.evidence, revertAt: revertAt.toISOString() } as AdsAlert["evidence"];
    const [row] = await db().update(A).set({ outcome: "autopause", actionId, evidence: ev, updatedAt: now }).where(eq(A.id, alert.id)).returning();
    await askConfirmation(row, revertAt, now).catch((e) => console.error("[protect] confirm", (e as Error).message));
    await audit(null, row, { outcome: [alert.outcome, "autopause"], actionId: [null, actionId] });
    return { alert: row, ok: true };
  }
  // a person's wish is in force → only tell; anything else (flags, cabinet mode, unknown) → a «Решение» for a person
  const human = /решение человека/i.test(r.message);
  const ev = { ...alert.evidence, exempt: `Автопауза не выполнена: ${r.message}` };
  const quiet = human || r.status === "unknown"; // unknown: nothing is proposed or repeated — a person checks the cabinet
  const [row] = await db().update(A).set({ outcome: quiet ? "notify" : "propose", actionId, evidence: ev, updatedAt: now }).where(eq(A.id, alert.id)).returning();
  if (human || r.status === "unknown") return { alert: row, ok: false };
  return { alert: await proposePause(row, obj, hours, now), ok: false };
}

/** `ads.autopause_confirm`: «Оставить на паузе» until the return (expires at `revert_at`). */
async function askConfirmation(a: AdsAlert, revertAt: Date, now: Date) {
  const { requestApproval } = await import("@/lib/approvals/service");
  const { deliverMany } = await import("@/lib/notify");
  const at = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit" }).format(revertAt);
  const res = await withTx((tx) => requestApproval(tx, {
    kind: "ads.autopause_confirm", entity: { type: "ads_alert", id: a.id }, title: `Автопауза «${a.objectName}»: оставить на паузе?`,
    summary: `Защита поставила кампанию на паузу. Если не подтвердить, в ${at} она включится сама (если по ней ничего не меняли).`,
    payload: { alertId: a.id }, preview: { rows: [["Статус", "Пауза (защита)"], ["Вернётся сама", at]] }, risk: "low", requestedBy: null, business: a.business,
    why: (a.evidence.reasons ?? []).slice(0, 2).join("; "), reversible: true, expiresAt: revertAt, now, notify: false,
  }));
  await db().update(A).set({ approvalId: res.id }).where(eq(A.id, a.id));
  await deliverMany(res.notificationIds);
}

export async function proposePause(alert: AdsAlert, obj: AdsObject, hours: number, now: Date, by: string | null = null): Promise<AdsAlert> {
  const { requestApproval } = await import("@/lib/approvals/service");
  const { deliverMany } = await import("@/lib/notify");
  const { assertActionsEnabled, accountByExternal } = await import("../actions/platform");
  const { mutationGate } = await import("../actions/arming");
  const { planAction } = await import("../actions/model");
    const { requestKeyFor, requestHashOf } = await import("../actions/model-hash");
  const { planInputs } = await import("../actions/context");
  const { previewOf } = await import("../actions/service");
  const { insertAction } = await import("../actions/journal");
  try {
    await assertActionsEnabled(obj.platform);
    const account = await accountByExternal(obj.platform, obj.accountId);
    if (!account) throw new UserError("Кабинет не найден.", 409);
    const gate = await mutationGate(account, obj);
    if (gate.blocked) throw new UserError(gate.blocked, 409);
    const before = { status: obj.status }, after = { status: "PAUSED" };
    const plan = planAction(await planInputs(obj, "pause", before, after, { now, untilHours: hours }));
    if (plan.blockers.length) throw new UserError(plan.blockers.join(" "), 409);
    const preview = previewOf(obj, "pause", before, after, plan, { untilHours: hours });
    const res = await withTx(async (tx) => {
      const ap = await requestApproval(tx, {
        kind: "ads.pause", entity: { type: "ads_object", id: obj.id }, title: `Защита бюджета: пауза «${obj.name.slice(0, 60)}» на ${hours} ч`,
        summary: (preview.rows as [string, string][]).map(([k, v]) => `${k}: ${v}`).join(" · "), payload: { actionKind: "pause", after, untilHours: hours, alertId: alert.id },
        preview, risk: plan.risk, amountCents: null, requestedBy: null, business: obj.business, why: (alert.evidence.reasons ?? []).slice(0, 2).join("; ") + (by ? " (нажато в тревоге)" : ""),
        reversible: true, entityVersion: obj.fingerprint, checks: [{ label: "Свежие данные: объект перечитаем перед отправкой", ok: true }, ...plan.warnings.map((w) => ({ label: w, ok: true }))], now,
      });
      const key = requestKeyFor(`appr:${ap.id}`, "pause", obj.platform, obj.externalId, after);
      const [same] = await tx.select().from(schema.adsActions).where(eq(schema.adsActions.requestKey, key));
      if (!same) await insertAction(tx, {
        business: obj.business, platform: obj.platform, accountId: obj.accountId, kind: "pause", targetLevel: obj.level, targetExternalId: obj.externalId, objectId: obj.id,
        campaignExternalId: obj.campaignExternalId, before, after, fingerprintBefore: obj.fingerprint, requestHash: requestHashOf({ kind: "pause", after, target: obj.externalId }),
        approvalId: ap.id, requestKey: key, initiator: "user", requestedBy: by, status: "queued", revertAt: new Date(now.getTime() + hours * H), isTest: gate.isTest, createdAt: now,
      });
      return ap;
    });
    await deliverMany(res.notificationIds);
    const [row] = await db().update(A).set({ approvalId: res.id, outcome: alert.outcome === "autopause" ? "propose" : alert.outcome === "notify" ? "propose" : alert.outcome, updatedAt: now }).where(eq(A.id, alert.id)).returning();
    return row;
  } catch (e) {
    const ev = { ...alert.evidence, exempt: `Решение о паузе не подготовлено: ${(e as Error).message}` };
    const [row] = await db().update(A).set({ evidence: ev, outcome: "notify", updatedAt: now }).where(eq(A.id, alert.id)).returning();
    return row;
  }
}

/** Hours until 08:00 Riga of the next morning («Пауза до утра»), at least 1. */
export function hoursToMorning(now: Date): number {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", hourCycle: "h23" }).format(now));
  return Math.max(1, h < 8 ? 8 - h : 24 - h + 8);
}

/** «Пауза 4 ч» / «Пауза до утра» from the alert card: prepared by the system, decided by this person at once. */
export async function pauseFromAlert(s: CanSession, alertId: string, until: "4h" | "morning", now = new Date()): Promise<{ status: string; message: string }> {
  const a = await loadAlert(alertId);
  assertMay(s, a);
  const obj = await objectOf(a);
  const hours = until === "4h" ? 4 : hoursToMorning(now);
  const row = await proposePause({ ...a, outcome: a.outcome }, obj, hours, now, s.userId);
  if (!row.approvalId) return { status: "failed", message: row.evidence.exempt ?? "Решение не подготовлено." };
  const { decide } = await import("@/lib/approvals/service");
  const r = await decide({ userId: s.userId }, row.approvalId, "approve", { via: "web", now });
  await db().update(A).set({ status: "acked", updatedAt: now }).where(eq(A.id, a.id));
  await audit(s.userId, a, { pause: [null, `${hours}h`], settled: [null, r.settled] });
  return { status: r.settled, message: r.settled === "done" ? `Кампания на паузе на ${hours} ч.` : "Решение принято, но изменение не выполнено: смотрите журнал решений." };
}

export async function ignoreAlert(s: CanSession, alertId: string, hours = 24, now = new Date()): Promise<void> {
  const a = await loadAlert(alertId);
  assertMay(s, a);
  await db().update(A).set({ status: "ignored", snoozedUntil: new Date(now.getTime() + hours * H), updatedAt: now }).where(eq(A.id, a.id));
  await resolveNotes(a.id, now);
  await audit(s.userId, a, { status: [a.status, "ignored"] });
}

/** «Это нормально (в белый список)»: the campaign is quiet for 24 h, the alert is labelled «ложная». */
export async function whitelistFromAlert(s: CanSession, alertId: string, now = new Date()): Promise<void> {
  const a = await loadAlert(alertId);
  assertMay(s, a);
  if (!a.business) throw new UserError("Нераспределённую кампанию нельзя внести в белый список.", 409);
  const { whitelistCampaignFor } = await import("./settings");
  await whitelistCampaignFor(s, a.business, a.objectExternalId, 24, `из тревоги ${a.id.slice(0, 8)}`, now);
  await db().update(A).set({ status: "false_positive", label: "false", labeledBy: s.userId, labeledAt: now, snoozedUntil: new Date(now.getTime() + 24 * H), updatedAt: now }).where(eq(A.id, a.id));
  await resolveNotes(a.id, now);
}

export async function labelAlert(s: CanSession, alertId: string, label: "true" | "false" | "unknown", now = new Date()): Promise<void> {
  const a = await loadAlert(alertId);
  assertMay(s, a);
  const status = label === "true" ? "true_positive" : label === "false" ? "false_positive" : a.status;
  await db().update(A).set({ label, labeledBy: s.userId, labeledAt: now, status, updatedAt: now }).where(eq(A.id, a.id));
  await audit(s.userId, a, { label: [a.label, label] });
  // a confirmed attack keeps the evidence of its IPs for 90 days (incident, `11` §3.3)
  if (label === "true" && a.business && a.evidence.ips?.length) {
    const { holdIncident } = await import("./hits");
    await holdIncident(a.business, a.id, a.evidence.ips.map((x) => x.hash), new Date(a.windowFrom.getTime() - 24 * H), new Date(a.windowTo.getTime() + 24 * H), false, now);
  }
}

async function intentOf(a: AdsAlert) {
  if (!a.actionId) return null;
  const I = schema.adsIntendedState;
  const [it] = await db().select().from(I).where(and(eq(I.actionId, a.actionId), inArray(I.state, ["active", "asked"])));
  return it ?? null;
}

/** «Оставить на паузе»: the autopause becomes the person's pause (no return). Safe: allowed from Telegram. */
export async function keepAutopause(s: CanSession, alertId: string, now = new Date()): Promise<string> {
  const a = await loadAlert(alertId);
  assertMay(s, a);
  const it = await intentOf(a);
  if (!it) return "Уже сделано: автопауза закрыта (вернулась или заменена другим решением).";
  const { keepPaused } = await import("../actions/intent");
  await keepPaused(it.id, s.userId, now);
  await db().update(A).set({ status: "true_positive", label: a.label ?? "true", labeledBy: a.labeledBy ?? s.userId, labeledAt: a.labeledAt ?? now, updatedAt: now }).where(eq(A.id, a.id));
  await audit(s.userId, a, { keep: [false, true] });
  if (a.approvalId) await db().update(schema.approvals).set({ status: "superseded", closedReason: "Оставлено на паузе", decidedBy: s.userId, decidedAt: now, decidedVia: "web" }).where(and(eq(schema.approvals.id, a.approvalId), eq(schema.approvals.status, "pending")));
  return "Оставлено на паузе: автоматического возврата не будет.";
}

/** «Вернуть сейчас» (spend comes back): the route demands a fresh step-up; the return runs by M3-11's rules and the person's limits. */
export async function returnNow(s: CanSession & { stepUpUntil?: number }, alertId: string, now = new Date()): Promise<string> {
  const a = await loadAlert(alertId);
  assertMay(s, a);
  if (!s.stepUpUntil || s.stepUpUntil < Date.now()) throw new UserError("Вернуть расход можно только с кодом подтверждения.", 403);
  const it = await intentOf(a);
  if (!it || !it.revertTo) return "Возвращать нечего: автопауза уже закрыта.";
  await db().update(schema.adsIntendedState).set({ revertAt: now, state: "active" }).where(eq(schema.adsIntendedState.id, it.id));
  const { runDueReturns } = await import("../actions/intent");
  const r = (await runDueReturns(now)).find((x) => x.intentId === it.id);
  await audit(s.userId, a, { returnNow: [null, r?.result ?? "skipped"] });
  return r ? r.message : "Возврат не выполнен.";
}

async function resolveNotes(alertId: string, now: Date) {
  await db().update(schema.notifications).set({ resolvedAt: now }).where(and(eq(schema.notifications.entityType, "ads_alert"), eq(schema.notifications.entityId, alertId)));
}

/** The kind `ads.autopause_confirm` (registered in kinds.ts): approve = keep paused. */
export async function runAutopauseConfirm(alertId: string, userId: string | null): Promise<void> {
  if (!userId) throw new Error("Нет того, кто подтвердил.");
  const { sessionFromUser } = await import("@/lib/auth");
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  if (!u) throw new Error("Пользователь не найден.");
  await keepAutopause(await sessionFromUser(u), alertId);
}

export type { Business };
