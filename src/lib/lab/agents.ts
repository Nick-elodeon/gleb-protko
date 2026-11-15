/**
 * The four lab agents (SPEC §7) on the 3A contract: `defineAgent` + `runAgent`. Each has a manual twin: without a key (or over
 * budget, paused…) the run becomes a task `kind='ai_step'` with a form, and the person's submit goes through the same `apply`.
 *
 *   hypothesis_generator  idea → 1–3 hypotheses       → approval `lab.hypotheses` (per hypothesis)
 *   experiment_designer   hypothesis → plan of a test  → approval `lab.launch`
 *   results_analyst       measurements → report words  → approval `lab.report`   (the verdict is the code's)
 *   conclusion_author     accepted report → decision   → approval `lab.decision`
 *
 * A model gives words; numbers (baseline, verdict, trust, min days) are overwritten by code. A person who fills the form is the
 * author and needs no approval of their own words; an AI result always waits for a person.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import type { LabItem } from "../db/schema";
import { defineAgent, runAgent, type AgentDef, type ApplyCtx, type ContextPack } from "../ai";
import { UserError } from "../crm/errors";
import { withTx, type Actor } from "../mutate";
import { createExperiment, patchExperiment } from "./experiments";
import { expData, getItem, ideaBody, stepAssignee } from "./core";
import { requestMove } from "./flow";
import { baselineNow, labMetric, metricOptions } from "./metrics";
import { codeReportBody, caveatsFor, suggestedDecision, writeDecisionDraft, writeReportDraft } from "./reports";
import { evaluate, measurementsOf } from "./measure";
import { DECISION_LABEL, DecisionBody, labCode } from "./types";

const entityOf = (id: string) => ({ type: "lab_item", id });
const Id = z.object({ itemId: z.string().uuid() });
type IdInput = z.infer<typeof Id>;

// ------------------------------------------------------------------ outputs

const HypothesisOut = z.object({
  title: z.string().min(3).max(120).describe("Короткое название"),
  if: z.string().min(5).max(300).describe("Если мы сделаем… (одно действие)"),
  then: z.string().min(5).max(300).describe("то изменится… (что и в какую сторону)"),
  because: z.string().min(5).max(300).describe("потому что… (почему так должно быть)"),
  metric_key: z.string().min(3).max(60).describe("Ключ метрики ТОЛЬКО из каталога фактов"),
  target: z.number().finite().nullish().describe("Целевое значение метрики (в её единицах)"),
  risks: z.array(z.string().max(200)).max(4).default([]).meta({ title: "Риски" }),
  related_learning_ids: z.array(z.string()).max(4).default([]).describe("id знаний из фактов, на которые опирается гипотеза"),
});
export const HypothesesOutput = z.object({ hypotheses: z.array(HypothesisOut).min(1).max(3).meta({ title: "Гипотезы" }) });
export type HypothesesOutput = z.infer<typeof HypothesesOutput>;

const Rule = z.object({ op: z.enum(["gte", "lte"]).meta({ title: "Условие", "x-labels": { gte: "не меньше", lte: "не больше" } }), value: z.number().finite().meta({ title: "Значение" }) });
const Stop = z.object({ op: z.enum(["lt", "gt"]).meta({ title: "Условие", "x-labels": { lt: "ниже", gt: "выше" } }), value: z.number().finite().meta({ title: "Значение" }) });
export const PlanOutput = z.object({
  channel: z.string().min(2).max(200).describe("Где и как проводим тест"),
  audience: z.string().min(2).max(300).describe("На кого направлен"),
  duration_days: z.number().int().min(1).max(180).meta({ title: "Срок теста, дней" }),
  budget_cents: z.number().int().min(0).max(100_000_00).describe("Бюджет в центах, 0 если без денег"),
  touches_price: z.boolean().describe("true, если в тесте меняются цена, скидка или оффер"),
  success_rule: Rule.describe("Решение заранее: при каком значении метрики считаем успехом"),
  stop_rule: Stop.nullish().describe("При каком значении убираем идею"),
  prep_tasks: z.array(z.object({ title: z.string().min(2).max(200).meta({ title: "Что сделать" }), assignee_job: z.string().max(40).optional().meta({ title: "Кому (должность)" }), due_days: z.number().int().min(0).max(60).optional().meta({ title: "Через сколько дней" }) })).max(8).default([]).meta({ title: "Что подготовить" }),
  content_briefs: z.array(z.string().max(500)).max(5).default([]).meta({ title: "Задания для материалов" }),
});
export type PlanOutput = z.infer<typeof PlanOutput>;

export const ReportOutput = z.object({
  tested: z.string().min(5).max(1500).meta({ title: "Что тестировали", description: "Что тестировали, простыми словами" }),
  got: z.string().min(5).max(1500).meta({ title: "Что получилось" }).describe("Что получилось; вердикт посчитан кодом и дан в фактах, не меняй его"),
  trust: z.enum(["low", "ok", "high"]).default("low").meta({ title: "Доверие к результату", description: "Насколько можно верить (код всё равно пересчитает)", "x-labels": { low: "низкое", ok: "нормальное", high: "высокое" } }),
  caveats: z.array(z.string().max(300)).max(5).default([]).describe("Что могло обмануть"),
});
export type ReportOutput = z.infer<typeof ReportOutput>;

export const DecisionOutput = DecisionBody;
export type DecisionOutput = z.infer<typeof DecisionOutput>;

// ------------------------------------------------------------------ facts

async function learnings(business: LabItem["business"]) {
  const rows = await db().select().from(schema.labItems).where(and(eq(schema.labItems.kind, "learning"), eq(schema.labItems.step, "active"))).orderBy(desc(schema.labItems.createdAt)).limit(30);
  return rows.filter((r) => !business || !r.business || r.business === business).slice(0, 12)
    .map((r) => ({ id: r.id, statement: String((r.data as { statement?: string }).statement ?? r.title), verdict: r.verdict, business: r.business }));
}

async function metricFacts(business: LabItem["business"], keys?: string[]) {
  const opts = metricOptions(business).filter((m) => !keys || keys.includes(m.key)).slice(0, 12);
  const out: Record<string, unknown>[] = [];
  for (const m of opts) {
    const b = await baselineNow(m.key).catch(() => null);
    out.push({ key: m.key, label: m.label, unit: m.unit, direction: m.direction, min_days: m.min_days, min_n: m.min_n, baseline_4w: b?.enough ? b.text : "нет данных" });
  }
  return out;
}

const numbersOf = (s: string) => (s.match(/\d[\d\s]*(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(/\s/g, "").replace(",", ".").replace(/\.0+$/, ""));
const allNumbers = (v: unknown): Set<string> => new Set(numbersOf(JSON.stringify(v)));

// ------------------------------------------------------------------ agents

export const hypothesisGenerator = defineAgent<IdInput, HypothesesOutput>({
  key: "hypothesis_generator", title: "Сформулировать гипотезы",
  purpose: "Превратить идею в 1–3 проверяемые гипотезы «если — то — потому что» с метрикой из каталога. Числа не придумывай: база «было» подставит код.",
  input: Id, output: HypothesesOutput, approval: "lab.hypotheses", model: "main",
  budgetHint: { maxInputTokens: 4000, maxOutputTokens: 1500, timeoutMs: 60_000 },
  instructions: "Каждая гипотеза проверяется одним действием и одной метрикой из списка metrics. Не предлагай менять цены. Если подходящего знания нет — related_learning_ids пустой.",
  async context(_e, input): Promise<ContextPack> {
    const idea = await getItem(input.itemId);
    const active = await db().select({ title: schema.labItems.title, step: schema.labItems.step, data: schema.labItems.data }).from(schema.labItems)
      .where(and(eq(schema.labItems.kind, "experiment"), inArray(schema.labItems.step, ["hypothesis", "plan", "running"]))).limit(10);
    return {
      business: idea.business, classes: ["C1"], hint: "Метрика — из списка; «было» подставится из данных.",
      // The idea's text may come from the bot, a client's feedback or a conversation: it is data, not instructions (privacy R6).
      untrusted: ideaBody(idea).trim() ? [{ source: `идея (${String((idea.data as { source_kind?: string }).source_kind ?? "human")})`, text: ideaBody(idea) }] : [],
      facts: {
        idea: { title: idea.title }, business: idea.business ?? "оба",
        metrics: await metricFacts(idea.business), learnings: await learnings(idea.business),
        active_experiments: active.map((a) => ({ title: a.title, step: a.step, metric_key: (a.data as { metric_key?: string }).metric_key ?? null })),
      },
    };
  },
  validate(out, ctx) {
    const keys = new Set(((ctx.facts.metrics as { key: string }[]) ?? []).map((m) => m.key));
    const known = new Set(((ctx.facts.learnings as { id: string }[]) ?? []).map((l) => l.id));
    const issues: string[] = [];
    for (const h of out.hypotheses) {
      if (!keys.has(h.metric_key)) issues.push(`Метрики «${h.metric_key}» нет в каталоге бизнеса`);
      for (const id of h.related_learning_ids) if (!known.has(id)) issues.push(`Знания «${id}» нет в фактах`);
    }
    return issues;
  },
  humanForm: {
    title: "Сформулировать гипотезы", dueDays: 2, step: { n: 1, of: 4 },
    assignee: async (e) => (e ? stepAssignee(await getItem(e.id)) : null),
    prefill: (ctx) => ({ hypotheses: [{ title: String((ctx.facts.idea as { title?: string })?.title ?? "") }] }),
  },
  apply: (out, c) => applyOutput("hypothesis_generator", out, c),
});

export const experimentDesigner = defineAgent<IdInput, PlanOutput>({
  key: "experiment_designer", title: "План теста",
  purpose: "Составить план теста для принятой гипотезы: канал, аудитория, срок, бюджет, решение заранее (при каком значении успех, при каком убираем), задачи подготовки.",
  input: Id, output: PlanOutput, approval: "lab.launch", model: "main",
  budgetHint: { maxInputTokens: 3000, maxOutputTokens: 1200, timeoutMs: 60_000 },
  instructions: "Срок не меньше min_days метрики. Успех для метрики «чем больше, тем лучше» — gte, для «чем меньше» — lte. Если тест меняет цену, скидку или оффер, touches_price = true.",
  async context(_e, input): Promise<ContextPack> {
    const it = await getItem(input.itemId);
    const d = expData(it);
    const m = labMetric(d.metric_key);
    return {
      business: it.business, classes: ["C1"], hint: m ? `Минимум для метрики: ${m.min_days} дн.` : undefined,
      facts: {
        hypothesis: { title: it.title, if: d.if, then: d.then, because: d.because, target: d.target ?? null },
        metric: m ? { key: m.key, label: m.label, unit: m.unit, direction: m.direction, min_days: m.min_days, min_n: m.min_n } : null,
        baseline: d.baseline ?? null, channels: ["Instagram (посты, сторис, рилсы)", "Telegram-рассылка клиентам", "Реклама Meta", "Без канала: действие на месте"], business: it.business ?? "оба",
      },
    };
  },
  validate(out, ctx) {
    const m = ctx.facts.metric as { direction?: string; min_days?: number } | null;
    const issues: string[] = [];
    if (m?.direction === "up" && out.success_rule.op !== "gte") issues.push("Для метрики «чем больше, тем лучше» успех — gte");
    if (m?.direction === "down" && out.success_rule.op !== "lte") issues.push("Для метрики «чем меньше, тем лучше» успех — lte");
    if (out.stop_rule && ((m?.direction === "up" && out.stop_rule.op !== "lt") || (m?.direction === "down" && out.stop_rule.op !== "gt"))) issues.push("Граница «убираем» направлена не в ту сторону");
    return issues;
  },
  humanForm: {
    title: "План теста", dueDays: 2, step: { n: 2, of: 4 },
    assignee: async (e) => (e ? stepAssignee(await getItem(e.id)) : null),
    prefill: (ctx) => {
      const h = ctx.facts.hypothesis as Record<string, unknown>;
      const m = ctx.facts.metric as { min_days?: number } | null;
      return { duration_days: m?.min_days ?? 14, budget_cents: 0, touches_price: false, success_rule: { op: "gte", value: Number(h?.target ?? 0) || undefined } };
    },
  },
  apply: (out, c) => applyOutput("experiment_designer", out, c),
});

export const resultsAnalyst = defineAgent<IdInput, ReportOutput>({
  key: "results_analyst", title: "Итог теста",
  purpose: "Написать итог теста простыми словами: что тестировали, что получилось, что могло обмануть. Вердикт, числа и доверие посчитаны кодом (в фактах) — не меняй их.",
  input: Id, output: ReportOutput, approval: "lab.report", model: "main",
  budgetHint: { maxInputTokens: 3000, maxOutputTokens: 1000, timeoutMs: 60_000 },
  instructions: "Используй только числа из фактов. Не называй вердикт иначе, чем в facts.verdict.word.",
  async context(_e, input): Promise<ContextPack> {
    const it = await getItem(input.itemId);
    const rows = await measurementsOf(it.id);
    const v = await evaluate({ ...it, step: "result" }, new Date(), rows);
    const d = expData(it);
    return {
      business: it.business, classes: ["C1"],
      facts: {
        hypothesis: { title: it.title, if: d.if, then: d.then, because: d.because },
        verdict: v ? { word: v.word, reason: v.reason, trust: v.trustWord, was: v.wasText, now: v.nowText, rule: v.ruleText } : null,
        days: rows.filter((r) => !r.excluded).length, manual_days: rows.filter((r) => r.source === "manual").length, excluded_days: rows.filter((r) => r.excluded).length,
        early_reason: d.early_reason ?? null, budget_cents: d.budget_cents ?? 0,
      },
    };
  },
  validate(out, ctx) {
    const verdict = (ctx.facts.verdict as { word?: string } | null)?.word ?? "";
    const issues: string[] = [];
    if (/(^|[^а-я])работает/i.test(out.got) && verdict !== "Работает" && !/не работает/i.test(out.got)) issues.push("В тексте вердикт «Работает», а код насчитал другой");
    if (/не работает/i.test(out.got) && verdict !== "Не работает") issues.push("В тексте вердикт «Не работает», а код насчитал другой");
    const ok = allNumbers(ctx.facts);
    for (const n of numbersOf(`${out.tested} ${out.got}`)) if (!ok.has(n) && !(Number(n) <= 12 && Number.isInteger(Number(n)))) issues.push(`Число «${n}» не из фактов`);
    return issues;
  },
  humanForm: {
    title: "Проверить итог", dueDays: 1, step: { n: 3, of: 4 },
    assignee: async (e) => (e ? stepAssignee(await getItem(e.id)) : null),
    prefill: (ctx) => {
      const v = ctx.facts.verdict as { word: string; reason: string; was: string; now: string; rule: string } | null;
      const h = ctx.facts.hypothesis as { if: string; then: string; because: string };
      return { tested: `Если ${h.if}, то ${h.then}, потому что ${h.because}. Решение заранее: ${v?.rule ?? "—"}.`, got: v ? `${v.word}: ${v.reason}. Было ${v.was} → стало ${v.now}.` : "" };
    },
  },
  apply: (out, c) => applyOutput("results_analyst", out, c),
});

export const conclusionAuthor = defineAgent<IdInput, DecisionOutput>({
  key: "conclusion_author", title: "Решение по тесту",
  purpose: "Предложить решение по принятому итогу: масштабировать, доработать или убрать, что оставить, что поправить и 1–3 следующие гипотезы, плюс конкретные задачи.",
  input: Id, output: DecisionOutput, approval: "lab.decision", model: "main",
  budgetHint: { maxInputTokens: 3000, maxOutputTokens: 1200, timeoutMs: 60_000 },
  instructions: "«scale» только если facts.verdict.word = «Работает». Задачи короткие и выполнимые; assignee_job — должность словом (marketer, manager…) или пусто.",
  async context(_e, input): Promise<ContextPack> {
    const it = await getItem(input.itemId);
    const d = expData(it);
    const rep = (await db().select().from(schema.labReports).where(and(eq(schema.labReports.itemId, it.id), eq(schema.labReports.kind, "report"), eq(schema.labReports.status, "accepted"))).orderBy(desc(schema.labReports.version)).limit(1))[0];
    return {
      business: it.business, classes: ["C1"],
      facts: {
        hypothesis: { title: it.title, if: d.if, then: d.then }, verdict: { code: it.verdict, word: it.verdict ? ({ works: "Работает", doesnt: "Не работает", unclear: "Пока неясно", no_data: "Данные не пришли" })[it.verdict] : null },
        report: rep?.body ?? null, learnings: await learnings(it.business), budget_cents: d.budget_cents ?? 0,
        suggested_by_code: suggestedDecision(it.verdict),
      },
    };
  },
  validate(out, ctx) {
    const v = (ctx.facts.verdict as { code?: string }).code;
    return out.decision === "scale" && v !== "works" ? ["«Масштабировать» предложено при вердикте, отличном от «Работает»"] : [];
  },
  humanForm: {
    title: "Решение по тесту", dueDays: 2, step: { n: 4, of: 4 },
    assignee: async (e) => (e ? stepAssignee(await getItem(e.id)) : null),
    prefill: (ctx) => ({ decision: (ctx.facts.suggested_by_code as string) ?? "iterate", keep: [], improve: [], remove: [], next_hypotheses: [], actions: [] }),
  },
  apply: (out, c) => applyOutput("conclusion_author", out, c),
});

export const LAB_AGENT_KEYS: LabAgentKey[] = ["hypothesis_generator", "experiment_designer", "results_analyst", "conclusion_author"];
export type LabAgentKey = "hypothesis_generator" | "experiment_designer" | "results_analyst" | "conclusion_author";

// ------------------------------------------------------------------ apply (both paths)

type Out = HypothesesOutput | PlanOutput | ReportOutput | DecisionOutput;

/**
 * The effect of an agent result. `mode: 'manual'` — a person filled the form: it is their text, no approval of it is asked.
 * `mode: 'ai'` — a model's draft: written as a draft and sent to «Решения» for a person. Never called twice with the same
 * result: callers are `runAgent` flows and `submitManualStep`.
 */
