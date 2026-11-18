/**
 * Manual weekly spend of a platform that has no API yet (Google until M2; M1-8, MARKETING-PLAN §5.8а, Р-9). Never in `expenses`, so it is
 * not counted twice; the screens say «введено вручную до {дата}». A period may not overlap an earlier entry of the same platform.
 * An entry that only partly falls into a screen period is pro-rated by days.
 */
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { assertCan } from "../auth/can";
import { UserError } from "../crm/errors";
import { mutate, userActor, withTx } from "../mutate";
import { sql } from "drizzle-orm";
import { daysBetween } from "./period";

const T = schema.marketingManualSpend;
/** Only Google until M2: «Деньги» and «Обзор» count manual spend of Google only (Meta has the API/CSV; a manual Meta entry would be lost or doubled). */
export const MANUAL_PLATFORMS = ["google"] as const;

export type ManualEntry = { periodFrom: string; periodTo: string; spendCents: number };

/** Pure: the part of the entries that falls into [from, to], by days. */
export function prorate(entries: ManualEntry[], from: string, to: string): { spendCents: number; lastTo: string | null } {
  let sum = 0, lastTo: string | null = null;
  for (const e of entries) {
    const a = e.periodFrom > from ? e.periodFrom : from, b = e.periodTo < to ? e.periodTo : to;
    if (a > b) continue;
    sum += (e.spendCents * daysBetween(a, b)) / daysBetween(e.periodFrom, e.periodTo);
    if (!lastTo || e.periodTo > lastTo) lastTo = e.periodTo;
  }
  return { spendCents: Math.round(sum), lastTo };
}

export async function manualSpendInRange(business: Business, platform: string, from: string, to: string): Promise<{ spendCents: number; lastTo: string | null }> {
  const rows = await db().select().from(T).where(and(eq(T.business, business), eq(T.platform, platform), lte(T.periodFrom, to), gte(T.periodTo, from)));
  return prorate(rows, from, to);
}

export async function manualSpendList(s: Session, business: Business, limit = 20) {
  assertCan(s, "ads.read", { business }, "Расход рекламы видят владелец и менеджер.");
  return db().select().from(T).where(eq(T.business, business)).orderBy(desc(T.periodTo)).limit(limit);
}

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const ManualSpendInput = z.object({
  business: z.enum(["polar", "homestory"]), platform: z.enum(MANUAL_PLATFORMS).default("google"),
  periodFrom: Day, periodTo: Day, spendCents: z.number().int().min(0).max(100_000_000), note: z.string().trim().max(200).default(""),
});

export async function saveManualSpend(s: Session, raw: unknown, today: string): Promise<typeof T.$inferSelect> {
  const p = ManualSpendInput.safeParse(raw);
  if (!p.success) throw new UserError("Проверьте даты и сумму: расход в евро, не отрицательный.", 422);
  const v = p.data;
  assertCan(s, "ads.propose", { business: v.business }, "Вводить расход могут владелец и менеджер этого бизнеса.");
  if (v.periodFrom > v.periodTo) throw new UserError("Начало периода позже конца.", 422);
  if (v.periodTo > today) throw new UserError("Расход вводится за прошедшие дни.", 422);
  if (daysBetween(v.periodFrom, v.periodTo) > 31) throw new UserError("Период не длиннее месяца: вводите по неделям.", 422);
  return withTx(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`manual_spend:${v.business}:${v.platform}`}))`);
    const clash = await tx.select({ id: T.id }).from(T).where(and(eq(T.business, v.business), eq(T.platform, v.platform), lte(T.periodFrom, v.periodTo), gte(T.periodTo, v.periodFrom))).limit(1);
    if (clash.length) throw new UserError("Этот период пересекается с уже введённым: расход посчитался бы дважды.", 409);
    const [row] = await tx.insert(T).values({ ...v, enteredBy: s.userId }).returning();
    await mutate(tx, { entityType: "marketing_manual_spend", entityId: row.id, actor: userActor(s.userId), changes: { spendCents: [null, v.spendCents], period: [null, `${v.periodFrom}…${v.periodTo}`] } });
    return row;
  });
}

export async function deleteManualSpend(s: Session, id: string): Promise<void> {
  const [row] = await db().select().from(T).where(eq(T.id, id));
  if (!row || !row.business) throw new UserError("Запись не найдена.", 409);
  assertCan(s, "ads.propose", { business: row.business }, "Удалять запись могут владелец и менеджер этого бизнеса.");
  await withTx(async (tx) => {
    await tx.delete(T).where(eq(T.id, id));
    await mutate(tx, { entityType: "marketing_manual_spend", entityId: id, actor: userActor(s.userId), changes: { spendCents: [row.spendCents, null] } });
  });
}
