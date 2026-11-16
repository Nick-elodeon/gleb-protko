/**
 * История действий рекламного кабинета и «обучение»: журнал (бюджет, креатив, аудитория, плейсмент, ставка, расписание),
 * до/после (`ads_backtests`) и уроки с модерацией (кандидат → согласование `content.lesson` → владелец включает).
 * Без токена журнал ведут вручную; с токеном `ads_read` его наполнит синхронизация (отложено, см. DEFERRED.md).
 * До/после — наблюдение за окнами, не причина: в те же дни меняются спрос и сезон (формулировки в `core.ts`).
 */
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { requestApproval } from "../approvals";
import { UserError } from "../crm/errors";
import { deliverMany } from "../notify";
import { mutate, withTx, userActor } from "../mutate";
import { MANUAL_ACCOUNT } from "./import";
import { adScope, loadAdRows } from "./data";
import { BACKTEST_RU, backtest, resultKindOf, windowsAround, type BacktestVerdict, type DailyRow } from "./core";

export const ACTIVITY_CATEGORIES = { budget: "Бюджет", creative: "Креатив", audience: "Аудитория", placement: "Плейсмент", bid: "Ставка", schedule: "Расписание", status: "Включили или выключили", other: "Другое" } as const;
export type ActivityCategory = keyof typeof ACTIVITY_CATEGORIES;

export const ActivityInput = z.object({
  business: z.enum(["polar", "homestory"]).nullable().optional(),
  category: z.enum(Object.keys(ACTIVITY_CATEGORIES) as [ActivityCategory, ...ActivityCategory[]]),
  objectType: z.enum(["campaign", "ad", "account"]).default("campaign"),
  objectId: z.string().trim().max(200).optional(),
  objectName: z.string().trim().max(200).optional(),
  occurredAt: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  what: z.string().trim().min(3, "Напишите, что изменили").max(300),
});
export type ActivityInput = z.infer<typeof ActivityInput>;

const A = schema.adsActivity;
const visible = (s: Pick<Session, "businesses">) => or(inArray(A.business, s.businesses), s.businesses.length >= 2 ? isNull(A.business) : undefined);

