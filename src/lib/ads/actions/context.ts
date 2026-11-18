/** Database facts for `planAction` (model.ts): recent actions, the business ceiling and its current sum of daily budgets. */
import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsActionKind, AdsObject, AdsObjectState } from "@/lib/db/schema";
import { resolveTargets } from "@/lib/marketing/targets";
import { DEFAULT_LIMITS, type PlanInput } from "./model";

const A = schema.adsActions;
const O = schema.adsObjects;
const DONE = ["sent", "ok", "unknown"] as const;

/** Sum of daily budgets that can spend now (CBO campaigns, ABO ad sets / ad groups; active only). */
export async function businessDailyCents(business: AdsObject["business"]): Promise<number> {
  if (!business) return 0;
  const [r] = await db().select({ s: sql<number>`coalesce(sum(${O.budgetDailyCents}), 0)::int` }).from(O).where(and(
    eq(O.business, business), isNull(O.removedAt), sql`upper(coalesce(${O.status}, '')) in ('ACTIVE','ENABLED')`, sql`${O.budgetDailyCents} is not null`,
    sql`((${O.level} = 'campaign' and ${O.budgetResource} in ('campaign','shared')) or (${O.level} in ('adset','ad_group') and ${O.budgetResource} = 'adset'))`,
  ));
  return r?.s ?? 0;
}

/** The daily budget that pays for this object: its own, or of its ad set, or of its campaign. */
export async function carryingDailyCents(obj: AdsObject): Promise<number | null> {
  if (obj.budgetDailyCents != null && obj.budgetResource !== "none") return obj.budgetDailyCents;
  const ids = [obj.parentExternalId, obj.campaignExternalId].filter((x): x is string => !!x && x !== obj.externalId);
  for (const id of ids) {
    const [p] = await db().select().from(O).where(and(eq(O.platform, obj.platform), eq(O.externalId, id)));
    if (p?.budgetDailyCents != null && p.budgetResource !== "none") return p.budgetDailyCents;
  }
  return null;
}

export async function planInputs(obj: AdsObject, kind: AdsActionKind, before: AdsObjectState, after: AdsObjectState, opts: { now: Date; excludeActionId?: string; untilHours?: number | null; revertOfKind?: AdsActionKind | null; initiator?: string | null }): Promise<PlanInput> {
  const now = opts.now;
  const recent = await db().select({ kind: A.kind, after: A.after, at: sql<Date>`coalesce(${A.executedAt}, ${A.sentAt}, ${A.createdAt})` }).from(A).where(and(
    eq(A.platform, obj.platform), eq(A.targetExternalId, obj.externalId), inArray(A.status, [...DONE]), gt(A.createdAt, new Date(now.getTime() - 14 * 86_400_000)),
    opts.excludeActionId ? ne(A.id, opts.excludeActionId) : sql`true`,
  )).orderBy(sql`coalesce(${A.executedAt}, ${A.sentAt}, ${A.createdAt}) desc`);
  const [hour] = obj.business ? await db().select({ n: sql<number>`count(*)::int` }).from(A).where(and(eq(A.business, obj.business), inArray(A.status, [...DONE]), gt(A.createdAt, new Date(now.getTime() - 3_600_000)), opts.excludeActionId ? ne(A.id, opts.excludeActionId) : sql`true`)) : [{ n: 0 }];
  const ceiling = obj.business ? (await resolveTargets(obj.business)).values.dailyCapCents : null;
  return {
    kind, revertOfKind: opts.revertOfKind ?? null, level: obj.level, before, after,
    carryingDailyCents: await carryingDailyCents(obj),
    multiBusiness: obj.business == null || obj.budgetShared === true,
    learning: obj.learningState === "learning",
    recentOnObject: recent.map((r) => ({ kind: r.kind, at: new Date(r.at), budget: r.kind === "budget" || (r.kind === "revert" && (r.after as AdsObjectState | null)?.budgetDailyCents != null) })),
    lastHourBiz: hour?.n ?? 0,
    businessDailyCents: await businessDailyCents(obj.business),
    ceilingCents: ceiling ?? null,
    untilHours: opts.untilHours ?? null,
    currency: (await db().select({ c: schema.adAccounts.currency }).from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, obj.platform), eq(schema.adAccounts.externalId, obj.accountId))))[0]?.c ?? null,
    initiator: opts.initiator ?? null,
    now, limits: DEFAULT_LIMITS,
  };
}
