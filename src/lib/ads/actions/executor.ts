/**
 * Executor of cabinet actions (M3-1 / M3-11, MARKETING-PLAN §1.3, B.6, critic P1-2). The ONLY place that calls a mutator.
 * Order, every time:
 *   1. the action is still `queued` (a second click / a second worker finds it `sent`/`ok` and stops: at-most-once);
 *   2. flags (`ads.actions`), the cabinet mode (off / test / live), the kill switch (only pauses pass), the limits again
 *      (step, 3-day interval, per-hour, the business ceiling — the decision may be days old);
 *   3. a FRESH re-read of the object from the platform; its fingerprint must equal the one the person saw → else «Устарело»,
 *      nothing is sent (and the local copy is refreshed);
 *   4. `queued → sent` in its own statement (committed) BEFORE the call; then ONE call, no retries;
 *   5. answer → `ok` (+ re-read for the new fingerprint, intended state, card «применено») / refused → `failed` /
 *      no answer → `unknown` (a person checks the cabinet; never repeated automatically). A crash between 4 and 5 leaves `sent`:
 *      the reconciler re-reads it after 5 minutes.
 * Errors are stored only through `safeMessage` (tokens scrubbed).
 */
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAction, AdsIntendedState, AdsObject, AdsObjectState, Approval } from "@/lib/db/schema";
import { safeMessage } from "@/lib/integrations/redact";
import { mutate, withTx, SYSTEM, userActor } from "@/lib/mutate";
import { MutationOutcomeUnknown, MutationRejected, type MutationOp, type ObjectSnapshot } from "../providers/types";
import { mutationGate } from "./arming";
import { assertAdsMutable, AdsStopped } from "./killswitch";
import { insertAction } from "./journal";
import { isPaused, planAction, stateMatches } from "./model";
import { requestHashOf, requestKeyFor } from "./model-hash";
import { accountByExternal, assertActionsEnabled, ctxFor, mutatorFor } from "./platform";
import { recordIntentAfterOk } from "./intent";
import { planInputs } from "./context";

const A = schema.adsActions;

export type ExecResult = { status: AdsAction["status"]; message: string; reason?: "stale" | "stopped" | "disabled" | "limits" | "gate" | "gone" | "conflict" | "already" };

async function setStatus(id: string, from: AdsAction["status"][], patch: Partial<typeof A.$inferInsert>): Promise<AdsAction | null> {
  const [row] = await db().update(A).set(patch).where(and(eq(A.id, id), inArray(A.status, from))).returning();
  return row ?? null;
}

async function audit(a: AdsAction, from: string, to: string, extra: Record<string, [unknown, unknown]> = {}) {
  await withTx((tx) => mutate(tx, { entityType: "ads_action", entityId: a.id, actor: a.decidedBy ? userActor(a.decidedBy) : SYSTEM, changes: { status: [from, to], ...extra } })).catch(() => undefined);
}

/** Keep the local copy in step with what the platform just told us. */
export async function refreshLocal(a: Pick<AdsAction, "platform" | "targetExternalId" | "targetLevel">, snap: ObjectSnapshot, now = new Date()) {
  await db().update(schema.adsObjects).set({ status: snap.status, budgetDailyCents: snap.budgetDailyCents, fingerprint: snap.fingerprint, syncedAt: now })
    .where(and(eq(schema.adsObjects.platform, a.platform), eq(schema.adsObjects.externalId, a.targetExternalId), eq(schema.adsObjects.level, a.targetLevel as AdsObject["level"])));
}

export function opOf(a: Pick<AdsAction, "kind" | "after" | "targetLevel">): MutationOp {
  const after = a.after as AdsObjectState;
  if (a.kind === "budget" || (a.kind === "revert" && after.budgetDailyCents != null && after.status == null)) return { op: "budget", dailyCents: after.budgetDailyCents! };
  if (a.kind === "negative_add") return { op: "negative_add", text: after.text ?? "", matchType: (after.matchType as "PHRASE" | "EXACT") ?? "PHRASE", level: (after.level as "campaign" | "ad_group" | "shared_set") ?? "campaign" };
  if (a.kind === "ip_exclude") return after.level === "remove" ? { op: "ip_block", action: "remove", resource: after.text ?? "" } : { op: "ip_block", action: "add", cidr: after.text ?? "" };
  const status = isPaused(after.status) ? "PAUSED" : "ACTIVE";
  if (a.targetLevel === "keyword") return { op: "keyword_status", status: status === "PAUSED" ? "PAUSED" : "ENABLED" };
  return { op: "status", status };
}

