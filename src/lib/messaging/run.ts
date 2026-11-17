/** Run an agent with ONE automatic repair attempt (the same way a person would say «исправь») when a check rejected the answer. */
import { runAgent, type RunAgentOptions, type RunAgentResult } from "../ai/run-agent";
import type { AgentEntity } from "../ai/define-agent";
import type { Actor } from "../mutate";

export async function runRepairing<I extends { repair?: string }, O>(
  key: string, entity: AgentEntity, input: I, actor: Actor, opts: RunAgentOptions = {},
): Promise<RunAgentResult<O>> {
  const first = await runAgent<I, O>(key, entity, input, actor, opts);
  if (first.mode === "manual" && first.reason === "ai_failed" && first.issues?.length && !opts.forceManual) {
    const repair = `Ответ отклонён проверкой: ${first.issues.slice(0, 5).join("; ")}. Исправь именно это, остальное оставь.`.slice(0, 1500);
    return runAgent<I, O>(key, entity, { ...input, repair }, actor, { ...opts, idempotencyKey: opts.idempotencyKey ? `${opts.idempotencyKey}:repair` : undefined });
  }
  return first;
}
