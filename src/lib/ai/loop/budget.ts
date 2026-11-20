/**
 * ИИ-бюджет по агентам (03-spec §7.4): общий лимит месяца (`ai_config.monthly_cents`, по умолчанию 60 €), свой лимит
 * агента (`agent_settings.monthly_cents`) или лимит по умолчанию отсюда; предупреждение на 80 %.
 * При исчерпании шлюз отвечает `agent_budget`/`budget` — шаг делает человек, а шапка показывает плашку (не молчание).
 */
import { sql } from "drizzle-orm";
import { db } from "../../db";

/** Лимиты по умолчанию для агентов ИИ-контура, центы в месяц (свой лимит в «ИИ и бюджет» важнее). */
export const AGENT_BUDGET_DEFAULTS: Record<string, number> = {
  feedback_to_rule: 200,
};

export type AgentBudgetRow = { agentKey: string; spentCents: number; limitCents: number | null; usedPercent: number | null; warn: boolean; exhausted: boolean };

/** Расход агентов за месяц (Рига) против их лимитов. */
export async function agentBudgets(now = new Date(), warnPercent = 80): Promise<AgentBudgetRow[]> {
  const { rigaStarts } = await import("../config");
  const { monthStart, tz } = rigaStarts(now);
  const rows = (await db().execute(sql`
    select r.agent_key as "agentKey", coalesce(sum(r.cost_cents), 0)::float8 as spent, s.monthly_cents as "limit"
    from ai_runs r left join agent_settings s on s.agent_key = r.agent_key
    where r.mode = 'ai' and r.created_at >= (${monthStart}::date)::timestamp at time zone ${tz}
    group by r.agent_key, s.monthly_cents
    order by spent desc`)) as unknown as { agentKey: string; spent: number; limit: number | null }[];
  return rows.map((r) => {
    const limit = r.limit ?? AGENT_BUDGET_DEFAULTS[r.agentKey] ?? null;
    const used = limit ? Math.round((Number(r.spent) / limit) * 1000) / 10 : null;
    return { agentKey: r.agentKey, spentCents: Number(r.spent), limitCents: limit, usedPercent: used, warn: used !== null && used >= warnPercent && used < 100, exhausted: used !== null && used >= 100 };
  });
}
