/**
 * `runAgent(key, entity, input, actor)` — the one way to run an agent.
 *
 * AI path: context → C3 block / «не обрабатывать ИИ» → masking (`[PERSON_1]`, `[PHONE_1]`…) → gateway (policy, budget,
 * ai_runs) → forced tool output → zod + validate() → apply (if no approval).
 * Manual path (no key, paused, budget, C3, no_ai contact, model failure): an `ai_runs` row (mode human,
 * manual_pending) and a task `kind='ai_step'` for a person, with a form from the output schema and a prefill from facts.
 * Nothing is invented: the manual step starts empty except for facts.
 */
import { parseClamped } from "./clamp";
import { currentRunSince, currentSignal, isRunCancelled, throwIfCancelled } from "./cancel";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { withTx, type Actor } from "../mutate";
import { createTask } from "../crm/tasks";
import { addRigaDays } from "../time";
import { getAgent, type AgentDef, type AgentEntity, type ContextPack } from "./define-agent";
import { scanForForbidden, textHasSpecialCategory, type DataClass } from "./classes";
import { Masker, publicValuesIn } from "./mask";
import { consentState } from "../consent/service";
import { wrapUntrusted } from "./untrusted";
import { callModel, AiUnavailable, markInvalid, setRunOutput, REFUSAL_TEXT, type RefusalReason } from "./gateway";
import type { AiTool } from "./client";
import { loopContext, stripRuleRefs } from "./loop/context";
import { polarTextBlocked } from "./polar-text";
import { markApplied } from "./loop/lessons";

export type ManualReason = RefusalReason | "special_category" | "no_ai_contact" | "ai_failed" | "forced";

export type RunAgentOptions = {
  /** automation_runs.id of the process step. */
  runId?: string | null;
  /** Causation depth of the triggering event chain (>3 → manual). */
  depth?: number;
  /** Same key → the same result, no second run. */
  idempotencyKey?: string | null;
  /** Skip the model (e.g. the owner chose «Сделать вручную»). */
  forceManual?: boolean;
  business?: Business | null;
  /** Internal («Пусть сделает ИИ»): draft only — no new manual step when AI is unavailable, no apply. */
  noManualStep?: boolean;
};

export type RunAgentResult<O = unknown> = {
  mode: "ai" | "manual";
  /** ai_runs.id */
  runId: string;
  output?: O;
  /** tasks.id of the manual step (`kind='ai_step'`). */
  aiStepTaskId?: string;
  reason?: ManualReason;
  /** One neutral line for the UI («ИИ не подключён — шаг делает человек.»). */
  reasonText?: string;
  /** AI result of an agent with `approval`: the caller requests the approval; `apply` was not called. */
  needsApproval?: boolean;
  issues?: string[];
  /** Returned from debounce / idempotency / singleton without a new run. */
  reused?: boolean;
};

const BASE_RULES = [
  "Ты — ИИ-помощник внутренней системы студий Polar Recovery Club и HomeStory (Рига). Работаешь только с данными из запроса.",
  "Никогда не выдумывай числа, суммы, даты, имена и факты: используй только переданные факты. Числа и деньги посчитаны кодом — не пересчитывай их.",
  "Токены вида [PERSON_1], [PHONE_1], [EMAIL_1] — замаскированные данные: оставляй их как есть, не пытайся угадать.",
  "Ответ — только через инструмент submit, строго по его схеме.",
].join("\n");

/** In-flight singleton runs, with the cancellable run (signal) they belong to. */
const inflight = new Map<string, { p: Promise<RunAgentResult<unknown>>; signal?: AbortSignal }>();

/** JSON schema of a zod output for the forced tool and the human form. */
export function outputJsonSchema(schemaZ: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schemaZ, { unrepresentable: "any" }) as Record<string, unknown>;
  delete js.$schema;
  return js;
}

