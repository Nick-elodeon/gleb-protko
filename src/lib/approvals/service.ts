/**
 * Approvals service (wave 2B). All functions take the caller's transaction (`withTx`) and return ids of notifications to
 * hand to `deliverMany()` after the commit. Carrying a decision out (`settleApproval`) happens outside the transaction,
 * once, and — for batches — only after the «Отменить пакет» window.
 *
 * Rules: the author never decides their own request (can() `authorId`); an expired approval is never carried out
 * (fail-closed); a changed object makes the approval «Устарел» (decide → outcome `stale`, redo it).
 */
import { and, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { fromZonedTime, formatInTimeZone } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import type { Approval, Business } from "@/lib/db/schema";
import { sessionFromUser, type Session } from "@/lib/auth";
import { NotFound, UserError } from "@/lib/crm/errors";
import { entityDef, isEntityType, loadEntity } from "@/lib/entities";
import { mutate, userActor, withTx, type Actor, type Tx } from "@/lib/mutate";
import { notify } from "@/lib/notify";
import { deliverMany } from "@/lib/notify";
import { addRigaDays, TZ } from "@/lib/time";
import { canDecide, delegateAllows, getApprovalPolicy, type ApprovalPolicy } from "./policy";
import { kindSpec } from "./registry";
import { BATCH_SAFE_KINDS, isSafeEffect } from "./effects";
import { isMarketingKind, marketingNeeds2fa, telegramOpenOnly } from "@/lib/auth/danger";
import { safeMessage } from "@/lib/integrations/redact";

import type { ApprovalResult, BatchResult, DecideOptions, DecideResult, RequestApprovalInput, SnoozePreset } from "./types";
import { t } from "@/i18n";

const A = schema.approvals;
/** M3-1: cabinet actions are never retried / redone blindly: «Перечитать и подготовить заново» (src/lib/ads/actions/service.ts). */
const isAdsAction = (kind: string) => /^ads\.(?:pause|resume|budget|negative|keyword|revert)$/.test(kind);
const DAY = 86_400_000;

// ------------------------------------------------------------------ helpers

async function emitApproval(tx: Tx, name: "approval.requested" | "approval.decided" | "approval.expired", a: Approval, data: Record<string, unknown>, actor: Actor, dedupeKey: string) {
  await tx.insert(schema.domainEvents).values({
    name, entityType: "approval", entityId: a.id, business: a.business, actorKind: actor.kind, actorId: actor.id ?? null,
    payload: { kind: a.kind, entityType: a.entityType, entityId: a.entityId, ...data }, dedupeKey,
  }).onConflictDoNothing();
}

async function audit(tx: Tx, a: Approval, changes: Record<string, [unknown, unknown]>, actor: Actor, action: "create" | "status" | "update" | "undo" = "status") {
  await mutate(tx, { entityType: "approval", entityId: a.id, changes, actor, action });
}

async function sessionOf(userId: string): Promise<Session | null> {
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  return u && u.active ? sessionFromUser(u) : null;
}

/** Active people who may decide this approval, without the author (they get the request). */
async function approversOf(a: Pick<Approval, "kind" | "amountCents" | "business" | "requestedBy" | "entityType" | "assigneeUserId" | "assigneeRole">, policy: ApprovalPolicy, now: Date): Promise<string[]> {
  const users = await db().select().from(schema.users).where(eq(schema.users.active, true));
  const out: string[] = [];
  for (const u of users) {
    if (a.assigneeUserId && a.assigneeUserId !== u.id) continue;
    if (a.assigneeRole && u.role !== a.assigneeRole) continue;
    const s = await sessionFromUser(u);
    if (canDecide(policy, s, a, now)) out.push(u.id);
  }
  return out;
}

const telegramActions = (a: Approval) => {
  const open = { key: "open", label: "Открыть" };
  return kindSpec(a.kind).telegramButtons && a.amountCents == null && a.risk === "low"
    ? [{ key: "ok", label: "Одобрить" }, { key: "no", label: "Отклонить" }, open]
    : [open];
};

async function notifyApprovers(tx: Tx, a: Approval, policy: ApprovalPolicy, now: Date): Promise<string[]> {
  const to = await approversOf(a, policy, now);
  if (!to.length) return [];
  return notify(tx, {
    to, kind: "approval_requested", entity: { type: "approval", id: a.id }, title: `Нужно решение: ${a.title}`, body: a.summary,
    actorId: a.requestedBy, actions: telegramActions(a), dedupeKey: `approval:${a.id}:requested`,
  });
}

async function resolveRequestNotifications(tx: Tx, approvalId: string) {
  await tx.update(schema.notifications).set({ resolvedAt: new Date() })
    .where(and(eq(schema.notifications.entityType, "approval"), eq(schema.notifications.entityId, approvalId), isNull(schema.notifications.resolvedAt)));
}

async function lockApproval(tx: Tx, id: string): Promise<Approval> {
  const rows = await tx.select().from(A).where(eq(A.id, id)).for("update");
  if (!rows[0]) throw new NotFound(t("decisions.service.reshenieNeNaydenoVozmozhno"));
  return rows[0];
}

/** Fingerprint of the object now (null: no spec or the object is gone). */
export async function currentVersion(a: Pick<Approval, "kind" | "entityId">): Promise<string | null> {
  const spec = kindSpec(a.kind);
  if (!spec.version || !a.entityId) return null;
  return spec.version(a.entityId).catch(() => null);
}

/** «Устарел»: the object changed after the approval was asked (or disappeared). */
export async function isStale(a: Pick<Approval, "kind" | "entityId" | "entityVersion">): Promise<boolean> {
  if (!a.entityVersion) return false;
  const cur = await currentVersion(a);
  return cur !== a.entityVersion;
}

/**
 * May this person touch a pending approval at all (snooze, hand over, redo, see candidates)? Owner, anyone who may decide it,
 * and — when `author` is allowed — the author. Everybody else (staff, a manager over the limit) gets 403-like UserError.
 */
export async function assertMayHandle(a: Approval, userId: string | null | undefined, opts: { author?: boolean; now?: Date } = {}): Promise<Session> {
  const s = userId ? await sessionOf(userId) : null;
  if (!s) throw new UserError(t("decisions.service.netDostupa"), 403);
  if (s.role === "owner") return s;
  if (opts.author && a.requestedBy === s.userId) return s;
  if (a.business && !s.businesses.includes(a.business)) throw new UserError(t("decisions.service.netDostupaKEtomu"), 403);
  if (canDecide(await getApprovalPolicy(), s, a, opts.now ?? new Date())) return s;
  throw new UserError(t("decisions.service.netPravNaEto"), 403);
}

// ------------------------------------------------------------------ request

export async function requestApproval(tx: Tx, input: RequestApprovalInput): Promise<ApprovalResult> {
  const now = input.now ?? new Date();
  const policy = await getApprovalPolicy();
  if (input.dedupeKey) {
    const [ex] = await tx.select().from(A).where(eq(A.dedupeKey, input.dedupeKey));
    if (ex) return { ...ex, notificationIds: [] };
  }
  let business: Business | null = input.business ?? null;
  if (!business && input.entity && isEntityType(input.entity.type)) {
    const row = await loadEntity(input.entity.type, input.entity.id).catch(() => null);
    if (row) business = entityDef(input.entity.type).business(row);
  }
  const version = input.entityVersion !== undefined ? input.entityVersion : input.entity ? await currentVersion({ kind: input.kind, entityId: input.entity.id }) : null;
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + policy.default_expiry_days * DAY);
  const values = {
    kind: input.kind, business, entityType: input.entity?.type ?? null, entityId: input.entity?.id ?? null, entityVersion: version,
    title: input.title, summary: input.summary ?? "", payload: input.payload, preview: input.preview ?? {}, checks: input.checks ?? [], why: input.why ?? "",
    risk: input.risk, reversible: input.reversible ? ("yes" as const) : ("no" as const), amountCents: input.amountCents ?? null,
    requestedBy: input.requestedBy, assigneeUserId: input.assigneeUserId ?? null, assigneeRole: input.assigneeRole ?? null,
    expiresAt, aiRunId: input.aiRunId ?? null, runId: input.runId ?? null, dedupeKey: input.dedupeKey ?? null,
  };
  // One live approval per (kind, object): asking again refreshes it instead of stacking duplicates.
  if (input.entity) {
    const [ex] = await tx.select().from(A).where(and(eq(A.kind, input.kind), eq(A.entityType, input.entity.type), eq(A.entityId, input.entity.id), eq(A.status, "pending"))).for("update");
    if (ex) {
      const [row] = await tx.update(A).set({ ...values, dedupeKey: ex.dedupeKey, snoozedUntil: null }).where(eq(A.id, ex.id)).returning();
      return { ...row, notificationIds: [] };
    }
  }
  const [row] = await tx.insert(A).values({ ...values, createdAt: now }).returning();
  const actor = userActor(input.requestedBy);
  await audit(tx, row, { kind: [null, row.kind], status: [null, "pending"] }, actor, "create");
  await emitApproval(tx, "approval.requested", row, { risk: row.risk, amountCents: row.amountCents }, actor, `approval.requested:${row.id}`);
  const notificationIds = input.notify === false ? [] : await notifyApprovers(tx, row, policy, now);
  return { ...row, notificationIds };
}