async function markCardApplied(a: AdsAction, now: Date) {
  if (!a.cardId) return;
  await db().update(schema.marketingCards).set({ status: "applied", decidedAt: now, decidedBy: a.decidedBy, actionId: a.id }).where(eq(schema.marketingCards.id, a.cardId));
}

async function notifyUnknown(a: AdsAction, now: Date) {
  const { sendMarketing } = await import("@/lib/marketing/notify/send");
  const T = await import("@/lib/marketing/notify/templates");
  const [o] = await db().select({ name: schema.adsObjects.name }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, a.platform), eq(schema.adsObjects.externalId, a.targetExternalId)));
  const r = T.unknownOutcome(a.business, a.platform, o?.name ?? a.targetExternalId);
  await sendMarketing({ ...r, business: a.business, dedupeKey: `mkt:unknown:${a.id}`, entity: { type: "ads_action", id: a.id }, now });
}

/** After a confirmed write: fresh fingerprint (best effort), local copy, intended state, card, audit. */
export async function finishOk(a: AdsAction, now: Date, opts: { snapshot?: ObjectSnapshot | null; requestId?: string | null; via?: string } = {}): Promise<AdsAction> {
  let snap = opts.snapshot ?? null;
  if (!snap && a.kind !== "negative_add" && a.kind !== "ip_exclude") {
    try {
      const account = await accountByExternal(a.platform, a.accountId);
      if (account) snap = await mutatorFor(a.platform).readObject(await ctxFor(account), { level: a.targetLevel as AdsObject["level"], externalId: a.targetExternalId });
    } catch { snap = null; }
  }
  const row = await setStatus(a.id, ["sent", "unknown", "queued"], { status: "ok", executedAt: now, reconciledAt: opts.via === "reconcile" ? now : null, fingerprintAfter: snap?.fingerprint ?? null, platformRequestId: opts.requestId ?? a.platformRequestId, errorRedacted: null });
  if (!row) return a;
  if (snap) await refreshLocal(row, snap, now);
  await recordIntentAfterOk(row, snap?.fingerprint ?? null, now);
  await markCardApplied(row, now);
  if (row.revertOf) await db().update(A).set({ status: "reverted" }).where(and(eq(A.id, row.revertOf), eq(A.status, "ok")));
  await audit(row, a.status, "ok", opts.requestId ? { platformRequestId: [null, opts.requestId] } : {});
  return row;
}

