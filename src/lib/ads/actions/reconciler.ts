/**
 * Сверщик (M3-11, critic P1-2). Every 5 minutes:
 *   - an action left `sent` for more than 5 minutes (the worker died between «sent» and the answer, or the answer was lost) is
 *     re-read: the object shows the wanted state → `ok`; otherwise → `unknown` (a person decides). NEVER re-sent;
 *   - `queued` actions whose decision was rejected / expired / withdrawn / superseded become `cancelled`.
 * By hand («Перечитать»): an `unknown` action is re-read — wanted state → `ok`, the old state → `failed` («не применилось»,
 * prepare again), anything else stays `unknown`. «Проверил в кабинете» lets the owner close an `unknown` negative keyword.
 */
import { and, eq, inArray, lt } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAction, AdsObject } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { NotFound, UserError } from "@/lib/crm/errors";
import { safeMessage } from "@/lib/integrations/redact";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { finishOk, refreshLocal } from "./executor";
import { stateMatches } from "./model";
import { accountByExternal, ctxFor, mutatorFor } from "./platform";

const A = schema.adsActions;
export const SENT_STALE_MS = 5 * 60_000;

type Reread = { result: "ok" | "not_applied" | "unknown"; message: string };

async function reread(a: AdsAction, now: Date, via: "reconcile" | "human"): Promise<Reread> {
  if (a.kind === "negative_add") return { result: "unknown", message: "Минус-слово нельзя проверить перечитыванием: откройте список в кабинете." };
  const account = await accountByExternal(a.platform, a.accountId);
  if (!account) return { result: "unknown", message: "Кабинет не найден." };
  let snap;
  try { snap = await mutatorFor(a.platform).readObject(await ctxFor(account), { level: a.targetLevel as AdsObject["level"], externalId: a.targetExternalId }); }
  catch (e) { return { result: "unknown", message: `Кабинет не ответил: ${safeMessage(e, [], 200)}` }; }
  if (!snap) return { result: "unknown", message: "Объект не найден в кабинете." };
  await refreshLocal(a, snap, now);
  if (stateMatches(snap, a.after)) { await finishOk(a, now, { snapshot: snap, via }); return { result: "ok", message: "Перечитали: изменение применилось." }; }
  if (stateMatches(snap, a.before)) return { result: "not_applied", message: "Перечитали: объект в прежнем состоянии, изменение не применилось." };
  return { result: "unknown", message: "Перечитали: объект в третьем состоянии (менялся вне панели). Проверьте в кабинете." };
}

export async function reconcile(now = new Date()): Promise<{ ok: number; unknown: number; cancelled: number }> {
  let ok = 0, unknown = 0;
  const stale = await db().select().from(A).where(and(eq(A.status, "sent"), lt(A.sentAt, new Date(now.getTime() - SENT_STALE_MS))));
  for (const a of stale) {
    const r = await reread(a, now, "reconcile");
    if (r.result === "ok") { ok++; continue; }
    // «not applied» after a crash is still unknown for the machine: the request may arrive late; a person closes it
    const [row] = await db().update(A).set({ status: "unknown", reconciledAt: now, errorRedacted: r.message }).where(and(eq(A.id, a.id), eq(A.status, "sent"))).returning();
    if (row) {
      unknown++;
      await withTx((tx) => mutate(tx, { entityType: "ads_action", entityId: a.id, actor: { kind: "system" }, changes: { status: ["sent", "unknown"] } })).catch(() => undefined);
      const { sendMarketing } = await import("@/lib/marketing/notify/send");
      const T = await import("@/lib/marketing/notify/templates");
      const [o] = await db().select({ name: schema.adsObjects.name }).from(schema.adsObjects).where(eq(schema.adsObjects.externalId, a.targetExternalId));
      await sendMarketing({ ...T.unknownOutcome(a.business, a.platform, o?.name ?? a.targetExternalId), business: a.business, dedupeKey: `mkt:unknown:${a.id}`, entity: { type: "ads_action", id: a.id }, now }).catch(() => undefined);
    }
  }
  const cancelled = await cancelOrphans();
  return { ok, unknown, cancelled };
}