// ------------------------------------------------------------------ decide

async function authorize(a: Approval, userId: string, policy: ApprovalPolicy, now: Date): Promise<Session> {
  const s = await sessionOf(userId);
  if (!s) throw new UserError(t("decisions.common.polzovatelOtklyuchen"), 409);
  if (a.requestedBy && a.requestedBy === s.userId) throw new UserError(t("decisions.service.svoyZaprosUtverditNelzya"), 409);
  if (!canDecide(policy, s, a, now)) throw new UserError(t("decisions.service.netPravUtverditEto"), 409);
  return s;
}

async function expireOne(tx: Tx, a: Approval, now: Date, reason: string): Promise<Approval> {
  const [row] = await tx.update(A).set({ status: "expired", closedReason: reason, decidedAt: now, decidedVia: "system" })
    .where(and(eq(A.id, a.id), eq(A.status, "pending"))).returning();
  if (!row) return a;
  await audit(tx, row, { status: ["pending", "expired"] }, { kind: "system" });
  await emitApproval(tx, "approval.expired", row, {}, { kind: "system" }, `approval.expired:${row.id}`);
  await resolveRequestNotifications(tx, row.id);
  return row;
}

/**
 * Decide one approval. Returns an `outcome`: `approved`/`rejected` are decisions; `expired` (nothing executes) and `stale`
 * (nothing changes, redo it) are answers, not errors, so the change is not rolled back. After the commit call
 * `settleApproval(id)` (or let the sweep do it) and `deliverMany(result.notificationIds)`.
 */
