/**
 * «Подготовить решение» (M3-1 / M3-3): a person (owner, manager of the business) asks for one cabinet change; the server builds the
 * preview «было → станет» from the database, checks the limits, and writes an `ads.*` approval plus its `ads_actions` row (`queued`).
 * Nothing touches the cabinet here. Rules: the object's business must be the person's (P0-2: an unassigned / shared object → owner
 * only, the approval has `business = null` so only the owner decides); the author never approves their own request (approvals);
 * a manager approves within `approveLimitCents` (amount = money per month the change brings back / adds).
 */
import { and, eq, gt, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAction, AdsActionKind, AdsObject, AdsObjectState, Approval, Business, MarketingCard } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { NotFound, UserError } from "@/lib/crm/errors";
import { deliverMany } from "@/lib/notify";
import { mutate, userActor, withTx, type Actor, type Tx } from "@/lib/mutate";
import { BIZ } from "@/lib/scope";
import { requestApproval } from "@/lib/approvals/service";
import type { ApprovalResult } from "@/lib/approvals/types";
import { insertAction } from "./journal";
import { APPROVAL_KIND, ACTION_OF_KIND, isPaused, perDayPerMonth, planAction, type Plan } from "./model";
import { requestHashOf, requestKeyFor } from "./model-hash";
import { planInputs } from "./context";
import { assertActionsEnabled, accountByExternal } from "./platform";
import { mutationGate } from "./arming";
import { isStopped } from "./killswitch";

export type PrepareInput =
  | { objectId: string; kind: "pause" | "resume" | "keyword_pause"; untilHours?: number | null; cardId?: string | null; why?: string }
  | { objectId: string; kind: "budget"; budgetDailyCents: number; cardId?: string | null; why?: string }
  | { objectId: string; kind: "negative_add"; text: string; matchType: "PHRASE" | "EXACT"; level: "campaign" | "ad_group" | "shared_set"; cardId?: string | null; why?: string }
  | { revertOf: string; kind: "revert"; why?: string };

export type Prepared = { approvalId: string; actionId: string; plan: Plan; preview: Record<string, unknown> };

const STATUS_RU = (s: string | null | undefined) => (isPaused(s) ? "Пауза" : (s ?? "").toUpperCase() === "ACTIVE" || (s ?? "").toUpperCase() === "ENABLED" ? "Активно" : s ?? "—");
const LEVEL_RU: Record<string, string> = { campaign: "кампания", adset: "группа объявлений", ad_group: "группа объявлений", ad: "объявление", keyword: "ключевое слово" };
const PLATFORM_RU: Record<string, string> = { meta: "Meta", google: "Google" };
const eur = (c: number) => `${(c / 100).toFixed(2).replace(".", ",").replace(",00", "")} €`;

/** May this person propose an action on this object? (P0-2: no business → owner only.) */
export function mayPropose(s: Session, obj: Pick<AdsObject, "business">): boolean {
  if (obj.business == null) return s.role === "owner";
  return can(s, "ads.propose", { business: obj.business });
}

export async function loadObject(s: Session, objectId: string): Promise<AdsObject> {
  const [o] = await db().select().from(schema.adsObjects).where(eq(schema.adsObjects.id, objectId));
  if (!o || o.removedAt) throw new NotFound("Объект кабинета не найден.");
  if (!mayPropose(s, o)) throw new UserError(o.business == null ? "Объект не привязан к бизнесу: решает только владелец." : "Предлагать изменения могут владелец и менеджер этого бизнеса.", 403);
  return o;
}

function afterFor(input: PrepareInput, obj: AdsObject): { kind: AdsActionKind; before: AdsObjectState; after: AdsObjectState } {
  switch (input.kind) {
    case "pause": case "keyword_pause": return { kind: input.kind, before: { status: obj.status }, after: { status: "PAUSED" } };
    case "resume": return { kind: "resume", before: { status: obj.status }, after: { status: obj.platform === "google" ? "ENABLED" : "ACTIVE" } };
    case "budget": return { kind: "budget", before: { budgetDailyCents: obj.budgetDailyCents }, after: { budgetDailyCents: Math.round(input.budgetDailyCents) } };
    case "negative_add": return { kind: "negative_add", before: {}, after: { text: input.text.trim().slice(0, 80), matchType: input.matchType, level: input.level } };
    default: throw new UserError("Неизвестное действие.", 422);
  }
}

