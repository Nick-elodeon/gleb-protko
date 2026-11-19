/**
 * Generation of the AI analysis. Always: collect the aggregated numbers → rule-based analysis (the fallback, never empty while there is
 * data) → if a model is connected, the budget allows and the answer passes the checks, the model's text replaces the rules text.
 * Read-only: the result is stored as text for a person; nothing here reaches an ad cabinet, spends ad money or publishes.
 */
import type { Business, InsightScope, MarketingAnalysis } from "@/lib/db/schema";
import { ymd } from "@/lib/time";
import { aiReady } from "@/lib/ai/config";
import { budgetAllows, spentThisMonth } from "../ai/budget";
import { clampDays, collectFacts } from "./collect";
import { factList } from "./facts";
import { hasData, ruleBasedInsights } from "./rules";
import { itemsFromAi, itemsFromRules, latestAnalysis, saveAnalysis, type NewItem } from "./store";
import { marketingInsightsAgent } from "./agent";
import { validateOutput } from "./validate";
import { PARAM_KEYS, type AnalysisSummary, type InsightFacts } from "./types";

export const NO_KEY_NOTE = "ИИ не подключён, поэтому анализ сделан по правилам из ваших цифр. Ключ добавляется в «Автопилот → ИИ и бюджет».";
export const MANUAL_THROTTLE_MS = 5 * 60_000;
void marketingInsightsAgent; // registers the agent in this process

export type GenerateResult = { analysis: MarketingAnalysis; mode: "ai" | "rules"; note: string; throttled: boolean };

/** The business that pays for the run: the only one, or (for «both») the one with more budget left. */
async function payer(scope: InsightScope, now: Date): Promise<Business | null> {
  const list: Business[] = scope === "all" ? ["polar", "homestory"] : [scope];
  for (const b of list) if (!(await budgetAllows(b, "marketing.insights", 6, now)).ok) return null;
  if (list.length === 1) return list[0];
  const spent = await Promise.all(list.map((b) => spentThisMonth(b, undefined, now)));
  return spent[0] <= spent[1] ? list[0] : list[1];
}

export async function generateInsights(scope: InsightScope, o: { days?: number; trigger?: "manual" | "schedule"; now?: Date; actorBusiness?: Business } = {}): Promise<GenerateResult> {
  const now = o.now ?? new Date(), trigger = o.trigger ?? "manual", today = ymd(now);
  if (trigger === "manual") {
    const last = await latestAnalysis(scope);
    if (last && now.getTime() - last.createdAt.getTime() < MANUAL_THROTTLE_MS) return { analysis: last, mode: last.mode, note: last.note, throttled: true };
  }
  const days = clampDays(o.days ?? 14);
  const facts: InsightFacts = await collectFacts(scope, days, today);
  const rules = ruleBasedInsights(facts);
  let summary: AnalysisSummary = rules.summary, items: NewItem[] = itemsFromRules(rules), mode: "ai" | "rules" = "rules", note = "", aiRunId: string | null = null;

  const data = facts.businesses.some(hasData);
  if (!data) note = "Данных рекламы за период нет, ИИ не нужен: анализ появится, когда придут данные.";
  else if (!(await aiReady())) note = NO_KEY_NOTE;
  else {
    const biz = await payer(scope, now);
    if (!biz) note = "Месячный бюджет ИИ маркетинга исчерпан: анализ сделан по правилам.";
    else {
      try {
        const { runAgent } = await import("@/lib/ai/run-agent");
        const { SYSTEM } = await import("@/lib/mutate");
        const r = await runAgent<{ scope: InsightScope; days: number; today: string }, unknown>("marketing_insights", { type: "marketing_insights", id: scope }, { scope, days, today }, SYSTEM, {
          business: biz, noManualStep: true, idempotencyKey: `insights:${scope}:${days}:${now.toISOString().slice(0, 16)}`,
        });
        aiRunId = r.runId;
        if (r.mode === "ai" && r.output) {
          const v = validateOutput(r.output, factList(facts));
          if (v.ok) {
            const have = new Set(v.out.params.map((p) => p.key));
            summary = { summary: v.out.summary, params: [...v.out.params, ...rules.summary.params.filter((p) => !have.has(p.key) && PARAM_KEYS.includes(p.key))] };
            items = itemsFromAi(scope, v.out);
            mode = "ai";
          } else note = `Ответ ИИ не прошёл проверку (${v.issues[0]}): анализ сделан по правилам.`;
        } else note = `${r.reasonText ?? "ИИ сейчас недоступен"}: анализ сделан по правилам.`;
      } catch (e) {
        note = "ИИ не ответил: анализ сделан по правилам.";
        console.error("[marketing.insights]", (e as Error).message);
      }
    }
  }
  const analysis = await saveAnalysis({ scope, facts, summary, mode, note, trigger, aiRunId, items });
  return { analysis, mode, note, throttled: false };
}

/** Daily job: both brands and both together, 14 days. A failure of one scope does not stop the others. */
export async function runDailyInsights(now = new Date()): Promise<{ scope: InsightScope; mode: string }[]> {
  const out: { scope: InsightScope; mode: string }[] = [];
  for (const scope of ["polar", "homestory", "all"] as InsightScope[]) {
    try {
      const r = await generateInsights(scope, { days: 14, trigger: "schedule", now });
      out.push({ scope, mode: r.mode });
    } catch (e) { console.error("[marketing.insights] daily", scope, (e as Error).message); out.push({ scope, mode: "failed" }); }
  }
  return out;
}