export async function decideApproval(tx: Tx, id: string, decision: "approve" | "reject", actor: Actor, comment?: string, opts: DecideOptions = {}): Promise<DecideResult> {
  const now = opts.now ?? new Date();
  const a = await lockApproval(tx, id);
  if (a.status !== "pending") {
    const was = a.status === "approved" ? "утверждено" : a.status === "rejected" ? "отклонено" : a.status === "expired" ? "истекло" : "закрыто";
    throw new UserError(t("decisions.service.uzheNeZhdetResheniya", { was }), 409);
  }
  if (actor.kind !== "user" || !actor.id) throw new UserError(t("decisions.service.resheniePrinimaetChelovekAvtomatika"), 409);
  const policy = await getApprovalPolicy();
  await authorize(a, actor.id, policy, now);
  if ((a.kind === "data.delete" || a.kind === "data.retention") && (opts.via ?? "web") !== "web") throw new UserError(t("decisions.service.etoResheniePrinimaetsyaTolko"), 409);
  // Critic P0-4/P0-5: approving a marketing action (ads.* / mkt.*) never happens from Telegram (the route adds step-up).
  if (decision === "approve" && telegramOpenOnly(a.kind) && (opts.via ?? "web") !== "web") throw new UserError(t("decisions.service.reklamnyeResheniyaUtverzhdayutsyaTol"), 409);
  // M3 review: from Telegram only a plain low-risk pause (no term with an automatic resume, no shared / unassigned object) — a forged
  // callback cannot get past this whatever the buttons were.
  if (decision === "approve" && isMarketingKind(a.kind) && a.risk !== "low" && (opts.via ?? "web") !== "web") throw new UserError(t("decisions.service.etoReklamnoeReshenieUtverzhdaetsya"), 409);
  if (a.expiresAt && a.expiresAt.getTime() <= now.getTime()) {
    const row = await expireOne(tx, a, now, "Срок вышел до решения");
    return { ...row, notificationIds: [], outcome: "expired" };
  }
  if (decision === "approve" && (await isStale(a))) return { ...a, notificationIds: [], outcome: "stale" };
  const spec = kindSpec(a.kind);
  const edits = opts.editedPayload ? Object.fromEntries(Object.entries(opts.editedPayload).filter(([k]) => spec.editable?.includes(k))) : null;
  const status = decision === "approve" ? "approved" : "rejected";
  const via = opts.via ?? "web";
  const [row] = await tx.update(A).set({
    status, decidedBy: actor.id, decidedVia: via, decidedAt: now, comment: comment?.trim() || null,
    rejectReason: decision === "reject" ? (opts.reason ?? comment ?? null) : null, editedPayload: edits && Object.keys(edits).length ? edits : null,
    snoozedUntil: null,
  }).where(and(eq(A.id, id), eq(A.status, "pending"))).returning();
  if (!row) throw new UserError(t("decisions.service.uzheNeZhdetResheniya2"), 409);
  // 5A: the first human verdict on an AI draft is the quality mark of its run («принято без правок» on «ИИ и бюджет»).
  if (row.aiRunId) {
    await tx.update(schema.aiRuns).set({ review: decision === "reject" ? "rejected" : row.editedPayload ? "edited" : "accepted" })
      .where(and(eq(schema.aiRuns.id, row.aiRunId), isNull(schema.aiRuns.review)));
  }
  // 16.12: «Отклонить» первого ответа ИИ в «Решениях» = «Не отправлять» в диалоге (отказ записан, ИИ на нём учится).
  if (row.kind === "inbox.first_reply" && decision === "reject") await (await import("@/lib/messaging/first-reply")).onFirstReplyRejected(tx, row);
  await (await import("@/lib/ai/loop/proposals")).onApprovalDecided(tx, row, { decision, actorId: actor.id, via, comment, reasonCode: opts.reason ?? null, edit: row.editedPayload, now }); // П5: ИИ-контур (решение → ai_proposals)
  await audit(tx, row, { status: ["pending", status], ...(comment ? { comment: [null, comment] } : {}) }, actor);
  await emitApproval(tx, "approval.decided", row, { decision, via }, actor, `approval.decided:${row.id}:${now.getTime()}`);
  await resolveRequestNotifications(tx, row.id);
  const notificationIds: string[] = [];
  if (decision === "reject" && row.requestedBy) {
    const who = (await sessionOf(actor.id))?.name ?? "Руководитель";
    notificationIds.push(...(await notify(tx, {
      to: row.requestedBy, kind: "watcher_update", entity: { type: "approval", id: row.id }, actorId: actor.id,
      title: `Отклонено: ${row.title}`, body: `${who}${row.rejectReason ? `: ${row.rejectReason}` : ""}`, actions: [{ key: "open", label: "Открыть" }], dedupeKey: `approval:${row.id}:rejected`,
    })));
  }
  return { ...row, notificationIds, outcome: decision === "approve" ? "approved" : "rejected" };
}