/** Preview rows for ApprovalCard (`preview.rows`) and the full BeforeAfter. */
export function previewOf(obj: Pick<AdsObject, "name" | "level" | "platform" | "business">, kind: AdsActionKind, before: AdsObjectState, after: AdsObjectState, plan: Plan, extra: { untilHours?: number | null; affected?: { name: string; business: Business | null }[]; revertNote?: string } = {}): Record<string, unknown> {
  const rows: [string, string][] = [];
  if (after.status !== undefined) rows.push(["Статус", `${STATUS_RU(before.status)} → ${STATUS_RU(after.status)}`]);
  if (after.budgetDailyCents != null) {
    const b = before.budgetDailyCents ?? 0, a = after.budgetDailyCents;
    const pct = b > 0 ? Math.round(((a - b) / b) * 100) : 0;
    rows.push(["Бюджет в день", `${eur(b)} → ${eur(a)} (${a >= b ? "+" : ""}${eur(a - b)}, ${pct >= 0 ? "+" : ""}${pct} %)`]);
    rows.push(["≈ в месяц", `${perDayPerMonth(b).month} → ${perDayPerMonth(a).month}`]);
  }
  if (kind === "negative_add") rows.push(["Добавим минус-слово", `«${after.text}» (${after.matchType === "EXACT" ? "точное" : "фразовое"})`]);
  if (extra.untilHours) rows.push(["Срок", `${extra.untilHours} ч, затем вернётся само (если ничего не менялось)`]);
  if (plan.amountCents != null) rows.push(["Деньги в месяц", eur(plan.amountCents)]);
  return {
    rows, object: { name: obj.name, level: LEVEL_RU[obj.level] ?? obj.level, platform: PLATFORM_RU[obj.platform] ?? obj.platform },
    before, after, warnings: plan.warnings, deltaDailyCents: plan.deltaDailyCents, risk: plan.risk,
    affected: extra.affected ?? [{ name: obj.name, business: obj.business }],
    note: extra.revertNote ?? (kind === "budget" ? "Вступит в силу сразу. Смена бюджета может сбросить обучение." : kind === "pause" || kind === "keyword_pause" ? "Вступит в силу сразу. Вернуть можно кнопкой «Вернуть как было»." : "Вступит в силу сразу."),
  };
}

const titleOf = (obj: Pick<AdsObject, "name" | "platform" | "business">, kind: AdsActionKind, after: AdsObjectState) => {
  const biz = obj.business ? BIZ[obj.business]?.name ?? obj.business : "Не распределено";
  const what = kind === "pause" || kind === "keyword_pause" ? "пауза" : kind === "resume" ? "включить" : kind === "budget" ? `бюджет ${eur(after.budgetDailyCents ?? 0)} в день` : kind === "negative_add" ? `минус-слово «${after.text}»` : "вернуть как было";
  return `${biz} · ${PLATFORM_RU[obj.platform] ?? obj.platform} «${obj.name.slice(0, 60)}»: ${what}`;
};

/**
 * M3 review: `requestApproval` refreshes a pending approval of the same (kind, object) IN PLACE — an approver with the old card open
 * (or the Telegram «Да, пауза» under the old message) would then approve a payload they never saw (another budget, another author).
 * For cabinet actions the old approval is closed as «superseded» and a NEW one (new id) is asked; old buttons answer «уже решено».
 */
async function supersedePending(tx: Tx, kind: string, objectId: string, by: string, now: Date) {
  const old = await tx.select().from(schema.approvals).where(and(eq(schema.approvals.kind, kind), eq(schema.approvals.entityType, "ads_object"), eq(schema.approvals.entityId, objectId), eq(schema.approvals.status, "pending"))).for("update");
  for (const ap of old) {
    await tx.update(schema.approvals).set({ status: "superseded", closedReason: "Подготовлено заново с новыми данными", decidedAt: now, decidedBy: by, decidedVia: "web" }).where(and(eq(schema.approvals.id, ap.id), eq(schema.approvals.status, "pending")));
    await tx.update(schema.notifications).set({ resolvedAt: now }).where(and(eq(schema.notifications.entityType, "approval"), eq(schema.notifications.entityId, ap.id)));
    await tx.update(schema.adsActions).set({ status: "cancelled", errorRedacted: "Решение подготовлено заново" }).where(and(eq(schema.adsActions.approvalId, ap.id), eq(schema.adsActions.status, "queued")));
    await mutate(tx, { entityType: "approval", entityId: ap.id, actor: userActor(by), changes: { status: ["pending", "superseded"] } });
  }
}