/** Same schema + `x-order` on every object: jsonb (tasks.data) does not keep key order, the form needs it. */
export function formJsonSchema(schemaZ: z.ZodType): Record<string, unknown> {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) as Record<string, unknown>;
    if (o.properties && typeof o.properties === "object") o["x-order"] = Object.keys(o.properties as object);
    return o;
  };
  return walk(outputJsonSchema(schemaZ)) as Record<string, unknown>;
}

async function ownerId(): Promise<string | null> {
  const [u] = await db().select({ id: schema.users.id }).from(schema.users)
    .where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true))).orderBy(schema.users.createdAt).limit(1);
  return u?.id ?? null;
}

function linkFields(entity: AgentEntity) {
  if (!entity) return {};
  return entity.type === "order" ? { orderId: entity.id }
    : entity.type === "deal" ? { dealId: entity.id }
    : entity.type === "contact" ? { contactId: entity.id }
    : { subjectType: entity.type, subjectId: entity.id };
}

async function noAiContacts(ids: string[]): Promise<boolean> {
  if (!ids.length) return false;
  const rows = await db().select({ id: schema.contacts.id }).from(schema.contacts)
    .where(and(inArray(schema.contacts.id, ids), sql`coalesce(${schema.contacts.profile}->>'no_ai', 'false') = 'true'`));
  if (rows.length > 0) return true;
  // 5A: a withdrawn consent «Обработка ИИ» in the consent journal means the same as the flag «не обрабатывать ИИ».
  for (const id of ids) if ((await consentState(id)).get("ai_processing")?.status === "withdrawn") return true;
  return false;
}

/** Why this context may not go to a model (C3/C4, no_ai), or null. */
async function contextBlock(ctx: ContextPack, agentKey?: string): Promise<{ reason: ManualReason; issues: string[] } | null> {
  const scan = scanForForbidden(ctx.facts);
  const untrustedSpecial = (ctx.untrusted ?? []).some((u) => textHasSpecialCategory(u.text));
  const classes = ctx.classes ?? [];
  if (ctx.specialCategory || classes.includes("C3") || classes.includes("C4") || scan.forbiddenKeys.length || scan.specialText || untrustedSpecial) {
    return { reason: "special_category", issues: scan.forbiddenKeys.map((k) => `Запрещённое поле в контексте: ${k}`) };
  }
  if (await noAiContacts(ctx.contactIds ?? [])) return { reason: "no_ai_contact", issues: [] };
  // S9: a Polar client's text never reaches a model; nothing of the context is stored either.
  if (await polarTextBlocked({ contactIds: ctx.contactIds, agentKey })) return { reason: "polar_client", issues: [] };
  return null;
}

function resultFromRow(r: typeof schema.aiRuns.$inferSelect, reused = true): RunAgentResult<unknown> {
  const manual = r.mode === "human";
  return {
    mode: manual ? "manual" : "ai", runId: r.id, output: r.output ?? undefined, aiStepTaskId: r.taskId ?? undefined,
    reason: (r.reason as ManualReason) ?? undefined, reasonText: r.reason ? REFUSAL_TEXT[r.reason as ManualReason] : undefined,
    needsApproval: !manual && !!getAgent(r.agentKey)?.approval, reused,
  };
}

