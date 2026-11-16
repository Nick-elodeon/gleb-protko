/** Data for «Автопилот → ИИ и бюджет»: per-agent spend and quality this month, recent runs. */
import { desc, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { env } from "../env";
import { allAgents } from "./define-agent";
import { allAgentSettings } from "./config";
import { LEGACY_AGENTS } from "./legacy";
import { REFUSAL_TEXT } from "./gateway";
import "./agents";

/** Wave 5: Gemini calls that are not `defineAgent` agents (generateImage / transcribeAudio) — switch and limit work the same. */
export const GEMINI_AGENTS = [
  { key: "slide_image", title: "Картинки для слайдов (Gemini)", purpose: "Рисует фон или иллюстрацию слайда по описанию; фото людей и клиентов не получает.", model: "main" as const },
  { key: "voice_transcriber", title: "Расшифровка голоса (Gemini)", purpose: "Переводит голосовую заметку в текст для студии.", model: "fast" as const },
];

export type AgentRow = {
  key: string; title: string; purpose: string; defaultModel: "fast" | "main";
  enabled: boolean; model: "fast" | "main"; monthlyCents: number | null; extraInstructions: string | null;
  spentMonthCents: number; aiRuns: number; manualSteps: number; failed: number;
  accepted: number; edited: number; rejected: number;
};

export type RecentRun = {
  id: string; at: string; agentKey: string; agentTitle: string; mode: "ai" | "human"; status: string;
  costCents: number | null; reason: string | null; error: string | null; taskId: string | null;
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
  const rows = await db().select().from(schema.aiRuns).orderBy(desc(schema.aiRuns.createdAt)).limit(30);
  const recent: RecentRun[] = rows.map((r) => ({
    id: r.id, at: r.createdAt.toISOString(), agentKey: r.agentKey, agentTitle: titles.get(r.agentKey) ?? r.agentKey, mode: r.mode, status: r.status,
    costCents: r.costCents, reason: r.reason ? REFUSAL_TEXT[r.reason as keyof typeof REFUSAL_TEXT] ?? r.reason : null, error: r.error && Array.isArray(r.issues) && r.issues.length ? `${r.error}: ${(r.issues as unknown[]).slice(0, 4).map((x) => String(x).slice(0, 160)).join("; ")}` : r.error, taskId: r.taskId,
  }));
  return { agents, recent };
}
