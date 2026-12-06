/**
 * One provider call of the Social Assist plan pipeline, through the panel's AI gateway (policy, budget, ai_runs journal).
 * SA sends `{ model, max_tokens, system, messages, output_config: { effort, format? } }` and reads the text blocks; this does the same.
 * The model comes from the tier: `main` = ANTHROPIC_MODEL (SA strategist default claude-sonnet-5-5), `fast` = ANTHROPIC_MODEL_FAST
 * (SA copywriter / judge default claude-haiku-5-5). The agent keys are the panel's existing plan agents, so «ИИ и бюджет» switches
 * and limits keep working.
 */
import type { Business } from "@/lib/db/schema";
import { AiUnavailable, callModel } from "@/lib/ai/gateway";
import type { AgentModelTier } from "@/lib/db/schema/ai";

export type SaCall = {
  agentKey: string; tier: AgentModelTier; system: string; user: string; maxTokens: number; timeoutMs: number;
  effort: "low" | "medium" | "high"; schema?: Record<string, unknown>;
  business?: Business | null; entity?: { type: string; id: string }; createdBy?: string | null;
};
export type SaAnswer = { text: string; model: string; costCents: number };

/** Test seam: a fake provider (tests set it, production never does). */
let fake: ((c: SaCall) => Promise<SaAnswer>) | null = null;
export const setSaCallFake = (f: typeof fake) => { fake = f; };

export async function saCall(c: SaCall): Promise<SaAnswer> {
  if (fake) return fake(c);
  const r = await callModel({
    agentKey: c.agentKey, tier: c.tier, system: c.system, messages: [{ role: "user", content: c.user }], maxTokens: c.maxTokens, timeoutMs: c.timeoutMs,
    business: c.business ?? null, entity: c.entity as never, createdBy: c.createdBy ?? null, dataClasses: ["C1"], feature: "plan",
    outputConfig: { effort: c.effort, ...(c.schema ? { format: { type: "json_schema", schema: c.schema } } : {}) } as never,
    logInput: { task: c.user.slice(0, 120) },
  });
  const text = r.message.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
  return { text, model: r.model, costCents: r.costCents };
}

/** SA `isAiBudgetExceeded`: a spent budget (or a paused / switched-off AI) stops the whole pipeline instead of being swallowed. */
export const isBudgetStop = (e: unknown) => e instanceof AiUnavailable;