/** The author withdraws their own request. */
export async function cancelApproval(tx: Tx, id: string, actor: Actor, reason = "Отозвано автором"): Promise<Approval> {
  const a = await lockApproval(tx, id);
  if (a.status !== "pending") throw new UserError(t("decisions.service.uzheNeZhdetResheniya2"), 409);
  // the system itself withdraws its own stale request (a plan replaced by a newer one): no person needed
  const system = actor.kind === "system";
  const s = !system && actor.id ? await sessionOf(actor.id) : null;
  if (!system && (!s || (a.requestedBy !== s.userId && s.role !== "owner"))) throw new UserError(t("decisions.service.otozvatMozhetAvtorZaprosa"), 409);
  const [row] = await tx.update(A).set({ status: "cancelled", closedReason: reason, decidedAt: new Date(), decidedBy: s?.userId ?? null, decidedVia: system ? "system" : "web" }).where(eq(A.id, id)).returning();
  await audit(tx, row, { status: ["pending", "cancelled"] }, actor);
  await resolveRequestNotifications(tx, id);
  return row;
}

/** «Переделать»: the old approval becomes superseded, a new one is asked with the object as it is now. */
export async function redoApproval(tx: Tx, id: string, actor: Actor): Promise<ApprovalResult> {
  const a = await lockApproval(tx, id);
  if (a.status !== "pending") throw new UserError(t("decisions.service.uzheNeZhdetResheniya2"), 409);
  if (isAdsAction(a.kind)) {
    // the payload is prepared again with a FRESH object after this commit (route → prepareAgain); here only supersede
    const { reprepare } = await import("@/lib/ads/actions/service");
    return reprepare(tx, a, actor);
  }
  const s = await assertMayHandle(a, actor.id, { author: true });
  const { describeFor } = await import("./build");
  const fresh = a.entityType && a.entityId ? await describeFor(a.kind, a.entityId) : null;
  const [old] = await tx.update(A).set({ status: "superseded", closedReason: "Объект изменился: запрос переделан", decidedAt: new Date(), decidedBy: s.userId, decidedVia: "web" }).where(eq(A.id, id)).returning();
  await audit(tx, old, { status: ["pending", "superseded"] }, actor);
  await resolveRequestNotifications(tx, id);
  return requestApproval(tx, {
    kind: a.kind as RequestApprovalInput["kind"], entity: a.entityType && a.entityId ? { type: a.entityType, id: a.entityId } : null,
    title: fresh?.title ?? a.title, summary: fresh?.summary ?? a.summary, payload: a.payload, preview: fresh?.preview ?? a.preview, checks: fresh?.checks ?? a.checks,
    risk: fresh?.risk ?? a.risk, amountCents: fresh ? fresh.amountCents : a.amountCents, requestedBy: a.requestedBy, business: a.business, why: a.why,
    reversible: fresh?.reversible ?? a.reversible === "yes", entityVersion: fresh?.entityVersion ?? null, assigneeUserId: a.assigneeUserId, assigneeRole: a.assigneeRole,
  });
}