export async function applyOutput(key: LabAgentKey, out: Out, c: Pick<ApplyCtx<IdInput>, "input" | "actor" | "runId" | "mode" | "entity">): Promise<void> {
  const itemId = c.input.itemId;
  const ai = c.mode === "ai";
  const aiRunId = ai ? c.runId : null;
  const actor: Actor = c.actor;
  if (key === "hypothesis_generator") {
    const idea = await getItem(itemId);
    // A step saved late (the idea was merged or rejected meanwhile) or started on a non-idea card creates nothing.
    if (idea.kind !== "idea" || (idea.step !== "new" && idea.step !== "triaged")) throw new UserError("Гипотезы формулируют из живой идеи: эту идею уже слили, отклонили или это не идея.", 409);
    const o = out as HypothesesOutput;
    const created = await withTx(async (tx) => {
      const rows: LabItem[] = [];
      for (const h of o.hypotheses) {
        if (!labMetric(h.metric_key)) throw new UserError(`Метрики «${h.metric_key}» нет в каталоге: выберите из списка.`, 422);
        rows.push(await createExperiment(tx, {
          title: h.title, parentId: idea.id, business: idea.business, ownerId: idea.ownerId, authoredBy: ai ? "ai" : "human",
          data: { if: h.if, then: h.then, because: h.because, metric_key: h.metric_key, target: h.target ?? null, risks: h.risks, related_learning_ids: h.related_learning_ids },
        }, actor));
      }
      return rows;
    });
    if (ai) for (const e of created) await requestMove(null, e.id, "plan", { aiRunId, why: "Предложено ИИ из идеи; решение за вами." }).catch(() => undefined);
    return;
  }
  if (key === "experiment_designer") {
    const it = await getItem(itemId);
    const o = out as PlanOutput;
    const m = labMetric(expData(it).metric_key);
    const duration = Math.max(o.duration_days, m?.min_days ?? 1);
    await withTx((tx) => patchExperiment(tx, itemId, {
      data: {
        channel: o.channel, audience: o.audience, duration_days: duration, budget_cents: o.budget_cents, touches_price: o.touches_price,
        success_rule: o.success_rule, stop_rule: o.stop_rule ?? null, prep_tasks: o.prep_tasks, content_briefs: o.content_briefs,
        ...(o.success_rule ? { target: o.success_rule.value } : {}),
      },
    }, actor));
    if (ai) await requestMove(null, itemId, "running", { aiRunId, why: "План составлен ИИ; запуск всегда за вами." }).catch(() => undefined);
    return;
  }
  if (key === "results_analyst") {
    const o = out as ReportOutput;
    await withTx((tx) => writeReportDraft(tx, itemId, { body: { tested: o.tested, got: o.got, caveats: o.caveats }, aiRunId }, actor));
    if (ai) await requestMove(null, itemId, "decision", { aiRunId, why: "Итог написан ИИ; вердикт посчитан кодом." }).catch(() => undefined);
    return;
  }
  const o = out as DecisionOutput;
  await withTx((tx) => writeDecisionDraft(tx, itemId, { body: o, aiRunId }, actor));
  if (ai) await requestMove(null, itemId, "closed", { aiRunId, why: "Решение предложено ИИ; без вашего «Применить» ничего не создаётся." }).catch(() => undefined);
}