export async function executeAction(actionId: string, opts: { now?: Date; expectFingerprint?: string | null } = {}): Promise<ExecResult> {
  const now = opts.now ?? new Date();
  const [a] = await db().select().from(A).where(eq(A.id, actionId));
  if (!a) return { status: "cancelled", message: "Действие не найдено." };
  if (a.status !== "queued") return { status: a.status, message: a.status === "ok" ? "Уже выполнено." : a.status === "sent" ? "Уже отправлено: ждём подтверждения." : "Уже обработано.", reason: "already" };
  const cancel = async (message: string, reason: ExecResult["reason"]): Promise<ExecResult> => {
    const row = await setStatus(a.id, ["queued"], { status: "cancelled", errorRedacted: message.slice(0, 500) });
    if (row) await audit(row, "queued", "cancelled", { reason: [null, reason] });
    return { status: "cancelled", message, reason };
  };
  try { await assertActionsEnabled(a.platform); } catch (e) { return cancel((e as Error).message, "disabled"); }
  const account = await accountByExternal(a.platform, a.accountId);
  if (!account) return cancel("Кабинет не найден.", "gone");
  const [obj] = a.objectId ? await db().select().from(schema.adsObjects).where(eq(schema.adsObjects.id, a.objectId)) : [];
  // M3 review: the object must still be the one that was decided on — same platform, cabinet and BUSINESS (a rebinding between the
  // preparation and the execution moves the money to another business whose people never saw the decision), not removed.
  if (!obj || obj.removedAt) return cancel("Объект не найден в панели (удалён или не синхронизирован): ничего не отправлено.", "gone");
  if (obj.platform !== a.platform || obj.accountId !== a.accountId || obj.externalId !== a.targetExternalId) return cancel("Объект решения не совпадает с объектом кабинета: ничего не отправлено.", "conflict");
  if ((obj.business ?? null) !== (a.business ?? null)) return cancel("Привязка объекта к бизнесу изменилась после подготовки решения: ничего не отправлено, подготовьте заново.", "conflict");
  if (account.platform !== a.platform) return cancel("Кабинет другой платформы.", "conflict");
  const gate = await mutationGate(account, obj ?? null);
  if (gate.blocked) return cancel(gate.blocked, "gate");
  // «человек > стоп > защита» (M3-11): an automatic pause / return never overrides a recent or still-running human wish
  if (a.initiator === "protect" || a.initiator === "stop") {
    const { activeIntents, mayOverride } = await import("./intent");
    if (!mayOverride(a.initiator, await activeIntents(a.platform, a.targetExternalId), now)) return cancel("По объекту действует решение человека: автоматика его не перекрывает.", "conflict");
  }
  try { await assertAdsMutable(a.business, a.kind === "revert" ? (isPaused((a.after as AdsObjectState).status) ? "pause" : "resume") : a.kind); }
  catch (e) { if (e instanceof AdsStopped) return cancel(e.message, "stopped"); throw e; }
  // limits again: the decision may be days old (a second change, the ceiling moved)
  // automatic returns too (M3 review): a return that brings spend back obeys the ceiling and the per-hour limit like a person
  if (obj && a.kind !== "negative_add") {
    const pi = await planInputs(obj, a.kind, a.before, a.after, { now, excludeActionId: a.id, revertOfKind: a.revertOf ? (await revertedKind(a.revertOf)) : null, initiator: a.initiator });
    const plan = planAction(pi);
    const hard = plan.blockers.filter((b) => !/уже на паузе|уже включён/.test(b));
    if (hard.length) return cancel(`Не выполнено: ${hard[0]}`, "limits");
  }
  if (a.kind === "negative_add") {
    const { negativeConflicts } = await import("../negatives");
    const c = await negativeConflicts(a.business, (a.after as AdsObjectState).text ?? "");
    if (c.length) return cancel(`Минус-слово пересекается с активным ключом: ${c.slice(0, 3).join(", ")}.`, "conflict");
  }
  const mutator = mutatorFor(a.platform);
  let ctx;
  try { ctx = await ctxFor(account); } catch (e) { return cancel(safeMessage(e, [], 300), "disabled"); }
  const target = { level: a.targetLevel as AdsObject["level"], externalId: a.targetExternalId, campaignExternalId: a.campaignExternalId };
  let snap: ObjectSnapshot | null = null;
  // a negative / an IP block is not a state of the object: nothing to re-read or compare
  if (a.kind !== "negative_add" && a.kind !== "ip_exclude") {
    try { snap = await mutator.readObject(ctx, target); } catch (e) { return cancel(`Не удалось перечитать объект перед изменением: ${safeMessage(e, [ctx.token], 200)}. Ничего не отправлено.`, "gone"); }
    if (!snap) return cancel("Объект больше не существует в кабинете.", "gone");
    const expected = opts.expectFingerprint !== undefined ? opts.expectFingerprint : a.fingerprintBefore;
    // fail-closed: without the version the person saw, only a pause (safe direction) may go
    const safeDir = (a.kind === "pause" || a.kind === "keyword_pause") || (a.kind === "revert" && isPaused((a.after as AdsObjectState).status));
    if (!expected && !safeDir) return cancel("Нет версии объекта, которую видел человек: изменение не отправлено. Перечитайте и подготовьте заново.", "stale");
    if (expected && snap.fingerprint !== expected) {
      await refreshLocal(a, snap, now);
      return cancel("Устарело: объект изменился в кабинете после подготовки решения. Ничего не отправлено — перечитайте и подготовьте заново.", "stale");
    }
    // already in the wanted state (e.g. «пауза до утра» over an autopause): nothing to send, the intent still changes
    if (stateMatches(snap, a.after)) {
      const claimed = await setStatus(a.id, ["queued"], { status: "sent", sentAt: now });
      if (!claimed) return { status: "sent", message: "Уже обрабатывается.", reason: "already" };
      await finishOk(claimed, now, { snapshot: snap });
      return { status: "ok", message: "Объект уже в нужном состоянии: изменение записано без запроса в кабинет." };
    }
  }
  // 4. sent BEFORE the call, in its own committed statement (a crash after this line is found by the reconciler)
  const sent = await setStatus(a.id, ["queued"], { status: "sent", sentAt: now, attempts: sql`${A.attempts} + 1` as unknown as number });
  if (!sent) return { status: "sent", message: "Уже отправлено другим процессом.", reason: "already" };
  try {
    const r = await mutator.mutate(ctx, target, opOf(a), { requestKey: a.requestKey, currency: account.currency });
    const row = await finishOk(sent, new Date(now.getTime()), { requestId: r.requestId });
    return { status: row.status, message: "Выполнено." };
  } catch (e) {
    if (e instanceof MutationRejected) {
      const msg = safeMessage(e, [ctx.token], 400);
      const row = await setStatus(a.id, ["sent"], { status: "failed", errorRedacted: msg, executedAt: now });
      if (row) { await audit(row, "sent", "failed"); await alertRejectionStreak(row, now).catch(() => undefined); }
      return { status: "failed", message: msg };
    }
    const msg = e instanceof MutationOutcomeUnknown ? safeMessage(e, [ctx.token], 400) : `Результат неизвестен: ${safeMessage(e, [ctx.token], 300)}`;
    const row = await setStatus(a.id, ["sent"], { status: "unknown", errorRedacted: msg });
    if (row) { await audit(row, "sent", "unknown"); await notifyUnknown(row, now).catch(() => undefined); }
    return { status: "unknown", message: `${msg} Повторной отправки не будет: проверьте объект в кабинете или нажмите «Перечитать».` };
  }
}

