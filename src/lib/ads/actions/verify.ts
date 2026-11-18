/**
 * Проверка эффекта (M3-4, MARKETING-PLAN H.3 `marketing.cards.verify`). For every applied cabinet action of a person: 3 and 7 days
 * after, the window «до» of the same length vs «после» on the campaign of the object (pausing a group should make the campaign
 * cheaper), with the same before/after logic as the ads history (`backtest`, `windowsAround`): `better` / `worse` / `unclear` /
 * `too_little_data`. The verdict goes to the action (`verify_3d` / `verify_7d`), to its card and to the journal; Telegram type 5;
 * `worse` → a card «Вернуть как было?» (the revert itself is a new decision in the panel). At 7 days a `better` / `worse` verdict
 * becomes a lesson candidate (`content.lesson`, the owner turns it on) — never a rule by itself.
 */
import { and, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAction, VerifyResult } from "@/lib/db/schema";
import { backtest, windowsAround, BACKTEST_RU, type DailyRow } from "../core";
import { loadAdRows } from "../repo";
import { requestApproval } from "@/lib/approvals/service";
import { deliverMany } from "@/lib/notify";
import { mutate, withTx } from "@/lib/mutate";

const A = schema.adsActions;
const VERIFY_KINDS = ["pause", "budget", "resume", "keyword_pause", "negative_add", "revert"] as const;

const day = (d: Date) => d.toISOString().slice(0, 10);

export function verdictLine(v: VerifyResult): string {
  const b = v.before, a = v.after;
  const cpa = (x: Record<string, number>) => (x.cpa == null || !Number.isFinite(x.cpa) ? "—" : `${String(x.cpa).replace(".", ",")} €`);
  return `${BACKTEST_RU[v.verdict]}: цена заявки по кампании ${cpa(b)} → ${cpa(a)}, заявок ${b.results ?? 0} → ${a.results ?? 0}, потрачено ${String(b.spend ?? 0).replace(".", ",")} € → ${String(a.spend ?? 0).replace(".", ",")} € (окна по ${v.days} дн.). Это наблюдение: в те же дни менялись спрос и другие объявления.`;
}

export async function verifyOne(a: AdsAction, days: 3 | 7, now = new Date()): Promise<VerifyResult> {
  const at = day(a.executedAt ?? a.createdAt);
  const w = windowsAround(at, days);
  const rows: DailyRow[] = (await loadAdRows({ biz: a.business ? [a.business] : [], unassigned: a.business == null }, w.before.from, w.after.to))
    .filter((r) => (a.campaignExternalId ? r.campaignId === a.campaignExternalId : true));
  const res = backtest(rows, w.before, w.after, "leads");
  const m = res.metrics;
  return {
    at: now.toISOString(), days, metric: "cpl_campaign", verdict: res.verdict,
    before: { spend: m.before.spend, results: m.before.results, cpa: m.before.cpa ?? NaN, days: m.before.days },
    after: { spend: m.after.spend, results: m.after.results, cpa: m.after.cpa ?? NaN, days: m.after.days },
    window: { before: [w.before.from, w.before.to], after: [w.after.from, w.after.to] }, note: m.changePct != null ? `изменение цены ${m.changePct} %` : "",
  };
}

async function revertOfferCard(a: AdsAction, v: VerifyResult, now: Date) {
  if (!a.business) return;
  const [o] = await db().select({ name: schema.adsObjects.name }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, a.platform), eq(schema.adsObjects.externalId, a.targetExternalId)));
  await db().insert(schema.marketingCards).values({
    business: a.business, ruleKey: "VERIFY_WORSE", source: "rule", objectPlatform: a.platform, objectExternalId: a.targetExternalId, objectName: o?.name ?? a.targetExternalId,
    title: "Вернуть как было?", observation: verdictLine(v),
    evidence: { window: { from: v.window.before[0], to: v.window.after[1] }, sufficiency: "enough", facts: [
      { key: "cpa_before", label: "Цена заявки до", value: Number.isFinite(v.before.cpa) ? Math.round(v.before.cpa * 100) : 0, unit: "cents", money: true },
      { key: "cpa_after", label: "Цена заявки после", value: Number.isFinite(v.after.cpa) ? Math.round(v.after.cpa * 100) : 0, unit: "cents", money: true },
      { key: "leads_before", label: "Заявок до", value: v.before.results ?? 0, unit: "count" }, { key: "leads_after", label: "Заявок после", value: v.after.results ?? 0, unit: "count" },
    ] },
    proposal: { action: "Вернуть как было", kind: "check", topic: "money", risk: "Откат тоже правка: для бюджета он может ещё раз сбросить обучение." },
    confidence: "medium", urgency: "normal", priorityScore: 50, status: "active", dedupeKey: `verify:revert:${a.id}`, shownOn: day(now), expiresAt: new Date(now.getTime() + 7 * 86_400_000),
    actionId: a.id, verify: { [`d${v.days}`]: v },
  }).onConflictDoNothing();
}