/**
 * «Версия 2» (revise.ts): старая карточка закрывается как `superseded` с причиной, новую просит вызывающий в той же транзакции.
 * Решением это не считается: `onApprovalDecided` не вызывается, комментарий записывает `revise.ts`.
 */
export async function supersedeForRevision(tx: Tx, id: string, actor: Actor, now = new Date()): Promise<Approval> {
  const a = await lockApproval(tx, id);
  if (a.status !== "pending") throw new UserError(t("decisions.service.uzheNeZhdetResheniya2"), 409);
  const s = await assertMayHandle(a, actor.id, { now });
  const [old] = await tx.update(A).set({ status: "superseded", closedReason: "Переделано по вашему комментарию: есть версия 2", decidedAt: now, decidedBy: s.userId, decidedVia: "web" }).where(eq(A.id, id)).returning();
  await audit(tx, old, { status: ["pending", "superseded"] }, actor);
  await resolveRequestNotifications(tx, id);
  return old;
}

// ------------------------------------------------------------------ batch («Утвердить зелёные»)

/** Why this approval cannot go into the green batch (null = it can). */
export async function batchBlocker(a: Approval, s: Session, policy: ApprovalPolicy, now: Date): Promise<string | null> {
  if (a.status !== "pending") return "уже решено";
  if (a.expiresAt && a.expiresAt <= now) return "срок вышел";
  if (a.snoozedUntil && a.snoozedUntil > now) return "отложено";
  if (a.risk !== "low") return "не зелёное: риск выше низкого";
  // MARKETING-PLAN §1.3: no cabinet action goes into a batch (pauses included: each one is checked against a fresh re-read).
  if (isAdsAction(a.kind) || isMarketingKind(a.kind)) return "реклама: только по одному";
  // Critic P0-5: marketing money actions are approved one by one, on the site, with a step-up.
  if (telegramOpenOnly(a.kind)) return marketingNeeds2fa(a.kind) ? "реклама: только по одному" : "возобновление расхода: только по одному";
  // 03-spec §4.4: the batch is a WHITE list. Only internal effects, only kinds named in `effects.ts`; a new kind is not batchable by default.
  if (!isSafeEffect(kindSpec(a.kind).effect)) return "наружу: только по одному";
  if (!BATCH_SAFE_KINDS.includes(a.kind)) return "не из списка безопасных: только по одному";
  if (a.amountCents != null) return "есть сумма: только по одному";
  if (a.checks.some((c) => !c.ok)) return "есть непройденная проверка";
  if (now.getTime() - a.createdAt.getTime() < policy.batch_min_age_min * 60_000) return `моложе ${policy.batch_min_age_min} минут`;
  if (a.requestedBy && a.requestedBy === s.userId) return "свой запрос";
  if (!canDecide(policy, s, a, now)) return "нет прав";
  if (await isStale(a)) return "устарело";
  return null;
}

