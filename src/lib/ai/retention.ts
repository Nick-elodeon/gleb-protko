/**
 * Срок хранения входов ИИ маркетинга (M3-12, critic P2-8): `ai_runs.input` keeps masked context and UNTRUSTED texts (campaign names,
 * search terms, competitors' ads). For marketing runs it is cleared after 90 days; the row itself (cost, model, verdict) stays for
 * the budget and quality statistics.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

export const MARKETING_AI_RETENTION_DAYS = 90;
export const MARKETING_AGENTS = ["ads_explainer", "marketing_weekly", "search_term_classifier", "keyword_clusterer", "competitor_digest", "marketing_chat", "creative_brief", "creative_tagger"] as const;

export async function pruneMarketingAiInputs(now = new Date(), days = MARKETING_AI_RETENTION_DAYS): Promise<number> {
  const before = new Date(now.getTime() - days * 86_400_000).toISOString();
  const agents = sql.join(MARKETING_AGENTS.map((a) => sql`${a}`), sql`, `);
  const rows = (await db().execute(sql`update ai_runs set input = null
    where input is not null and created_at < ${before} and (coalesce(feature, '') like 'marketing.%' or agent_key in (${agents})) returning id`)) as unknown as { id: string }[];
  return rows.length;
}