export async function runAgent<I = unknown, O = unknown>(
  key: string, entity: AgentEntity, input: I, actor: Actor, opts: RunAgentOptions = {},
): Promise<RunAgentResult<O>> {
  const def = getAgent(key) as AgentDef<I, O> | undefined;
  if (!def) throw new Error(`Агент «${key}» не зарегистрирован`);
  const parsed = def.input.parse(input);

  if (opts.idempotencyKey) {
    const [ex] = await db().select().from(schema.aiRuns).where(eq(schema.aiRuns.idempotencyKey, opts.idempotencyKey));
    if (ex && (ex.status === "cancelled" || ex.status === "failed")) {
      // A refused / failed attempt does not block a retry with the same key (e.g. the key was connected later).
      await db().update(schema.aiRuns).set({ idempotencyKey: null }).where(eq(schema.aiRuns.id, ex.id));
    } else if (ex) return resultFromRow(ex) as RunAgentResult<O>;
  }
  if (def.debounceMs && entity) {
    const [ex] = await db().select().from(schema.aiRuns).where(and(
      eq(schema.aiRuns.agentKey, key), eq(schema.aiRuns.entityType, entity.type), eq(schema.aiRuns.entityId, entity.id),
      inArray(schema.aiRuns.status, ["succeeded", "manual_pending"]), gt(schema.aiRuns.createdAt, new Date(Date.now() - def.debounceMs)),
    )).orderBy(sql`${schema.aiRuns.createdAt} desc`).limit(1);
    if (ex) return resultFromRow(ex) as RunAgentResult<O>;
  }
  const lockKey = def.singleton && entity ? `${key}:${entity.type}:${entity.id}` : null;
  if (lockKey) {
    // Inside a cancellable run (carousel generation) only work of THIS run is shared: a stopped or replaced older run may still hang
    // on a step deaf to its signal, and sharing it would make «Создать заново» wait for it and then reuse a result that never commits.
    const signal = currentSignal(), since = currentRunSince();
    const running = inflight.get(lockKey);
    if (running && (!signal || running.signal === signal)) return { ...(await running.p), reused: true } as RunAgentResult<O>;
    const p = (async () => {
      const window = new Date(Date.now() - Math.max(3 * 60_000, 2 * (def.budgetHint?.timeoutMs ?? 60_000)));
      const [ex] = await db().select().from(schema.aiRuns).where(and(
        eq(schema.aiRuns.agentKey, key), eq(schema.aiRuns.entityType, entity!.type), eq(schema.aiRuns.entityId, entity!.id),
        inArray(schema.aiRuns.status, ["queued", "running"]), gt(schema.aiRuns.createdAt, since && since > window ? since : window),
      )).limit(1);
      // a run cut off by a restart stays «running» for ever: only a run young enough to still be alive is shared (07.12)
      if (ex) return resultFromRow(ex);
      return execute(def, entity, parsed, actor, opts) as Promise<RunAgentResult<unknown>>;
    })();
    const entry = { p, signal };
    inflight.set(lockKey, entry);
    try { return (await p) as RunAgentResult<O>; } finally { if (inflight.get(lockKey) === entry) inflight.delete(lockKey); }
  }
  return execute(def, entity, parsed, actor, opts);
}

async function brandPublicValues(business: Business): Promise<string[]> {
  try {
    const [b] = await db().select({ address: schema.brand.address, handle: schema.brand.handle, about: schema.brand.about, ctas: schema.brand.ctas, site: schema.brand.websiteUrl })
      .from(schema.brand).where(eq(schema.brand.id, business === "polar" ? 1 : 2));
    if (!b) return [];
    const text = [b.address, b.handle, b.about, JSON.stringify(b.ctas ?? {}), b.site].filter(Boolean).join("\n");
    return [...publicValuesIn(text), b.address ?? "", b.handle ?? ""].filter(Boolean);
  } catch { return []; }
}