/** Attach / replace the queued action of an approval (requestApproval refreshes an existing pending approval of the same object). */
async function attachAction(tx: Tx, ap: Approval, values: Omit<typeof schema.adsActions.$inferInsert, "id" | "prevHash" | "hash" | "seq" | "approvalId" | "requestKey">): Promise<AdsAction> {
  const key = requestKeyFor(`appr:${ap.id}`, values.kind, values.platform, values.targetExternalId, values.after ?? {});
  const [same] = await tx.select().from(schema.adsActions).where(eq(schema.adsActions.requestKey, key));
  if (same) return same;
  await tx.update(schema.adsActions).set({ status: "cancelled", errorRedacted: "Решение переподготовлено" }).where(and(eq(schema.adsActions.approvalId, ap.id), eq(schema.adsActions.status, "queued")));
  return insertAction(tx, { ...values, approvalId: ap.id, requestKey: key });
}

export async function prepareAction(s: Session, input: PrepareInput, now = new Date()): Promise<Prepared> {
  if (input.kind === "revert") return prepareRevert(s, input.revertOf, input.why, now);
  const obj = await loadObject(s, input.objectId);
  await assertActionsEnabled(obj.platform);
  if ("untilHours" in input && input.untilHours != null && (!Number.isFinite(input.untilHours) || input.untilHours < 1 || input.untilHours > 24 * 30)) throw new UserError("Срок паузы: от 1 часа до 30 дней.", 422);
  const { kind, before, after } = afterFor(input, obj);
  if (kind === "keyword_pause" && obj.level !== "keyword") throw new UserError("Пауза ключа — только для ключевого слова.", 422);
  if (kind === "budget" && obj.level === "ad") throw new UserError("У объявления нет своего бюджета.", 422);
  if (kind === "negative_add") {
    if (obj.platform !== "google") throw new UserError("Минус-слова есть только в Google Ads.", 422);
    const { negativeConflicts } = await import("../negatives");
    const c = await negativeConflicts(obj.business, after.text ?? "");
    if (c.length) throw new UserError(`Минус-слово «${after.text}» отрежет активные ключи: ${c.slice(0, 3).join(", ")}. Так не добавляем.`, 422);
  }
  if (kind !== "pause" && kind !== "keyword_pause" && (await isStopped(obj.business))) throw new UserError("Включён аварийный стоп: сейчас можно готовить только паузы.", 409);
  const account = await accountByExternal(obj.platform, obj.accountId);
  if (!account) throw new NotFound("Кабинет не найден.");
  const gate = await mutationGate(account, obj);
  if (gate.blocked) throw new UserError(gate.blocked, 409);
  const untilHours = "untilHours" in input ? input.untilHours ?? null : null;
  const plan = planAction(await planInputs(obj, kind, before, after, { now, untilHours }));
  if (plan.blockers.length) throw new UserError(plan.blockers.join(" "), 422);
  let card: MarketingCard | null = null;
  if (input.cardId) {
    const [c] = await db().select().from(schema.marketingCards).where(eq(schema.marketingCards.id, input.cardId));
    if (!c || c.business !== obj.business || !["active", "queued", "snoozed", "prepared"].includes(c.status)) throw new UserError("Карточка уже закрыта или относится к другому бизнесу.", 409);
    card = c;
  }
  const multi = obj.business == null || obj.budgetShared;
  const preview = previewOf(obj, kind, before, after, plan, { untilHours });
  const revertAt = untilHours ? new Date(now.getTime() + untilHours * 3_600_000) : null;
  const res = await withTx(async (tx) => {
    await supersedePending(tx, APPROVAL_KIND[kind], obj.id, s.userId, now);
    const ap = await requestApproval(tx, {
      kind: APPROVAL_KIND[kind] as `${string}.${string}`, entity: { type: "ads_object", id: obj.id }, title: titleOf(obj, kind, after),
      summary: (preview.rows as [string, string][]).map(([k, v]) => `${k}: ${v}`).join(" · "),
      payload: { actionKind: kind, after, untilHours, cardId: card?.id ?? null }, preview, risk: plan.risk, amountCents: plan.amountCents, requestedBy: s.userId,
      business: multi ? null : obj.business, why: input.why ?? card?.title ?? "", reversible: plan.reversible, entityVersion: obj.fingerprint,
      checks: [{ label: "Свежие данные: объект перечитаем перед отправкой", ok: true }, ...plan.warnings.map((w) => ({ label: w, ok: true }))], now,
    });
    const action = await attachAction(tx, ap, {
      business: obj.business, platform: obj.platform, accountId: obj.accountId, kind, targetLevel: obj.level, targetExternalId: obj.externalId, objectId: obj.id,
      campaignExternalId: obj.campaignExternalId, before, after, fingerprintBefore: obj.fingerprint, requestHash: requestHashOf({ kind, after, target: obj.externalId }),
      cardId: card?.id ?? null, initiator: "user", requestedBy: s.userId, status: "queued", revertAt, isTest: gate.isTest, createdAt: now,
    });
    if (card) await tx.update(schema.marketingCards).set({ status: "prepared", approvalId: ap.id }).where(eq(schema.marketingCards.id, card.id));
    return { ap, action };
  });
  await deliverMany(res.ap.notificationIds);
  return { approvalId: res.ap.id, actionId: res.action.id, plan, preview };
}