/** Approve several at once. Each one is re-checked on the server; execution waits for the undo window. */
export async function batchApprove(tx: Tx, ids: string[], actor: Actor, opts: { now?: Date; via?: "batch" | "telegram" } = {}): Promise<BatchResult> {
  const now = opts.now ?? new Date();
  if (actor.kind !== "user" || !actor.id) throw new UserError(t("decisions.service.paketUtverzhdaetChelovek"), 409);
  const s = await sessionOf(actor.id);
  if (!s) throw new UserError(t("decisions.common.polzovatelOtklyuchen"), 409);
  const policy = await getApprovalPolicy();
  const batchKey = crypto.randomUUID();
  const undoUntil = new Date(now.getTime() + policy.batch_undo_min * 60_000);
  const approved: Approval[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const id of [...new Set(ids)]) {
    const rows = await tx.select().from(A).where(eq(A.id, id)).for("update");
    const a = rows[0];
    if (!a) { skipped.push({ id, reason: "не найдено" }); continue; }
    const why = await batchBlocker(a, s, policy, now);
    if (why) { skipped.push({ id, reason: why }); continue; }
    const [row] = await tx.update(A).set({ status: "approved", decidedBy: s.userId, decidedVia: opts.via ?? "batch", decidedAt: now, batchKey, undoUntil, snoozedUntil: null })
      .where(and(eq(A.id, id), eq(A.status, "pending"))).returning();
    if (!row) { skipped.push({ id, reason: "уже решено" }); continue; }
    await (await import("@/lib/ai/loop/proposals")).onApprovalDecided(tx, row, { decision: "approve", actorId: s.userId, via: opts.via ?? "batch", now }); // П5: ИИ-контур
    await audit(tx, row, { status: ["pending", "approved"], batchKey: [null, batchKey] }, actor);
    await emitApproval(tx, "approval.decided", row, { decision: "approve", via: "batch", batchKey }, actor, `approval.decided:${row.id}:${now.getTime()}`);
    await resolveRequestNotifications(tx, row.id);
    approved.push(row);
  }
  return { batchKey: approved.length ? batchKey : null, undoUntil: approved.length ? undoUntil : null, approved, skipped, notificationIds: [] };
}

/** «Отменить пакет»: everything of the batch that has not been carried out yet goes back to the queue. */
export async function cancelBatch(tx: Tx, batchKey: string, actor: Actor, now = new Date()): Promise<{ restored: number; alreadyDone: number }> {
  const s = actor.id ? await sessionOf(actor.id) : null;
  if (!s) throw new UserError(t("decisions.service.netDostupa"), 409);
  const rows = await tx.select().from(A).where(eq(A.batchKey, batchKey)).for("update");
  let restored = 0, alreadyDone = 0;
  for (const a of rows) {
    if (a.decidedBy !== s.userId && s.role !== "owner") throw new UserError(t("decisions.service.otmenitPaketMozhetTot"), 409);
    if (a.status !== "approved" || a.executedAt || (a.undoUntil && a.undoUntil <= now)) { alreadyDone++; continue; }
    const expired = a.expiresAt != null && a.expiresAt <= now;
    const [row] = await tx.update(A).set({
      status: expired ? "expired" : "pending", decidedBy: null, decidedVia: null, decidedAt: null, batchKey: null, undoUntil: null, editedPayload: null,
      ...(expired ? { closedReason: "Срок вышел", decidedVia: "system" as const, decidedAt: now } : {}),
    }).where(eq(A.id, a.id)).returning();
    await audit(tx, row, { status: ["approved", row.status], batchKey: [batchKey, null] }, actor, "undo");
    restored++;
  }
  return { restored, alreadyDone };
}

