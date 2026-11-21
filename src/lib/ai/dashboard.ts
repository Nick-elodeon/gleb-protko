/** Data for «Автопилот → ИИ и бюджет»: per-agent spend and quality this month, recent runs. */
import { desc, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { env } from "../env";
import { allAgents } from "./define-agent";
import { allAgentSettings } from "./config";
import { LEGACY_AGENTS } from "./legacy";
import { REFUSAL_TEXT } from "./gateway";
import { runErrorText } from "./run-error";

const errorOf = (r: { status: string; error: string | null; issues: unknown; reason: string | null }, manualStep: boolean) => {
  const e = runErrorText(r, manualStep);
  return { error: e.text, errorDetail: e.detail };
};
import "./agents";

export { GEMINI_AGENTS } from "./agent-titles";
import { GEMINI_AGENTS, agentTitle } from "./agent-titles";

export type AgentRow = {
  key: string; title: string; purpose: string; defaultModel: "fast" | "main";
  enabled: boolean; model: "fast" | "main"; monthlyCents: number | null; extraInstructions: string | null;
  spentMonthCents: number; aiRuns: number; manualSteps: number; failed: number;
  accepted: number; edited: number; rejected: number;
};

export type RecentRun = {
  id: string; at: string; agentKey: string; agentTitle: string; mode: "ai" | "human"; status: string;
  costCents: number | null; reason: string | null;
  /** One human sentence («ИИ ответил не по форме — шаг передан человеку.»), never the raw text. */
  error: string | null;
  /** The raw text (validation issues, provider message): only for «Для настройщика», folded. */
  errorDetail: string | null;
  taskId: string | null;
};

export async function aiDashboard(now = new Date()): Promise<{ agents: AgentRow[]; recent: RecentRun[] }> {
  const tz = env().TZ_BUSINESS;
  const month = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit" }).format(now);
  const stats = (await db().execute(sql`
    select agent_key,
      coalesce(sum(cost_cents) filter (where mode = 'ai'), 0)::float8 as spent,
      count(*) filter (where mode = 'ai' and status = 'succeeded')::int as ai_runs,
      count(*) filter (where mode = 'human')::int as manual,
      count(*) filter (where mode = 'ai' and status = 'failed')::int as failed,
      count(*) filter (where review = 'accepted')::int as accepted,
      count(*) filter (where review = 'edited')::int as edited,
      count(*) filter (where review = 'rejected')::int as rejected
    from ai_runs where created_at >= (${`${month}-01`}::date)::timestamp at time zone ${tz}
    group by agent_key`)) as unknown as { agent_key: string; spent: number; ai_runs: number; manual: number; failed: number; accepted: number; edited: number; rejected: number }[];
  const byKey = new Map(stats.map((s) => [s.agent_key, s]));
  const settings = await allAgentSettings();
  const defs = [
    ...LEGACY_AGENTS.map((a) => ({ key: a.key, title: a.title, purpose: a.purpose, model: a.model })),
    ...GEMINI_AGENTS,
    ...allAgents().filter((a) => !a.key.startsWith("t_")).map((a) => ({ key: a.key, title: a.title, purpose: a.purpose, model: a.model ?? "fast" as const })),
  ];
  const seen = new Set<string>();
  const agents: AgentRow[] = [];
  for (const d of defs) {
    if (seen.has(d.key)) continue;
    seen.add(d.key);
    const st = settings.get(d.key);
    const s = byKey.get(d.key);
    agents.push({
      key: d.key, title: d.title, purpose: d.purpose, defaultModel: d.model,
      enabled: st?.enabled ?? true, model: st?.model ?? d.model, monthlyCents: st?.monthlyCents ?? null, extraInstructions: st?.extraInstructions ?? null,
      spentMonthCents: Number(s?.spent ?? 0), aiRuns: s?.ai_runs ?? 0, manualSteps: s?.manual ?? 0, failed: s?.failed ?? 0,
      accepted: s?.accepted ?? 0, edited: s?.edited ?? 0, rejected: s?.rejected ?? 0,
    });
  }
  const titles = new Map(defs.map((d) => [d.key, d.title]));
  const noPersonStep = new Set(allAgents().filter((a) => a.manualStep === false).map((a) => a.key));
  const rows = await db().select().from(schema.aiRuns).orderBy(desc(schema.aiRuns.createdAt)).limit(30);
  const recent: RecentRun[] = rows.map((r) => ({
    id: r.id, at: r.createdAt.toISOString(), agentKey: r.agentKey, agentTitle: titles.get(r.agentKey) ?? agentTitle(r.agentKey), mode: r.mode, status: r.status,
    costCents: r.costCents, reason: r.reason ? REFUSAL_TEXT[r.reason as keyof typeof REFUSAL_TEXT] ?? r.reason : null, ...errorOf(r, !noPersonStep.has(r.agentKey)), taskId: r.taskId,
  }));
  return { agents, recent };
}
