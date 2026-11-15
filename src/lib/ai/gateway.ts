/**
 * The AI gateway (SPEC §9.4, privacy R1–R8). Every model call in the app goes through `callModel()`:
 *
 * 1. policy: «⏸ Пауза ИИ», agent switched off, no key, causation depth > 3, budget (global and per agent) checked
 *    BEFORE the call with a worst-case estimate — over the limit the call is refused (`AiUnavailable`) and the agent
 *    goes manual;
 * 2. an `ai_runs` row is written before the request (status running) — there is no model call without a row;
 * 3. untrusted mode: the system prompt gets the `<untrusted>` rule and the only allowed tool is the forced output tool;
 * 4. timeout, usage and cost are written to the same row.
 *
 * Masking and the C3 block happen in `runAgent` (it builds the context); legacy callers send brand data only.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { AgentModelTier, Business } from "../db/schema";
import { modelClient, type AiMessage, type AiMessageParam, type AiTool, type AiCreateParams } from "./client";
import { getAiConfig, resolveApiKey, agentSetting, spentCents } from "./config";
import { costCents, estimateTokens, modelFor, PRICE_CENTS_PER_MTOK } from "./pricing";
import { UNTRUSTED_RULE } from "./untrusted";
import type { DataClass } from "./classes";
import type { AgentEntity } from "./define-agent";

export const MAX_CAUSATION_DEPTH = 3;
export const DEFAULT_TIMEOUT_MS = 60_000;

export type RefusalReason = "no_key" | "paused" | "disabled" | "budget" | "agent_budget" | "depth";

export const REFUSAL_TEXT: Record<RefusalReason | "special_category" | "no_ai_contact" | "ai_failed" | "forced", string> = {
  no_key: "ИИ не подключён — шаг делает человек.",
  paused: "ИИ на паузе — шаг делает человек.",
  disabled: "Этот агент выключен на «ИИ и бюджет» — шаг делает человек.",
  budget: "Месячный лимит расходов на ИИ исчерпан — шаг делает человек.",
  agent_budget: "Лимит этого агента на месяц исчерпан — шаг делает человек.",
  depth: "Слишком длинная цепочка автоматических шагов — дальше решает человек.",
  special_category: "В данных есть сведения о здоровье — ИИ их не получает, шаг делает человек.",
  no_ai_contact: "Клиент попросил не обрабатывать его данные ИИ — шаг делает человек.",
  ai_failed: "ИИ не справился с шагом — заполните вручную.",
  forced: "Шаг выбран для ручного выполнения.",
};

export class AiUnavailable extends Error {
  constructor(readonly reason: RefusalReason, readonly aiRunId: string | null = null) {
    super(REFUSAL_TEXT[reason]);
    this.name = "AiUnavailable";
  }
}

export type PolicyResult =
  | { ok: true; key: string; tier: AgentModelTier; model: string; extraInstructions: string | null }
  | { ok: false; reason: RefusalReason };

/** Policy before a call. `estimateCents` — worst case of this call. */
export async function checkPolicy(agentKey: string, opts: { tier: AgentModelTier; estimateCents?: number; depth?: number; now?: Date }): Promise<PolicyResult> {
  const cfg = await getAiConfig();
  if (cfg.paused) return { ok: false, reason: "paused" };
  const setting = await agentSetting(agentKey);
  if (setting && !setting.enabled) return { ok: false, reason: "disabled" };
  const k = await resolveApiKey(cfg);
  if (!k.key) return { ok: false, reason: "no_key" };
  if ((opts.depth ?? 0) > MAX_CAUSATION_DEPTH) return { ok: false, reason: "depth" };
  const est = opts.estimateCents ?? 0;
  const spent = await spentCents(opts.now);
  if (spent.month >= cfg.monthlyCents || spent.month + est > cfg.monthlyCents) return { ok: false, reason: "budget" };
  if (setting?.monthlyCents != null) {
    const mine = await spentCents(opts.now, agentKey);
    if (mine.month >= setting.monthlyCents || mine.month + est > setting.monthlyCents) return { ok: false, reason: "agent_budget" };
  }
  const tier = setting?.model ?? opts.tier;
  return { ok: true, key: k.key, tier, model: modelFor(tier), extraInstructions: setting?.extraInstructions ?? null };
}

export type GatewayCall = {
  agentKey: string;
  agentVersion?: number;
  /** Default tier (agent_settings.model wins). */
  tier: AgentModelTier;
  system?: string;
  messages: AiMessageParam[];
  tools?: AiTool[];
  toolChoice?: AiCreateParams["tool_choice"];
  maxTokens: number;
  timeoutMs?: number;
  /** Reads untrusted text: only the forced output tool is allowed. */
  untrusted?: boolean;
  entity?: AgentEntity;
  business?: Business | null;
  contactIds?: string[];
  dataClasses?: DataClass[];
  redactions?: number;
  depth?: number;
  /** What to store as `ai_runs.input` (already masked; no images). */
  logInput?: Record<string, unknown>;
  createdBy?: string | null;
  /** Fill this pre-created ai_runs row instead of inserting a new one (runAgent). */
  aiRunId?: string;
  /** automation_runs.id */
  runId?: string | null;
  idempotencyKey?: string | null;
};

export type GatewayResult = { message: AiMessage; aiRunId: string; costCents: number; model: string };

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

function textOf(messages: AiMessageParam[]): { text: string; images: number } {
  let text = "", images = 0;
  for (const m of messages) {
    if (typeof m.content === "string") { text += m.content; continue; }
    for (const b of m.content) {
      if (b.type === "text") text += b.text;
      else if (b.type === "image") images++;
      else text += JSON.stringify(b);
    }
  }
  return { text, images };
}