async function lessonCandidate(a: AdsAction, v: VerifyResult) {
  if (v.verdict !== "better" && v.verdict !== "worse") return;
  const what = a.kind === "pause" ? "пауза группы/объявления" : a.kind === "budget" ? "смена бюджета" : a.kind === "resume" ? "включение" : a.kind === "negative_add" ? "минус-слово" : a.kind;
  const rule = `Наблюдение по рекламе: ${what} — ${verdictLine(v)}`.slice(0, 400);
  await withTx(async (tx) => {
    const [ex] = await tx.select().from(schema.designLessons).where(and(eq(schema.designLessons.area, "ads"), eq(schema.designLessons.rule, rule)));
    if (ex) return;
    const [row] = await tx.insert(schema.designLessons).values({ business: a.business, scope: "brand", area: "ads", rule, evidence: { source: "ads_action", actionId: a.id, verify: v }, signalCount: 1, status: "candidate" }).returning();
    const ap = await requestApproval(tx, {
      kind: "content.lesson", entity: { type: "design_lesson", id: row.id }, business: a.business, title: `Урок по рекламе: ${what}`, summary: rule,
      payload: { lessonId: row.id, source: "ads_action" }, preview: { "Наблюдение": rule }, checks: [{ label: "Окна до и после считал код", ok: true }, { label: "Выборка небольшая: это наблюдение, не закон", ok: false }],
      risk: "low", reversible: true, requestedBy: null, dedupeKey: `content.lesson:ads_action:${a.id}`,
    });
    await tx.update(schema.designLessons).set({ approvalId: ap.id }).where(eq(schema.designLessons.id, row.id));
    await deliverMany(ap.notificationIds).catch(() => undefined);
  });
}

/** The daily run (engine rule `marketing.cards.verify`): due 3-day and 7-day checks of the last 30 days. */
export async function runVerify(now = new Date()): Promise<{ checked: number; worse: number }> {
  let checked = 0, worse = 0;
  for (const days of [3, 7] as const) {
    const col = days === 3 ? A.verify3d : A.verify7d;
    const due = await db().select().from(A).where(and(
      inArray(A.status, ["ok", "reverted"]), inArray(A.kind, [...VERIFY_KINDS]), eq(A.initiator, "user"), isNull(col),
      lte(A.executedAt, new Date(now.getTime() - days * 86_400_000)), gt(A.executedAt, new Date(now.getTime() - 30 * 86_400_000)),
    ));
    for (const a of due) {
      const v = await verifyOne(a, days, now);
      const [row] = await db().update(A).set(days === 3 ? { verify3d: v } : { verify7d: v }).where(and(eq(A.id, a.id), isNull(col))).returning();
      if (!row) continue;
      checked++;
      if (a.cardId) await db().update(schema.marketingCards).set({ verify: sql`coalesce(${schema.marketingCards.verify}, '{}'::jsonb) || ${JSON.stringify({ [`d${days}`]: v })}::jsonb` }).where(eq(schema.marketingCards.id, a.cardId));
      await withTx((tx) => mutate(tx, { entityType: "ads_action", entityId: a.id, actor: { kind: "system" }, changes: { [`verify_${days}d`]: [null, v.verdict] } })).catch(() => undefined);
      if (a.business) {
        const { sendMarketing } = await import("@/lib/marketing/notify/send");
        const T = await import("@/lib/marketing/notify/templates");
        const [o] = await db().select({ name: schema.adsObjects.name }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, a.platform), eq(schema.adsObjects.externalId, a.targetExternalId)));
        await sendMarketing({ ...T.resultFollowUp(a.business, { objectName: o?.name ?? a.targetExternalId, platform: a.platform, days, verdict: v.verdict, line: verdictLine(v) }), business: a.business, dedupeKey: `mkt:verify:${a.id}:${days}`, entity: { type: "ads_action", id: a.id }, now }).catch(() => undefined);
      }
      if (v.verdict === "worse" && a.kind !== "revert") { worse++; await revertOfferCard(a, v, now); }
      if (days === 7) await lessonCandidate(a, v).catch(() => undefined);
    }
  }
  return { checked, worse };
}

/** Journal of decisions: what was applied, by whom, with what result (M3-4 acceptance: every applied card has a 7-day verdict). */
export async function decisionJournal(businesses: ("polar" | "homestory")[], o: { includeUnassigned?: boolean; limit?: number } = {}) {
  if (!businesses.length && !o.includeUnassigned) return [];
  const rows = await db().select().from(A).where(and(
    sql`(${businesses.length ? inArray(A.business, businesses) : sql`false`} or ${o.includeUnassigned ? isNull(A.business) : sql`false`})`,
    inArray(A.status, ["ok", "failed", "unknown", "reverted", "sent", "cancelled"]),
  )).orderBy(sql`${A.createdAt} desc`).limit(o.limit ?? 100);
  return rows;
}