/** M3-10: three refusals in a row on one cabinet → the owner is told (permissions lost, payment problem, policy). */
export const REJECTION_STREAK = 3;
async function alertRejectionStreak(a: AdsAction, now: Date) {
  const last = await db().select({ status: A.status }).from(A).where(and(eq(A.platform, a.platform), eq(A.accountId, a.accountId), inArray(A.status, ["ok", "failed"]))).orderBy(sql`${A.executedAt} desc nulls last`).limit(REJECTION_STREAK);
  if (last.length < REJECTION_STREAK || last.some((x) => x.status !== "failed")) return;
  const { sendMarketing } = await import("@/lib/marketing/notify/send");
  const owners = await db().select().from(schema.users).where(and(eq(schema.users.active, true), eq(schema.users.role, "owner")));
  await sendMarketing({
    kind: "mkt_connection", title: `${a.platform === "google" ? "Google" : "Meta"}: ${REJECTION_STREAK} отказа подряд`, body: `Кабинет ${a.accountId} отклонил ${REJECTION_STREAK} изменения подряд. Проверьте права доступа, оплату и ограничения кабинета.`,
    actions: [{ key: "open", label: "Открыть в панели" }], href: "/marketing/assistant?v=log", business: a.business, to: owners, dedupeKey: `mkt:rejections:${a.accountId}:${a.id}`, now,
  });
}

async function revertedKind(id: string) {
  const [r] = await db().select({ kind: A.kind }).from(A).where(eq(A.id, id));
  return r?.kind ?? null;
}