// ------------------------------------------------------------------ snooze, hand over

export function snoozeUntil(preset: SnoozePreset, now = new Date()): Date {
  if (typeof preset === "object") return preset.until;
  const nine = (d: Date) => fromZonedTime(`${formatInTimeZone(d, TZ, "yyyy-MM-dd")}T09:00:00`, TZ);
  if (preset === "tomorrow") return nine(addRigaDays(now, 1));
  // Next Monday (a Monday today also goes to the next one).
  const dow = Number(formatInTimeZone(now, TZ, "i")); // 1 = Monday … 7 = Sunday
  return nine(addRigaDays(now, 8 - dow));
}

export async function snoozeApproval(tx: Tx, id: string, preset: SnoozePreset, actor: Actor, now = new Date()): Promise<Approval> {
  const a = await lockApproval(tx, id);
  if (a.status !== "pending") throw new UserError(t("decisions.service.uzheNeZhdetResheniya2"), 409);
  await assertMayHandle(a, actor.id, { now });
  const until = snoozeUntil(preset, now);
  if (until.getTime() <= now.getTime()) throw new UserError(t("decisions.service.ukazhiteVremyaVBuduschem"));
  const [row] = await tx.update(A).set({ snoozedUntil: until }).where(eq(A.id, id)).returning();
  await audit(tx, row, { snoozedUntil: [a.snoozedUntil?.toISOString() ?? null, until.toISOString()] }, actor, "update");
  return row;
}

export async function handOverApproval(tx: Tx, id: string, toUserId: string, actor: Actor, now = new Date()): Promise<ApprovalResult> {
  const a = await lockApproval(tx, id);
  if (a.status !== "pending") throw new UserError(t("decisions.service.uzheNeZhdetResheniya2"), 409);
  await assertMayHandle(a, actor.id, { now });
  const policy = await getApprovalPolicy();
  const to = await sessionOf(toUserId);
  if (!to) throw new UserError(t("decisions.service.etotSotrudnikOtklyuchen"), 409);
  if (!canDecide(policy, to, a, now)) throw new UserError(t("decisions.service.peredatMozhnoTolkoTomu"), 409);
  const [row] = await tx.update(A).set({ assigneeUserId: toUserId, assigneeRole: null, snoozedUntil: null }).where(eq(A.id, id)).returning();
  await audit(tx, row, { assigneeUserId: [a.assigneeUserId, toUserId] }, actor, "update");
  const notificationIds = await notify(tx, { to: toUserId, kind: "approval_requested", entity: { type: "approval", id }, title: `Вам передали решение: ${row.title}`, body: row.summary, actorId: actor.id ?? null, actions: telegramActions(row), dedupeKey: `approval:${id}:handover:${toUserId}` });
  return { ...row, notificationIds };
}

// ------------------------------------------------------------------ execution and sweeps

/**
 * Carry out an approved decision, once. Claims the row first (at-most-once); a failure keeps `exec_error` so that
 * «Решения» shows it as a failure with «Повторить». Returns what happened.
 */
export async function settleApproval(id: string, now = new Date()): Promise<"done" | "waiting" | "skipped" | "failed"> {
  const [claimed] = await db().update(A).set({ executedAt: now, execError: null })
    .where(and(eq(A.id, id), eq(A.status, "approved"), isNull(A.executedAt), isNull(A.execError), or(isNull(A.undoUntil), lte(A.undoUntil, now)))).returning();
  if (!claimed) {
    const [a] = await db().select({ s: A.status, u: A.undoUntil, e: A.executedAt }).from(A).where(eq(A.id, id));
    return a && a.s === "approved" && !a.e && a.u && a.u > now ? "waiting" : "skipped";
  }
  const spec = kindSpec(claimed.kind);
  if (!spec.run) return "done";
  // The object changed between the decision and the execution (batch undo window): never carry out what nobody saw.
  if (await isStale(claimed)) {
    await db().update(A).set({ executedAt: null, execError: "Объект изменился после утверждения: ничего не выполнено. Откройте и отправьте заново." }).where(eq(A.id, id));
    return "failed";
  }
  try {
    const [u] = claimed.decidedBy ? await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, claimed.decidedBy)) : [];
    await spec.run(claimed, { actorName: u?.name ?? null, actorId: claimed.decidedBy, via: claimed.decidedVia });
    return "done";
  } catch (e) {
    // critic P1-2: never a raw message (tokens, URLs) in «Решения»
    await db().update(A).set({ executedAt: null, execError: safeMessage(e, [], 500) }).where(eq(A.id, id));
    return "failed";
  }
}

