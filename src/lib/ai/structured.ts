/**
 * A long structured answer (Claude montage): adaptive thinking + JSON-schema output in a text block, through the gateway
 * (policy, budget, ai_runs, image gate, untrusted wrapper). Callers outside `src/lib/ai` use this instead of the gateway.
 */
import { callModel, type GatewayCall } from "./gateway";

export type JsonCall = Omit<GatewayCall, "tools" | "toolChoice" | "thinking" | "outputConfig"> & {
  schema: Record<string, unknown>;
  /** "low": a short, cheap answer without thinking (suggestions); "medium": adaptive thinking, medium effort (a montage revision, as in SA);
   * the default is adaptive thinking with high effort (montage). */
  effort?: "low" | "medium";
};
export type JsonAnswer = { text: string; stopReason: string | null; costCents: number; aiRunId: string; model: string };

export async function askJson(c: JsonCall): Promise<JsonAnswer> {
  const { schema, effort, ...call } = c;
  const r = await callModel({ ...call, ...(effort === "low" ? {} : { thinking: { type: "adaptive" as const } }), outputConfig: { effort: effort ?? "high", format: { type: "json_schema", schema } } });
  const text = r.message.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
  return { text, stopReason: r.message.stop_reason ?? null, costCents: r.costCents, aiRunId: r.aiRunId, model: r.model };
}
