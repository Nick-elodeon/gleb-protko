/**
 * Цели и допущения бизнеса (M0-4, MARKETING-PLAN §5.1; допущения A3/A5/A6/A7/B1 из 10-unit-economics §5).
 * Хранилище — `marketing_targets`, по строке на метрику и дату начала действия (`valid_from`); действует последняя строка не позже сегодня.
 *   cpl                          цена заявки, цель (target_cents)
 *   cost_per_booking / _measure  цена записи Polar / проведённого замера HomeStory, цель (target_cents)
 *   budget                       месячный бюджет, потолок в день, средний чек, маржа, стоимость выезда на замер (assumptions)
 * Значение, которое владелец не задал, показывается по умолчанию из таблицы допущений с пометкой «допущение» (`assumed = true`).
 * Права до запроса: читают владелец и менеджер своего бизнеса (`marketing.targets.read`), пишет владелец (`marketing.targets.write`).
 */
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { assertCan } from "../auth/can";
import { UserError } from "../crm/errors";
import { mutate, userActor, withTx } from "../mutate";
import { ymd } from "../time";

export const TARGET_FIELDS = ["cplCents", "costPerResultCents", "monthlyBudgetCents", "dailyCapCents", "avgCheckCents", "marginPct", "measureCostCents"] as const;
export type TargetField = (typeof TARGET_FIELDS)[number];
export type TargetValues = Record<TargetField, number | null>;
export type ResolvedTargets = { business: Business; values: TargetValues; /** true: значения нет в базе, показано допущение по умолчанию */ assumed: Record<TargetField, boolean>; resultMetric: "cost_per_booking" | "cost_per_measure"; validFrom: string | null };

/** Допущения по умолчанию (10-unit-economics §5: A1, A3, A5, A6, A7, B1). Не цели: цель цены заявки по умолчанию не задана. */
export const TARGET_DEFAULTS: Record<Business, TargetValues> = {
  polar: { cplCents: null, costPerResultCents: null, monthlyBudgetCents: 70_000, dailyCapCents: null, avgCheckCents: 3_400, marginPct: 65, measureCostCents: null },
  homestory: { cplCents: null, costPerResultCents: null, monthlyBudgetCents: 70_000, dailyCapCents: null, avgCheckCents: 120_000, marginPct: 40, measureCostCents: 2_000 },
};
const resultMetric = (b: Business) => (b === "polar" ? "cost_per_booking" : "cost_per_measure") as ResolvedTargets["resultMetric"];

const T = schema.marketingTargets;
const isoDay = /^\d{4}-\d{2}-\d{2}$/;

/** Последняя строка метрики не позже дня `asOf`. */
async function latest(business: Business, metric: string, asOf: string) {
  const [r] = await db().select().from(T).where(and(eq(T.business, business), eq(T.metric, metric as never), sql`${T.platform} is null`, lte(T.validFrom, asOf))).orderBy(desc(T.validFrom)).limit(1);
  return r ?? null;
}

export async function loadTargets(s: Session, business: Business, asOf = ymd(new Date())): Promise<ResolvedTargets> {
  assertCan(s, "marketing.targets.read", { business }, "Цели бизнеса видят владелец и менеджер этого бизнеса.");
  return resolveTargets(business, asOf);
}

/** Без проверки прав: для сводки, где права уже проверены. */
export async function resolveTargets(business: Business, asOf = ymd(new Date())): Promise<ResolvedTargets> {
  const [cpl, res, bud] = await Promise.all([latest(business, "cpl", asOf), latest(business, resultMetric(business), asOf), latest(business, "budget", asOf)]);
  const d = TARGET_DEFAULTS[business];
  const set: TargetValues = {
    cplCents: cpl?.targetCents ?? null, costPerResultCents: res?.targetCents ?? null, monthlyBudgetCents: bud?.monthlyBudgetCents ?? null,
    dailyCapCents: bud?.dailyCapCents ?? null, avgCheckCents: bud?.avgCheckCents ?? null, marginPct: bud?.marginPct ?? null, measureCostCents: bud?.assumptions?.measureCostCents ?? null,
  };
  const values = {} as TargetValues, assumed = {} as Record<TargetField, boolean>;
  for (const f of TARGET_FIELDS) { values[f] = set[f] ?? d[f]; assumed[f] = set[f] === null && d[f] !== null; }
  const validFrom = [cpl, res, bud].flatMap((r) => (r ? [r.validFrom] : [])).sort().at(-1) ?? null;
  return { business, values, assumed, resultMetric: resultMetric(business), validFrom };
}

const cents = (max: number) => z.number().int().min(0).max(max).nullable();
export const TargetsInput = z.object({
  cplCents: cents(1_000_000), costPerResultCents: cents(10_000_000), monthlyBudgetCents: cents(100_000_000), dailyCapCents: cents(10_000_000),
  avgCheckCents: cents(100_000_000), marginPct: z.number().min(0).max(100).nullable(), measureCostCents: cents(10_000_000),
});
export type TargetsInput = z.infer<typeof TargetsInput>;

/**
 * Сохранить цели на сегодня (повторное сохранение за день обновляет строки, история по `valid_from` остаётся). Только владелец.
 * Пустое значение = «не задано» (дальше действует допущение по умолчанию). Дневной потолок не больше месячного бюджета.
 */
export async function saveTargets(s: Session, business: Business, raw: unknown, asOf = ymd(new Date())): Promise<ResolvedTargets> {
  assertCan(s, "marketing.targets.write", { business }, "Менять цели может только владелец.");
  if (!isoDay.test(asOf)) throw new UserError("Неверная дата.");
  const p = TargetsInput.safeParse(raw);
  if (!p.success) throw new UserError("Проверьте значения: суммы не отрицательные, маржа от 0 до 100 %.", 422);
  const v = p.data;
  if (v.dailyCapCents !== null && v.monthlyBudgetCents !== null && v.dailyCapCents > v.monthlyBudgetCents) throw new UserError("Потолок в день не может быть больше бюджета на месяц.", 422);
  const before = await resolveTargets(business, asOf);
  await withTx(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`marketing_targets:${business}`}))`);
    const upsert = async (metric: string, vals: Partial<typeof T.$inferInsert>) => {
      const stamp = { ...vals, updatedBy: s.userId, updatedAt: new Date() };
      const upd = await tx.update(T).set(stamp).where(and(eq(T.business, business), eq(T.metric, metric as never), sql`${T.platform} is null`, eq(T.validFrom, asOf))).returning({ id: T.id });
      if (!upd.length) await tx.insert(T).values({ business, platform: null, metric: metric as never, validFrom: asOf, ...stamp });
    };
    await upsert("cpl", { targetCents: v.cplCents });
    await upsert(resultMetric(business), { targetCents: v.costPerResultCents });
    await upsert("budget", {
      monthlyBudgetCents: v.monthlyBudgetCents, dailyCapCents: v.dailyCapCents, avgCheckCents: v.avgCheckCents, marginPct: v.marginPct,
      assumptions: v.measureCostCents === null ? {} : { measureCostCents: v.measureCostCents },
    });
    const changes: Record<string, [unknown, unknown]> = {};
    for (const f of TARGET_FIELDS) if ((before.assumed[f] ? null : before.values[f]) !== v[f]) changes[f] = [before.assumed[f] ? null : before.values[f], v[f]];
    await mutate(tx, { entityType: "marketing_targets", entityId: business, actor: userActor(s.userId), changes });
  });
  return resolveTargets(business, asOf);
}
