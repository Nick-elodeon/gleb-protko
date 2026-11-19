/**
 * Бюджет ИИ маркетинга по бизнесу и функции (M3-5, MARKETING-PLAN H.4, critic P2-13): `ai_runs.business` + `ai_runs.feature`.
 * Defaults: 10 € a month per business; inside it explanations 6 €, the weekly report 3 €, the chat 3 €, the AI analysis 3 € (fast model, 10 questions a
 * day). Over a limit the text comes from the template — the cards and the report keep working without AI. The owner overrides the
 * numbers in `settings` (`marketing.ai_budget`).
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { Business } from "@/lib/db/schema";

export type MarketingAiFeature = "marketing.explain" | "marketing.weekly" | "marketing.chat" | "marketing.creative" | "marketing.insights";
export type MarketingAiBudget = { monthlyCents: Record<Business, number>; byFeature: Record<MarketingAiFeature, number>; chatPerDay: number };
export const MARKETING_AI_DEFAULTS: MarketingAiBudget = {
  monthlyCents: { polar: 1000, homestory: 1000 },
  byFeature: { "marketing.explain": 600, "marketing.weekly": 300, "marketing.chat": 300, "marketing.creative": 300, "marketing.insights": 300 },
  chatPerDay: 10,
};

export async function marketingAiBudget(): Promise<MarketingAiBudget> {
  const rows = (await db().execute(sql`select value from settings where key = 'marketing.ai_budget' and business is null limit 1`)) as unknown as { value: Partial<MarketingAiBudget> }[];
  const v = rows[0]?.value ?? {};
  return { monthlyCents: { ...MARKETING_AI_DEFAULTS.monthlyCents, ...(v.monthlyCents ?? {}) }, byFeature: { ...MARKETING_AI_DEFAULTS.byFeature, ...(v.byFeature ?? {}) }, chatPerDay: v.chatPerDay ?? MARKETING_AI_DEFAULTS.chatPerDay };
}

const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 3 * 3_600_000); // Riga ≈ UTC+2/+3: generous start

export async function spentThisMonth(business: Business, feature?: MarketingAiFeature, now = new Date()): Promise<number> {
  const rows = (await db().execute(sql`select coalesce(sum(coalesce(cost_cents, reserved_cents, 0)), 0)::float as c from ai_runs
    where business = ${business} and created_at >= ${monthStart(now).toISOString()} and coalesce(feature, '') like 'marketing.%' ${feature ? sql`and feature = ${feature}` : sql``}`)) as unknown as { c: number }[];
  return Number(rows[0]?.c ?? 0);
}

/** May one more call of this feature run for the business (worst case `estimateCents`)? */
export async function budgetAllows(business: Business, feature: MarketingAiFeature, estimateCents = 2, now = new Date()): Promise<{ ok: boolean; why?: string }> {
  const b = await marketingAiBudget();
  const [biz, fe] = await Promise.all([spentThisMonth(business, undefined, now), spentThisMonth(business, feature, now)]);
  if (biz + estimateCents > b.monthlyCents[business]) return { ok: false, why: "Месячный бюджет ИИ маркетинга этого бизнеса исчерпан: текст по шаблону." };
  if (fe + estimateCents > b.byFeature[feature]) return { ok: false, why: "Лимит этой функции ИИ на месяц исчерпан: текст по шаблону." };
  return { ok: true };
}
