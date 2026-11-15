/**
 * Shared setup for tests/ai*.test.ts (3A): test DB with the AI tables, fixture model client.
 * AI tables come from migration 0007_wave3.
 */
import { sql } from "drizzle-orm";
import { resetDb } from "./setup-db";

export async function resetAiDb() {
  const { db } = await import("@/lib/db");
  await resetDb();
  await db().execute(sql`truncate ai_runs, agent_settings, ai_config, users, tasks, notifications, subscriptions, audit_log, domain_events, contacts restart identity cascade`);
  const { clearSettingsCache } = await import("@/lib/settings");
  clearSettingsCache();
}

type Call = { params: Record<string, any>; opts: { timeoutMs: number } };

/** Fake model: `reply(params)` returns the tool input (or a full message). Records every call. */
export function fixture(reply: (params: Record<string, any>, n: number) => unknown, usage = { input_tokens: 1000, output_tokens: 200 }) {
  const calls: Call[] = [];
  const client = {
    async create(params: any, opts: { timeoutMs: number; signal?: AbortSignal }) {
      calls.push({ params, opts });
      const r = await reply(params, calls.length);
      if (r && typeof r === "object" && "content" in (r as object)) return r as any;
      const tool = params.tool_choice?.type === "tool" ? params.tool_choice.name : "submit";
      return {
        id: `msg_${calls.length}`, type: "message", role: "assistant", model: params.model, stop_reason: "tool_use", stop_sequence: null,
        content: [{ type: "tool_use", id: `tu_${calls.length}`, name: tool, input: r }],
        usage: { ...usage, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      } as any;
    },
  };
  return { client, calls };
}

/** All text the model saw in a call (system + messages + tools). */
export function promptText(c: Call): string {
  return JSON.stringify({ s: c.params.system, m: c.params.messages, t: c.params.tools });
}