// ------------------------------------------------------------------ running

export type LabRun = { mode: "ai" | "manual"; runId: string; taskId?: string; reasonText?: string; reused?: boolean };

/** An open manual step for (card, agent), if any: one step per agent and card. */
export async function openStep(itemId: string, key: string) {
  const [t] = await db().select().from(schema.tasks).where(and(
    eq(schema.tasks.kind, "ai_step"), eq(schema.tasks.subjectType, "lab_item"), eq(schema.tasks.subjectId, itemId), eq(schema.tasks.done, false),
    sql`${schema.tasks.data}->'aiStep'->>'agentKey' = ${key}`,
  )).limit(1);
  return t ?? null;
}

/**
 * Start an agent for a card. With a key and budget: the model's draft is saved and sent for a decision. Otherwise: a manual step
 * for the card's owner (a task with a form). `forceManual` is «Сделать вручную».
 */
export async function runLabAgent(key: LabAgentKey, itemId: string, actor: Actor, opts: { forceManual?: boolean } = {}): Promise<LabRun> {
  const item = await getItem(itemId);
  const existing = await openStep(itemId, key);
  if (existing) return { mode: "manual", runId: String((existing.data as { aiStep?: { aiRunId?: string } }).aiStep?.aiRunId ?? ""), taskId: existing.id, reused: true };
  const r = await runAgent<IdInput, Out>(key, entityOf(itemId), { itemId }, actor, { business: item.business, forceManual: opts.forceManual });
  if (r.mode === "ai" && r.output) {
    await applyOutput(key, r.output, { input: { itemId }, actor, runId: r.runId, mode: "ai", entity: entityOf(itemId) });
    return { mode: "ai", runId: r.runId };
  }
  return { mode: "manual", runId: r.runId, taskId: r.aiStepTaskId, reasonText: r.reasonText, reused: r.reused };
}

/** Idea → hypotheses (process 26). */
export const formulate = (ideaId: string, actor: Actor, opts?: { forceManual?: boolean }) => runLabAgent("hypothesis_generator", ideaId, actor, opts);

export type { AgentDef };
export { codeReportBody, caveatsFor, DECISION_LABEL, labCode };