/** Insert a refused call (status cancelled) — the journal shows why the agent went manual. */
async function logRefusal(c: GatewayCall, reason: RefusalReason): Promise<string> {
  if (c.aiRunId) {
    await db().update(schema.aiRuns).set({ status: "cancelled", reason, finishedAt: new Date() }).where(eq(schema.aiRuns.id, c.aiRunId));
    return c.aiRunId;
  }
  const [row] = await db().insert(schema.aiRuns).values({
    agentKey: c.agentKey, agentVersion: c.agentVersion ?? 1, mode: "ai", status: "cancelled", reason,
    entityType: c.entity?.type ?? null, entityId: c.entity?.id ?? null, business: c.business ?? null,
    contactIds: c.contactIds ?? [], causationDepth: c.depth ?? 0, createdBy: c.createdBy ?? null, runId: c.runId ?? null,
    finishedAt: new Date(),
  }).returning({ id: schema.aiRuns.id });
  return row.id;
}

/** Call the model through the policy. Throws `AiUnavailable` when refused, the model error otherwise. */
export async function callModel(c: GatewayCall): Promise<GatewayResult> {
  if (c.untrusted) {
    const forced = c.toolChoice && c.toolChoice.type === "tool" ? c.toolChoice.name : null;
    if ((c.tools ?? []).some((t) => t.name !== forced)) {
      throw new Error("Агент читает недоверенный текст: разрешён только инструмент вывода (читатель ≠ исполнитель).");
    }
  }
  const sys = [c.system ?? "", c.untrusted ? UNTRUSTED_RULE : ""].filter(Boolean).join("\n\n");
  const { text, images } = textOf(c.messages);
  const inTok = estimateTokens(sys + text + JSON.stringify(c.tools ?? []), images);
  const worstTier = PRICE_CENTS_PER_MTOK.main;
  const estimate = (inTok * worstTier.input + c.maxTokens * worstTier.output) / 1_000_000;
  const policy = await checkPolicy(c.agentKey, { tier: c.tier, estimateCents: estimate, depth: c.depth });
  if (!policy.ok) throw new AiUnavailable(policy.reason, await logRefusal(c, policy.reason));

  const system = policy.extraInstructions ? `${sys}\n\nДополнительные указания владельца:\n${policy.extraInstructions}` : sys;
  const params: AiCreateParams = {
    model: policy.model, max_tokens: c.maxTokens, messages: c.messages,
    ...(system ? { system } : {}), ...(c.tools?.length ? { tools: c.tools } : {}), ...(c.toolChoice ? { tool_choice: c.toolChoice } : {}),
  };
  const promptHash = sha(JSON.stringify({ system, tools: c.tools ?? [], model: policy.model }));
  let aiRunId = c.aiRunId;
  if (aiRunId) {
    await db().update(schema.aiRuns).set({ status: "running", model: policy.model, promptHash, mode: "ai" }).where(eq(schema.aiRuns.id, aiRunId));
  } else {
    const [row] = await db().insert(schema.aiRuns).values({
      agentKey: c.agentKey, agentVersion: c.agentVersion ?? 1, promptHash, mode: "ai", status: "running",
      entityType: c.entity?.type ?? null, entityId: c.entity?.id ?? null, business: c.business ?? null,
      input: c.logInput ?? null, dataClassesSent: c.dataClasses ?? [], redactionsCount: c.redactions ?? 0,
      contactIds: c.contactIds ?? [], model: policy.model, causationDepth: c.depth ?? 0, createdBy: c.createdBy ?? null,
      runId: c.runId ?? null, idempotencyKey: c.idempotencyKey ?? null,
    }).returning({ id: schema.aiRuns.id });
    aiRunId = row.id;
  }

  const started = Date.now();
  const timeoutMs = c.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const message = await modelClient(policy.key).create(params, { timeoutMs, signal: ac.signal });
    const usage = { input: message.usage?.input_tokens ?? 0, output: message.usage?.output_tokens ?? 0, cacheRead: message.usage?.cache_read_input_tokens ?? 0 };
    const cost = costCents(policy.model, usage);
    await db().update(schema.aiRuns).set({
      inputTokens: usage.input, outputTokens: usage.output, cacheReadTokens: usage.cacheRead, costCents: cost, latencyMs: Date.now() - started,
      status: "succeeded", finishedAt: new Date(),
    }).where(eq(schema.aiRuns.id, aiRunId));
    return { message, aiRunId, costCents: cost, model: policy.model };
  } catch (e) {
    const msg = ac.signal.aborted ? `Таймаут ${Math.round(timeoutMs / 1000)} с` : (e as Error).message;
    await db().update(schema.aiRuns).set({ status: "failed", error: msg.slice(0, 500), latencyMs: Date.now() - started, finishedAt: new Date() })
      .where(eq(schema.aiRuns.id, aiRunId));
    throw ac.signal.aborted ? new Error(msg) : e;
  } finally {
    clearTimeout(timer);
  }
}

/** Mark a run whose model answer did not pass the schema / validate(). */
export async function markInvalid(aiRunId: string, issues: unknown[], output: unknown): Promise<void> {
  await db().update(schema.aiRuns).set({ status: "failed", issues, output: output as never, error: "Ответ ИИ не прошёл проверку" })
    .where(eq(schema.aiRuns.id, aiRunId));
}

export async function setRunOutput(aiRunId: string, output: unknown): Promise<void> {
  await db().update(schema.aiRuns).set({ output: output as never }).where(eq(schema.aiRuns.id, aiRunId));
}