/** «Вернуть как было» (M3-7 RevertBar): the reverse step of an `ok` action, 30 days, only if the object did not change since. */
export const REVERT_DAYS = 30;
export async function revertBlocker(a: AdsAction, obj: AdsObject | null, now = new Date()): Promise<string | null> {
  if (a.status !== "ok") return "Вернуть можно только выполненное изменение.";
  if (a.kind === "negative_add") return "Минус-слово убирается в кабинете (удаление через API мы не делаем).";
  if (a.kind === "revert") return "Это уже возврат.";
  if (!a.executedAt || now.getTime() - a.executedAt.getTime() > REVERT_DAYS * 86_400_000) return `Вернуть можно в течение ${REVERT_DAYS} дней.`;
  if (!obj) return "Объект не найден.";
  if (a.fingerprintAfter && obj.fingerprint !== a.fingerprintAfter) return "С тех пор объект менялся (в кабинете или другим решением). Откатить автоматически нельзя — откройте в кабинете.";
  const later = await db().select({ id: schema.adsActions.id }).from(schema.adsActions).where(and(eq(schema.adsActions.platform, a.platform), eq(schema.adsActions.targetExternalId, a.targetExternalId), inArray(schema.adsActions.status, ["queued", "sent", "ok", "unknown"]), gt(schema.adsActions.createdAt, a.createdAt))).limit(1);
  if (later.length) return "После этого изменения по объекту было другое решение: откатить только это нельзя.";
  return null;
}

async function prepareRevert(s: Session, actionId: string, why: string | undefined, now: Date): Promise<Prepared> {
  const [a] = await db().select().from(schema.adsActions).where(eq(schema.adsActions.id, actionId));
  if (!a || !a.objectId) throw new NotFound("Изменение не найдено.");
  const obj = await loadObject(s, a.objectId);
  await assertActionsEnabled(obj.platform);
  const block = await revertBlocker(a, obj, now);
  if (block) throw new UserError(block, 409);
  const before = a.after, after = a.before;
  if (await isStopped(obj.business) && !isPaused(after.status)) throw new UserError("Включён аварийный стоп: возврат, который снова тратит деньги, сейчас невозможен.", 409);
  const account = await accountByExternal(obj.platform, obj.accountId);
  const gate = account ? await mutationGate(account, obj) : { blocked: "Кабинет не найден.", isTest: false };
  if (gate.blocked) throw new UserError(gate.blocked, 409);
  const plan = planAction(await planInputs(obj, "revert", before, after, { now, revertOfKind: a.kind }));
  if (plan.blockers.length) throw new UserError(plan.blockers.join(" "), 422);
  const preview = previewOf(obj, "revert", before, after, plan, { revertNote: "Откат тоже правка: для бюджета он может ещё раз сбросить обучение. Возвращаем только это изменение." });
  const res = await withTx(async (tx) => {
    await supersedePending(tx, "ads.revert", obj.id, s.userId, now);
    const ap = await requestApproval(tx, {
      kind: "ads.revert", entity: { type: "ads_object", id: obj.id }, title: titleOf(obj, "revert", after), summary: (preview.rows as [string, string][]).map(([k, v]) => `${k}: ${v}`).join(" · "),
      payload: { actionKind: "revert", revertOf: a.id, after }, preview, risk: plan.risk === "low" && plan.raisesSpend ? "medium" : plan.risk, amountCents: plan.amountCents, requestedBy: s.userId,
      business: obj.business == null || obj.budgetShared ? null : obj.business, why: why ?? "Вернуть как было", reversible: true, entityVersion: obj.fingerprint, now,
    });
    const action = await attachAction(tx, ap, {
      business: obj.business, platform: obj.platform, accountId: obj.accountId, kind: "revert", targetLevel: obj.level, targetExternalId: obj.externalId, objectId: obj.id,
      campaignExternalId: obj.campaignExternalId, before, after, fingerprintBefore: obj.fingerprint, requestHash: requestHashOf({ revertOf: a.id, after }),
      revertOf: a.id, cardId: a.cardId, initiator: "user", requestedBy: s.userId, status: "queued", isTest: gate.isTest, createdAt: now,
    });
    return { ap, action };
  });
  await deliverMany(res.ap.notificationIds);
  return { approvalId: res.ap.id, actionId: res.action.id, plan, preview };
}