/** Queued actions of decisions that will never be carried out. */
export async function cancelOrphans(): Promise<number> {
  const rows = await db().select({ id: A.id, ap: schema.approvals.status }).from(A).innerJoin(schema.approvals, eq(schema.approvals.id, A.approvalId))
    .where(and(eq(A.status, "queued"), inArray(schema.approvals.status, ["rejected", "expired", "cancelled", "superseded"])));
  let n = 0;
  for (const r of rows) {
    const [row] = await db().update(A).set({ status: "cancelled", errorRedacted: `Решение: ${r.ap}` }).where(and(eq(A.id, r.id), eq(A.status, "queued"))).returning({ id: A.id, cardId: A.cardId });
    if (row) n++;
    // the card waits for a new decision again (it was «Решение готовится»)
    if (row?.cardId && r.ap !== "superseded") await db().update(schema.marketingCards).set({ status: "active", approvalId: null }).where(and(eq(schema.marketingCards.id, row.cardId), eq(schema.marketingCards.status, "prepared")));
  }
  return n;
}

async function loadFor(s: Session, id: string): Promise<AdsAction> {
  const [a] = await db().select().from(A).where(eq(A.id, id));
  if (!a) throw new NotFound("Действие не найдено.");
  if (a.business == null ? s.role !== "owner" : !can(s, "ads.propose", { business: a.business })) throw new UserError("Нет доступа к этому действию.", 403);
  return a;
}

/** «Перечитать» on an unknown / long-sent action. */
export async function rereadAction(s: Session, id: string, now = new Date()): Promise<Reread> {
  const a = await loadFor(s, id);
  if (a.status !== "unknown" && a.status !== "sent") throw new UserError("Перечитывать нужно только действие с неизвестным результатом.", 409);
  // M3 review: a request still in flight must not be declared «не применилось» (it may land a second later; then a new decision doubles it)
  if (a.status === "sent" && a.sentAt && now.getTime() - a.sentAt.getTime() < SENT_STALE_MS) throw new UserError("Изменение только что отправлено: подождите 5 минут, сверщик перечитает его сам.", 409);
  const r = await reread(a, now, "human");
  if (r.result === "not_applied" && a.status === "sent") {
    // like the reconciler: a late request may still arrive — a person closes it after checking the cabinet
    await db().update(A).set({ status: "unknown", reconciledAt: now, errorRedacted: r.message }).where(and(eq(A.id, a.id), eq(A.status, "sent")));
    await withTx((tx) => mutate(tx, { entityType: "ads_action", entityId: a.id, actor: userActor(s.userId), changes: { status: ["sent", "unknown"] } }));
  } else if (r.result === "not_applied") {
    await db().update(A).set({ status: "failed", reconciledAt: now, errorRedacted: r.message }).where(and(eq(A.id, a.id), eq(A.status, "unknown")));
    await withTx((tx) => mutate(tx, { entityType: "ads_action", entityId: a.id, actor: userActor(s.userId), changes: { status: [a.status, "failed"] } }));
  } else if (r.result === "unknown") {
    await db().update(A).set({ reconciledAt: now, errorRedacted: r.message }).where(eq(A.id, a.id));
  }
  return r;
}

/** Owner checked the cabinet by hand (e.g. a negative keyword). */
export async function resolveUnknown(s: Session, id: string, applied: boolean, now = new Date()): Promise<void> {
  const a = await loadFor(s, id);
  if (s.role !== "owner") throw new UserError("Закрыть неизвестный результат может владелец.", 403);
  if (a.status !== "unknown") throw new UserError("Это действие не в статусе «неизвестно».", 409);
  if (applied) await finishOk(a, now, { snapshot: null, via: "human" });
  else await db().update(A).set({ status: "failed", reconciledAt: now, errorRedacted: "Владелец проверил: не применилось" }).where(and(eq(A.id, a.id), eq(A.status, "unknown")));
  await withTx((tx) => mutate(tx, { entityType: "ads_action", entityId: a.id, actor: userActor(s.userId), changes: { status: ["unknown", applied ? "ok" : "failed"], checkedByHand: [null, true] } }));
}
