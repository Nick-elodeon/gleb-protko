/**
 * Spend reconciliation (`ads.recon.daily`, M6-6, `08` §6.5):
 *   R1  ad-level spend vs campaign-level spend of the same cabinet and day (API), tolerance 0.5 %;
 *   R2  API vs the CSV upload for the same business and day, tolerance 1 %;
 *   R3  platform vs bank / invoices — needs the accountant's answer on VAT (shown as «нужны данные»);
 *   R4  currency without an exchange rate (not summed);
 *   R5  maturing: the last 28 (Meta) / 30 (Google) days are re-synced every night (info);
 *   R6  spend without a business — never in CPL / ROAS, the owner is alerted.
 * `reconStatus` is pure; `runRecon` upserts `ads_spend_recon` by (date, platform, account, check).
 */
import { and, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { ReconCheck } from "../db/schema/tracking";

export const TOLERANCE: Record<"R1" | "R2", number> = { R1: 0.5, R2: 1 };

export function reconStatus(a: number, b: number, tolPct: number): { diffPct: number; status: "ok" | "warn" | "fail" } {
  if (a === 0 && b === 0) return { diffPct: 0, status: "ok" };
  const base = Math.max(Math.abs(a), Math.abs(b));
  const diffPct = Math.round((Math.abs(a - b) / base) * 10_000) / 100;
  return { diffPct, status: diffPct <= tolPct ? "ok" : diffPct <= tolPct * 4 ? "warn" : "fail" };
}

type Row = typeof schema.adsSpendRecon.$inferInsert;
async function put(r: Row) {
  await db().insert(schema.adsSpendRecon).values(r).onConflictDoUpdate({
    target: [schema.adsSpendRecon.date, schema.adsSpendRecon.platform, schema.adsSpendRecon.accountId, schema.adsSpendRecon.check],
    set: { business: r.business, aCents: r.aCents, bCents: r.bCents, diffPct: r.diffPct, status: r.status, note: r.note, createdAt: new Date() },
  });
}

export async function runRecon(date: string): Promise<{ rows: number; problems: number }> {
  const S = schema.adsStatsDaily;
  let rows = 0, problems = 0;
  // R1: per cabinet and day, ad level vs campaign level (API rows only)
  const r1 = await db().select({
    platform: S.platform, accountId: S.accountId, business: sql<Business | null>`max(${S.business}::text)::business`,
    ad: sql<number>`coalesce(sum(${S.spendCents}) filter (where ${S.level} = 'ad'), 0)::int`,
    campaign: sql<number>`coalesce(sum(${S.spendCents}) filter (where ${S.level} = 'campaign'), 0)::int`,
    hasCampaign: sql<number>`count(*) filter (where ${S.level} = 'campaign')::int`,
  }).from(S).where(and(eq(S.date, date), eq(S.source, "api"))).groupBy(S.platform, S.accountId);
  for (const r of r1) {
    if (!r.hasCampaign) continue;
    const st = reconStatus(r.ad, r.campaign, TOLERANCE.R1);
    await put({ date, business: r.business, platform: r.platform, accountId: r.accountId, check: "R1", aCents: r.ad, bCents: r.campaign, diffPct: st.diffPct, status: st.status, note: st.status === "ok" ? "" : "Сумма по объявлениям не сходится с кампаниями: перезагрузите день (удалённые или пропущенные объявления)." });
    rows++; if (st.status !== "ok") problems++;
  }
  // R2: API vs CSV per business and day
  const api = await db().select({ business: S.business, cents: sql<number>`coalesce(sum(${S.spendCents}), 0)::int` }).from(S).where(and(eq(S.date, date), eq(S.level, "ad"), eq(S.source, "api"))).groupBy(S.business);
  const csv = await (await import("../ads/repo")).csvSpendByBusiness(date);
  for (const c of csv) {
    const a = api.find((x) => x.business === c.business);
    if (!a || !c.business) continue;
    const st = reconStatus(a.cents, c.cents, TOLERANCE.R2);
    await put({ date, business: c.business, platform: "meta", accountId: `csv:${c.business}`, check: "R2", aCents: a.cents, bCents: c.cents, diffPct: st.diffPct, status: st.status, note: st.status === "ok" ? "" : "Расход из API и из файла отличается больше чем на 1 %: проверьте выгрузку." });
    rows++; if (st.status !== "ok") problems++;
  }
  // R6: spend without a business
  const r6 = await db().select({ platform: S.platform, accountId: S.accountId, cents: sql<number>`coalesce(sum(${S.spendCents}), 0)::int` })
    .from(S).where(and(eq(S.date, date), eq(S.level, "ad"), isNull(S.business))).groupBy(S.platform, S.accountId);
  for (const r of r6) {
    if (r.cents <= 0) continue;
    await put({ date, business: null, platform: r.platform, accountId: r.accountId, check: "R6", aCents: r.cents, bCents: 0, diffPct: null, status: "fail", note: "Расход без бизнеса: не входит в цену заявки и отдачу. Привяжите кампании в «Подключениях»." });
    rows++; problems++;
  }
  return { rows, problems };
}

export type ReconView = { date: string; check: ReconCheck; platform: string; accountId: string; aCents: number | null; bCents: number | null; diffPct: number | null; status: string; note: string };

/** Rows of a business for the screen; R6 (no business) only for the owner (`withUnassigned`). */
export async function loadRecon(business: Business | null, from: string, to: string, withUnassigned = false): Promise<ReconView[]> {
  const R = schema.adsSpendRecon;
  const rows = await db().select().from(R).where(and(gte(R.date, from), lte(R.date, to))).orderBy(R.date);
  return rows.filter((r) => (r.business === business) || (withUnassigned && r.business === null))
    .map((r) => ({ date: r.date, check: r.check, platform: r.platform, accountId: r.accountId, aCents: r.aCents, bCents: r.bCents, diffPct: r.diffPct, status: r.status, note: r.note }));
}

export const RECON_INFO: { check: ReconCheck; text: string }[] = [
  { check: "R3", text: "Расход против банка и счетов: нужен ответ бухгалтера, включён ли НДС в расход платформы (вопрос в «Допущениях»)." },
  { check: "R4", text: "Расход в валюте без курса не входит в суммы (видно на экране «Деньги»)." },
  { check: "R5", text: "Последние 28 дней Meta и 30 дней Google каждую ночь пересчитываются: свежие цифры ещё меняются." },
];