/** «Перечитать и подготовить заново» (replaces «Переделать» / «Повторить» for `ads.*`): supersede and ask again with fresh data. */
export async function reprepare(tx: Tx, ap: Approval, actor: Actor): Promise<ApprovalResult> {
  const s = actor.id ? await (await import("@/lib/approvals/service")).assertMayHandle(ap, actor.id, { author: true }) : null;
  if (!s) throw new UserError("Нет доступа.", 403);
  const p = ap.payload as { actionKind?: AdsActionKind; after?: AdsObjectState; untilHours?: number | null; cardId?: string | null; revertOf?: string };
  await tx.update(schema.approvals).set({ status: "superseded", closedReason: "Перечитано и подготовлено заново", decidedAt: new Date(), decidedBy: s.userId, decidedVia: "web" }).where(eq(schema.approvals.id, ap.id));
  await tx.update(schema.notifications).set({ resolvedAt: new Date() }).where(and(eq(schema.notifications.entityType, "approval"), eq(schema.notifications.entityId, ap.id)));
  await mutate(tx, { entityType: "approval", entityId: ap.id, actor, changes: { status: ["pending", "superseded"] } });
  await tx.update(schema.adsActions).set({ status: "cancelled", errorRedacted: "Подготовлено заново" }).where(and(eq(schema.adsActions.approvalId, ap.id), eq(schema.adsActions.status, "queued")));
  if (p.cardId) await tx.update(schema.marketingCards).set({ status: "active", approvalId: null }).where(and(eq(schema.marketingCards.id, p.cardId), eq(schema.marketingCards.status, "prepared")));
  return { ...ap, notificationIds: [] };
}

/** Prepare again from the old approval's payload, after `reprepare` committed (fresh object, fresh limits). */
export async function prepareAgain(s: Session, ap: Approval): Promise<Prepared> {
  const p = ap.payload as { actionKind?: AdsActionKind; after?: AdsObjectState; untilHours?: number | null; cardId?: string | null; revertOf?: string };
  const kind = p.actionKind ?? ACTION_OF_KIND[ap.kind];
  if (kind === "revert" && p.revertOf) return prepareAction(s, { kind: "revert", revertOf: p.revertOf, why: ap.why });
  if (!ap.entityId) throw new UserError("Нет объекта.", 422);
  const a = p.after ?? {};
  if (kind === "budget") return prepareAction(s, { objectId: ap.entityId, kind, budgetDailyCents: a.budgetDailyCents ?? 0, cardId: p.cardId, why: ap.why });
  if (kind === "negative_add") return prepareAction(s, { objectId: ap.entityId, kind, text: a.text ?? "", matchType: (a.matchType as "PHRASE" | "EXACT") ?? "PHRASE", level: (a.level as "campaign") ?? "campaign", cardId: p.cardId, why: ap.why });
  return prepareAction(s, { objectId: ap.entityId, kind: kind as "pause" | "resume" | "keyword_pause", untilHours: p.untilHours ?? null, cardId: p.cardId, why: ap.why });
}

export { userActor };