/** «Повторить» after a failed execution. */
export async function retryApproval(id: string): Promise<"done" | "waiting" | "skipped" | "failed"> {
  const [cur] = await db().select({ kind: A.kind }).from(A).where(eq(A.id, id));
  if (cur && isAdsAction(cur.kind)) throw new UserError(t("decisions.service.izmenenieVKabineteNe"), 409);
  await db().update(A).set({ execError: null }).where(and(eq(A.id, id), eq(A.status, "approved"), isNull(A.executedAt)));
  return settleApproval(id);
}

/** Pending approvals whose term ran out → «Истекло» (never executed). */
export async function expireApprovals(now = new Date()): Promise<number> {
  const due = await db().select({ id: A.id }).from(A).where(and(eq(A.status, "pending"), lte(A.expiresAt, now)));
  let n = 0;
  for (const { id } of due) {
    await withTx(async (tx) => {
      const [a] = await tx.select().from(A).where(eq(A.id, id)).for("update");
      if (a && a.status === "pending") {
        const row = await expireOne(tx, a, now, "Срок вышел: никто не решил вовремя");
        if (row.status === "expired") {
          n++;
          if (a.requestedBy) await notify(tx, { to: a.requestedBy, kind: "watcher_update", entity: { type: "approval", id }, title: `Истекло: ${a.title}`, body: "Никто не решил вовремя, ничего не выполнено.", dedupeKey: `approval:${id}:expired` });
        }
      }
    });
  }
  return n;
}

/** What the worker calls every minute (and tests call as «drain»): expire, then carry out what is due. */
export async function sweepApprovals(now = new Date()): Promise<{ expired: number; settled: number; failed: number }> {
  const expired = await expireApprovals(now);
  const due = await db().select({ id: A.id }).from(A).where(and(eq(A.status, "approved"), isNull(A.executedAt), isNull(A.execError), or(isNull(A.undoUntil), lte(A.undoUntil, now))));
  let settled = 0, failed = 0;
  for (const { id } of due) {
    const r = await settleApproval(id, now);
    if (r === "done") settled++; else if (r === "failed") failed++;
  }
  return { expired, settled, failed };
}

// ------------------------------------------------------------------ session-level wrappers (web, Telegram)

/** Decide in its own transaction, deliver notifications, carry out. The one call for buttons of the web and the bot. */
export async function decide(session: Pick<Session, "userId">, id: string, decision: "approve" | "reject", opts: DecideOptions & { comment?: string } = {}): Promise<DecideResult & { settled: string }> {
  const r = await withTx((tx) => decideApproval(tx, id, decision, userActor(session.userId), opts.comment, opts));
  await deliverMany(r.notificationIds);
  const settled = r.outcome === "approved" ? await settleApproval(id) : "skipped";
  // 10 «Да» подряд по одной функции → карточка «Решать такое без меня?» (никогда не роняет решение)
  if (r.outcome === "approved" && r.kind !== "rule.level_change") await (await import("@/lib/decisions/level-change")).afterYes([id]);
  return { ...r, settled };
}

export async function decideBatch(session: Pick<Session, "userId">, ids: string[], via: "batch" | "telegram" = "batch"): Promise<BatchResult> {
  const r = await withTx((tx) => batchApprove(tx, ids, userActor(session.userId), { via }));
  await (await import("@/lib/decisions/level-change")).afterYes(r.approved.map((a) => a.id));
  return r;
}

/** Sessions of people who may decide: used to fill the «Передать» menu. */
export async function handoverCandidates(a: Approval, excludeUserId: string): Promise<{ id: string; name: string }[]> {
  const policy = await getApprovalPolicy();
  const ids = (await approversOf({ ...a, assigneeUserId: null, assigneeRole: null }, policy, new Date())).filter((u) => u !== excludeUserId);
  if (!ids.length) return [];
  const rows = await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, ids));
  return rows;
}

export { delegateAllows };