async function execute<I, O>(def: AgentDef<I, O>, entity: AgentEntity, input: I, actor: Actor, opts: RunAgentOptions): Promise<RunAgentResult<O>> {
  const ctx = await def.context(entity, input);
  const business = opts.business ?? ctx.business ?? null;
  const createdBy = actor.kind === "user" ? actor.id ?? null : actor.kind;
  // ИИ-контур (03-spec §7.2–7.3): скиллы в system, правила Глеба в facts.owner_rules (≤12, ссылки {r:a}…).
  const loop = await loopContext(def.key, business);
  if (loop.ownerRules.length) ctx.facts = { ...ctx.facts, owner_rules: loop.ownerRules.map((r) => ({ ref: r.ref, rule: r.rule, type: r.polarity })) };
  // the brand's own published contacts (phone, address, @handle) are public facts, not PII: they stay readable for the model
  // and in what it writes (a post must say "+371 …", never "[PHONE_1]")
  const masker = new Masker(ctx.names ?? [], business ? await brandPublicValues(business) : []);
  const facts = masker.value(ctx.facts);
  const untrusted = (ctx.untrusted ?? []).map((u) => ({ source: masker.text(u.source), text: masker.text(u.text) }));
  const classes = [...new Set<DataClass>([...(ctx.classes ?? ["C1"]), ...(masker.count ? ["C2" as const] : [])])];

  const [row] = await db().insert(schema.aiRuns).values({
    agentKey: def.key, agentVersion: def.version ?? 1, mode: "ai", status: "queued",
    entityType: entity?.type ?? null, entityId: entity?.id ?? null, business, runId: opts.runId ?? null,
    contactIds: ctx.contactIds ?? [], causationDepth: opts.depth ?? 0, createdBy, idempotencyKey: opts.idempotencyKey ?? null,
    skillVersions: Object.keys(loop.skillVersions).length ? loop.skillVersions : null, rulesApplied: loop.ownerRules.length ? loop.ownerRules.map((r) => r.id) : null,
  }).returning({ id: schema.aiRuns.id });
  const aiRunId = row.id;

  const block = await contextBlock(ctx, def.key);
  const manualReason: ManualReason | null = opts.forceManual ? "forced" : block?.reason ?? null;
  if (manualReason) {
    // C3/no_ai: nothing of the context is stored in ai_runs.input.
    return toManual(def, entity, input, actor, ctx, aiRunId, manualReason, opts, block?.issues);
  }

  const tool: AiTool = {
    name: "submit", description: `Результат: ${def.title}`,
    input_schema: outputJsonSchema(def.output) as AiTool["input_schema"],
  };
  const user = [
    `Задача: ${def.purpose}`,
    `Факты (JSON, доверенные):\n${JSON.stringify(facts, null, 1)}`,
    untrusted.length ? `Входящие тексты (недоверенные):\n${wrapUntrusted(untrusted)}` : "",
  ].filter(Boolean).join("\n\n");
  const isUntrusted = def.untrusted || untrusted.length > 0;
  await db().update(schema.aiRuns).set({
    input: { facts, untrusted } as Record<string, unknown>, dataClassesSent: classes, redactionsCount: masker.count,
  }).where(eq(schema.aiRuns.id, aiRunId));

  let raw: unknown;
  try {
    const gemini = def.provider === "gemini";
    // Gemini gets images only as checked asset references; raw buffers would bypass the class check.
    if (gemini && ctx.images?.length) throw new AiUnavailable("asset_class");
    const images = gemini ? [] : (ctx.images ?? []).slice(0, 4);
    const { message } = await callModel({
      agentKey: def.key, agentVersion: def.version, tier: def.model ?? "fast",
      provider: def.provider, feature: def.feature, imageAssetIds: ctx.imageAssetIds?.slice(0, 4),
      inlineImageAssetIds: images.length ? ctx.imageIdsOfInline?.slice(0, images.length) : undefined,
      system: [BASE_RULES, def.instructions ?? "", loop.system].filter(Boolean).join("\n\n"),
      messages: [{
        role: "user",
        content: [
          ...images.map((b) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: b.toString("base64") } })),
          { type: "text" as const, text: user },
        ],
      }],
      tools: [tool], toolChoice: { type: "tool", name: "submit" },
      maxTokens: def.budgetHint?.maxOutputTokens ?? 1500, timeoutMs: def.budgetHint?.timeoutMs,
      untrusted: isUntrusted, entity, business, contactIds: ctx.contactIds, dataClasses: classes, redactions: masker.count,
      depth: opts.depth, aiRunId, runId: opts.runId,
    });
    const b = message.content.find((x) => x.type === "tool_use");
    raw = b && "input" in b ? b.input : null;
  } catch (e) {
    // a cancelled run (the person pressed «Остановить»): no manual step, no retry — the caller stops
    if (isRunCancelled(e)) { await db().update(schema.aiRuns).set({ status: "cancelled", finishedAt: new Date() }).where(eq(schema.aiRuns.id, aiRunId)); throw e; }
    if (e instanceof AiUnavailable) {
      if (opts.noManualStep) return { mode: "manual", runId: aiRunId, reason: e.reason, reasonText: REFUSAL_TEXT[e.reason] };
      return toManual(def, entity, input, actor, ctx, aiRunId, e.reason, opts);
    }
    if (opts.noManualStep) return { mode: "manual", runId: aiRunId, reason: "ai_failed", reasonText: REFUSAL_TEXT.ai_failed, issues: [(e as Error).message] };
    return toManual(def, entity, input, actor, ctx, null, "ai_failed", opts, [(e as Error).message]);
  }

  let res = def.output.safeParse(raw);
  if (!res.success && raw && typeof raw === "object" && !Array.isArray(raw)) {
    // Some models return nested arrays/objects as JSON strings inside the tool input: unwrap them once and re-check.
    const fixed: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
    let changed = false;
    for (const [k, v] of Object.entries(fixed)) {
      if (typeof v === "string" && /^\s*[\[{]/.test(v)) { try { fixed[k] = JSON.parse(v); changed = true; } catch { /* keep */ } }
    }
    if (changed) { const again = def.output.safeParse(fixed); if (again.success) { res = again; raw = fixed; } }
  }
  // too long (text or list): cut to the schema's size instead of throwing the whole answer away
  if (!res.success) {
    const c = parseClamped(def.output, raw);
    if (c.res.success) { res = c.res as unknown as typeof res; raw = c.value as typeof raw; }
  }
  // Ссылки на правила Глеба {r:x}: неизвестная ссылка — ошибка валидации; из текста ссылки убираются до проверок агента.
  let ruleIssues: string[] = [];
  if (res.success && loop.ownerRules.length) {
    const stripped = stripRuleRefs(res.data, new Set(loop.ownerRules.map((r) => r.ref)));
    ruleIssues = stripped.unknown.map((x) => `Ссылка на правило {r:${x}}, которого нет в owner_rules`);
    res = { success: true, data: stripped.value as O } as typeof res;
  }
  const issues = res.success ? [...ruleIssues, ...(def.validate?.(res.data, ctx) ?? [])] : res.error.issues.map((i) => `${i.path.join(".") || "ответ"}: ${i.message}`);
  if (!res.success || issues.length) {
    await markInvalid(aiRunId, issues, raw);
    if (opts.noManualStep) return { mode: "manual", runId: aiRunId, reason: "ai_failed", reasonText: REFUSAL_TEXT.ai_failed, issues };
    return toManual(def, entity, input, actor, ctx, null, "ai_failed", opts, issues);
  }
  let out = res.data;
  if (def.detokenize?.length && out && typeof out === "object") {
    const o = { ...(out as Record<string, unknown>) };
    for (const f of def.detokenize) if (typeof o[f] === "string") o[f] = masker.detokenize(o[f] as string);
    out = o as O;
  }
  await setRunOutput(aiRunId, out);
  if (loop.ownerRules.length) await markApplied(loop.ownerRules.map((r) => r.id)).catch(() => undefined);
  throwIfCancelled();
  if (!def.approval && def.apply && !opts.noManualStep) await def.apply(out, { entity, input, actor, runId: aiRunId, mode: "ai" });
  return { mode: "ai", runId: aiRunId, output: out, needsApproval: !!def.approval };
}

/**
 * Turn the run into a manual step. `aiRunId` — the run row to convert (no model cost on it); null → a new human row
 * (the failed AI attempt keeps its own row with its cost).
 */
async function toManual<I, O>(
  def: AgentDef<I, O>, entity: AgentEntity, input: I, actor: Actor, ctx: ContextPack, aiRunId: string | null,
  reason: ManualReason, opts: RunAgentOptions, issues: string[] = [],
): Promise<RunAgentResult<O>> {
  const business = opts.business ?? ctx.business ?? null;
  if (def.manualStep === false) {
    // Deterministic fallback on the caller's side: record why, no task.
    const values = { status: "cancelled" as const, reason, issues: issues.length ? issues : null, finishedAt: new Date() };
    let id = aiRunId;
    if (id) await db().update(schema.aiRuns).set({ ...values, input: null }).where(eq(schema.aiRuns.id, id));
    else {
      const [r] = await db().insert(schema.aiRuns).values({
        agentKey: def.key, agentVersion: def.version ?? 1, mode: "ai", ...values, entityType: entity?.type ?? null, entityId: entity?.id ?? null,
        business, runId: opts.runId ?? null, causationDepth: opts.depth ?? 0,
      }).returning({ id: schema.aiRuns.id });
      id = r.id;
    }
    return { mode: "manual", runId: id, reason, reasonText: REFUSAL_TEXT[reason], issues: issues.length ? issues : undefined };
  }
  const hf = def.humanForm ?? {};
  const assigneeId = hf.assignee ? await hf.assignee(entity, input) : await ownerId();
  let prefill: Record<string, unknown> = {};
  try { prefill = (hf.prefill?.(ctx, input) ?? {}) as Record<string, unknown>; } catch { prefill = {}; }
  const createdBy = actor.kind === "user" ? actor.id ?? null : actor.kind;

  return withTx(async (tx) => {
    let id = aiRunId;
    if (id) {
      await tx.update(schema.aiRuns).set({ mode: "human", status: "manual_pending", reason, issues: issues.length ? issues : null, input: null })
        .where(eq(schema.aiRuns.id, id));
    } else {
      const [r] = await tx.insert(schema.aiRuns).values({
        agentKey: def.key, agentVersion: def.version ?? 1, mode: "human", status: "manual_pending", reason,
        issues: issues.length ? issues : null, entityType: entity?.type ?? null, entityId: entity?.id ?? null, business,
        runId: opts.runId ?? null, contactIds: ctx.contactIds ?? [], causationDepth: opts.depth ?? 0, createdBy,
      }).returning({ id: schema.aiRuns.id });
      id = r.id;
    }
    const data: AiStepPayload = {
      agentKey: def.key, aiRunId: id, title: hf.title ?? def.title, purpose: def.purpose,
      form: formJsonSchema(def.output), prefill, hint: ctx.hint ?? null, reason, reasonText: REFUSAL_TEXT[reason],
      step: hf.step ?? null, entity, input: input as unknown,
    };
    const task = await createTask(tx, {
      title: hf.title ?? def.title, kind: "ai_step", business, assigneeId, dueAt: addRigaDays(new Date(), hf.dueDays ?? 2),
      description: REFUSAL_TEXT[reason], refKey: `ai_step:${id}`, data: { aiStep: data }, ...linkFields(entity),
    }, actor);
    await tx.update(schema.aiRuns).set({ taskId: task.id }).where(eq(schema.aiRuns.id, id));
    return { mode: "manual" as const, runId: id, aiStepTaskId: task.id, reason, reasonText: REFUSAL_TEXT[reason], issues: issues.length ? issues : undefined };
  });
}

/** What a manual step task carries in `tasks.data.aiStep`. */
export type AiStepPayload = {
  agentKey: string;
  aiRunId: string;
  title: string;
  purpose: string;
  /** JSON schema of the output (form). */
  form: Record<string, unknown>;
  prefill: Record<string, unknown>;
  hint: string | null;
  reason: ManualReason;
  reasonText: string;
  step: { n: number; of: number } | null;
  entity: AgentEntity;
  input: unknown;
  /** «Пусть сделает ИИ»: draft from the model, waiting for the person to check and save. */
  aiDraft?: unknown;
  aiDraftRunId?: string;
};