/** `spec.run` of the `ads.*` approval kinds: find the action of this approval and execute it; anything but `ok` is an error for «Решения». */
export async function executeApproval(ap: Approval): Promise<void> {
  // П7: «Сделайте сами» — в кабинет ничего не уходит; «Сделано» значит «пауза поставлена вручную»
  if ((ap.payload as { selfDo?: boolean } | null)?.selfDo) {
    const cardId = (ap.payload as { cardId?: string | null }).cardId;
    if (cardId) await db().update(schema.marketingCards).set({ status: "applied", decidedAt: new Date() }).where(and(eq(schema.marketingCards.id, cardId), eq(schema.marketingCards.approvalId, ap.id)));
    return;
  }
  const [a] = await db().select().from(A).where(and(eq(A.approvalId, ap.id), ne(A.status, "cancelled"))).orderBy(sql`${A.createdAt} desc`).limit(1);
  if (!a) throw new Error("К решению не привязано действие: подготовьте заново.");
  if (a.status === "queued" && ap.decidedBy) await db().update(A).set({ decidedBy: ap.decidedBy }).where(eq(A.id, a.id));
  // П5/П7: действие по карточке помнит предложение ИИ, из которого выросло (журнал ИИ и итог по числам читают эту связь). `initiator` остаётся «user»: решил человек.
  if (!a.proposalId) {
    const [prop] = await db().select({ id: schema.aiProposals.id }).from(schema.aiProposals).where(eq(schema.aiProposals.approvalId, ap.id)).limit(1);
    if (prop) await db().update(A).set({ proposalId: prop.id }).where(eq(A.id, a.id));
  }
  const r = await executeAction(a.id);
  if (r.status === "ok") return;
  if (r.status === "sent" && r.reason === "already") return;
  throw new Error(r.message);
}

/** Build the return action of an intent (key `return:<intent>`: a second sweep finds the same row). */
export async function prepareReturn(it: AdsIntendedState, now: Date): Promise<AdsAction | null> {
  const [obj] = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, it.platform), eq(schema.adsObjects.externalId, it.targetExternalId), eq(schema.adsObjects.level, it.targetLevel as AdsObject["level"])));
  const key = `return:${it.id}`;
  const [ex] = await db().select().from(A).where(eq(A.requestKey, key));
  if (ex) return ex;
  const after = it.revertTo ?? {};
  const before = it.desired;
  // two sweeps at once (worker start + schedule): the second insert hits the unique key → take the first one's row
  return withTx((tx) => insertAction(tx, {
    business: it.business, platform: it.platform, accountId: it.accountId, kind: "revert", targetLevel: it.targetLevel, targetExternalId: it.targetExternalId,
    objectId: obj?.id ?? null, campaignExternalId: it.campaignExternalId, before, after, fingerprintBefore: it.fingerprintAfter, requestKey: key,
    requestHash: requestHashOf({ it: it.id, after }), intentId: it.id, revertOf: it.actionId, initiator: "system", status: "queued", createdAt: now,
  })).catch(async (e) => {
    const [again] = await db().select().from(A).where(eq(A.requestKey, key));
    if (again) return again;
    throw e;
  });
}

/** Direct (approval-less) action of the system: the kill switch «пауза всех», the protection (M4). Same key → same row. */
export async function systemAction(input: { obj: AdsObject; kind: "pause"; initiator: "stop" | "protect"; revertAt?: Date | null; origin: string; now?: Date }): Promise<AdsAction> {
  const now = input.now ?? new Date();
  const after: AdsObjectState = { status: "PAUSED" };
  const key = requestKeyFor(input.origin, input.kind, input.obj.platform, input.obj.externalId, after);
  const [ex] = await db().select().from(A).where(eq(A.requestKey, key));
  if (ex) return ex;
  return withTx((tx) => insertAction(tx, {
    business: input.obj.business, platform: input.obj.platform, accountId: input.obj.accountId, kind: input.kind, targetLevel: input.obj.level, targetExternalId: input.obj.externalId,
    objectId: input.obj.id, campaignExternalId: input.obj.campaignExternalId, before: { status: input.obj.status }, after, fingerprintBefore: input.obj.fingerprint,
    requestKey: key, requestHash: requestHashOf({ key, after }), initiator: input.initiator, status: "queued", revertAt: input.revertAt ?? null, createdAt: now,
  }));
}