export async function addActivity(s: Pick<Session, "userId" | "businesses">, raw: ActivityInput) {
  const i = ActivityInput.parse(raw);
  const business = i.business ?? (s.businesses.length === 1 ? s.businesses[0] : null);
  if (business && !s.businesses.includes(business)) throw new UserError("Нет доступа к этому бренду.", 403);
  if (!business && s.businesses.length < 2) throw new UserError("Выберите бренд.");
  const at = new Date(`${i.occurredAt.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + 86_400_000) throw new UserError("Дата изменения не может быть в будущем.");
  return withTx(async (tx) => {
    const [row] = await tx.insert(A).values({
      business, accountId: MANUAL_ACCOUNT, category: i.category, eventType: i.category, objectType: i.objectType, objectId: i.objectId || null, objectName: i.objectName || null,
      data: { what: i.what, manual: true }, occurredAt: at,
    }).returning();
    await mutate(tx, { entityType: "ads_activity", entityId: row.id, action: "create", actor: userActor(s.userId), changes: { изменение: [null, `${ACTIVITY_CATEGORIES[i.category]}: ${i.what.slice(0, 80)}`] } });
    return row;
  });
}

export async function listActivity(s: Pick<Session, "businesses">, limit = 50) {
  const rows = await db().select().from(A).where(visible(s)).orderBy(desc(A.occurredAt)).limit(limit);
  const ids = rows.map((r) => r.id);
  const tests = ids.length ? await db().select().from(schema.adsBacktests).where(inArray(schema.adsBacktests.activityId, ids)) : [];
  return rows.map((r) => ({ ...r, backtest: tests.find((t) => t.activityId === r.id) ?? null }));
}

/** До/после по записи журнала. Повтор пересчитывает ту же строку. */
export async function runBacktest(s: Pick<Session, "userId" | "businesses">, activityId: string, now = new Date()) {
  const [act] = await db().select().from(A).where(and(eq(A.id, activityId), visible(s)));
  if (!act) throw new UserError("Запись журнала не найдена.", 409);
  const at = act.occurredAt.toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const w = windowsAround(at, 7);
  const after = { from: w.after.from, to: w.after.to > today ? today : w.after.to };
  const scope = adScope(s, act.business ?? "all");
  const all = await loadAdRows(scope, w.before.from, after.to < after.from ? after.from : after.to);
  const rows: DailyRow[] = all.filter((r) => (act.objectType === "campaign" && act.objectId ? r.campaignId === act.objectId : act.objectType === "ad" && act.objectId ? r.adId === act.objectId : true));
  const res = after.to < after.from ? { verdict: "too_little_data" as BacktestVerdict, metrics: backtest([], w.before, after, "leads").metrics } : backtest(rows, w.before, after, resultKindOf(rows));
  return withTx(async (tx) => {
    await tx.delete(schema.adsBacktests).where(eq(schema.adsBacktests.activityId, activityId));
    const [row] = await tx.insert(schema.adsBacktests).values({
      business: act.business, activityId, objectId: act.objectId, beforeFrom: w.before.from, beforeTo: w.before.to, afterFrom: after.from, afterTo: after.to, metrics: res.metrics as never, verdict: res.verdict,
    }).returning();
    return row;
  });
}

/**
 * Кандидат урока из до/после: только «лучше» или «хуже» (не «неясно» и не «мало данных»). Идёт в «Решения» как `content.lesson`;
 * урок включает владелец. Формулировка — наблюдение, а не закон.
 */
export async function proposeLesson(s: Pick<Session, "userId" | "businesses">, backtestId: string) {
  const [bt] = await db().select().from(schema.adsBacktests).where(eq(schema.adsBacktests.id, backtestId));
  if (!bt || !bt.activityId) throw new UserError("Проверка не найдена.", 409);
  const [act] = await db().select().from(A).where(and(eq(A.id, bt.activityId), visible(s)));
  if (!act) throw new UserError("Запись журнала не найдена.", 409);
  if (bt.verdict !== "better" && bt.verdict !== "worse") throw new UserError(`Вердикт «${BACKTEST_RU[bt.verdict as BacktestVerdict]}»: урок из такого сравнения не делаем.`, 422);
  const m = bt.metrics as { before?: { cpa: number | null }; after?: { cpa: number | null }; changePct?: number | null };
  const what = String((act.data as { what?: string }).what ?? act.category);
  const rule = `Наблюдение по рекламе: «${what}» — цена результата ${m.before?.cpa ?? "—"} → ${m.after?.cpa ?? "—"} (${bt.verdict === "better" ? "стало лучше" : "стало хуже"}). Причина не доказана: в те же дни менялись спрос и сезон.`.slice(0, 400);
  return withTx(async (tx) => {
    const [ex] = await tx.select().from(schema.designLessons).where(and(eq(schema.designLessons.area, "ads"), eq(schema.designLessons.rule, rule)));
    if (ex) return ex;
    const [row] = await tx.insert(schema.designLessons).values({ business: act.business, scope: "brand", area: "ads", rule, evidence: { source: "ads_backtest", backtestId, activityId: act.id, metrics: bt.metrics }, signalCount: 1, status: "candidate" }).returning();
    const ap = await requestApproval(tx, {
      kind: "content.lesson", entity: { type: "design_lesson", id: row.id }, business: act.business, title: `Урок по рекламе: ${what.slice(0, 80)}`, summary: rule,
      payload: { lessonId: row.id, source: "ads_backtest" }, preview: { "Наблюдение": rule }, checks: [{ label: "Сравнение окон до и после считал код", ok: true }, { label: "Выборка небольшая: это наблюдение, не закон", ok: false }],
      risk: "low", reversible: true, requestedBy: null, dedupeKey: `content.lesson:ads:${bt.id}`,
    });
    await tx.update(schema.designLessons).set({ approvalId: ap.id }).where(eq(schema.designLessons.id, row.id));
    await deliverMany(ap.notificationIds).catch(() => undefined);
    return row;
  });
}

export async function listAdLessons(s: Pick<Session, "businesses">) {
  const L = schema.designLessons;
  const rows = await db().select().from(L).where(eq(L.area, "ads")).orderBy(desc(L.createdAt)).limit(50);
  return rows.filter((r) => (r.business ? s.businesses.includes(r.business) : s.businesses.length >= 2));
}

