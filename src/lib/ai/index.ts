/**
 * ИИ-рантайм (волна 3, пакет 3A) — публичный контракт. Потребители (3B «Лаборатория», 3C «Метрики», процессы движка)
 * импортируют только отсюда:
 *
 *   const agent = defineAgent({ key, title, purpose, input: z…, output: z…, context(entity, input) → ContextPack,
 *                               approval, budgetHint, humanForm?, apply? });
 *   const r = await runAgent("hypothesis_generator", { type: "lab_item", id }, input, actor);
 *   // r.mode === "ai"     → r.output (zod-валидный), r.needsApproval если у агента approval
 *   // r.mode === "manual" → r.aiStepTaskId: задача kind='ai_step' исполнителю с формой из output-схемы;
 *   //                       сабмит формы → тот же apply(out, ctx). Выдуманных результатов нет.
 *
 * Сигнатуры не менять без записи в docs/council/requests-w3.md.
 * Модель вызывается только через шлюз (`gateway.ts`), SDK импортируется только в `client.ts`.
 */
export { defineAgent, getAgent, allAgents } from "./define-agent";
export type { AgentDef, AgentEntity, ContextPack, UntrustedText, BudgetHint, ApplyCtx, HumanForm } from "./define-agent";
export { runAgent } from "./run-agent";
export type { RunAgentResult, RunAgentOptions, ManualReason } from "./run-agent";
export { submitManualStep, requestAiForStep, copyTaskForAi, aiStepOf, cancelManualStep, mayActOnStep, assertMayActOnStep } from "./manual";
export type { AiStepData } from "./manual";
export { aiStatus, aiReady } from "./config";
export type { AiStatus } from "./config";
export type { DataClass } from "./classes";
export { dailyBrief, briefText, type DailyBrief } from "./agents";

// Перенесённые функции волн 0–2 (поведение не менялось; вызовы идут через шлюз и пишут ai_runs).
export {
  describeImage, generatePost, summarizeWeek, validateGenerated, fallbackGenerated, brandSystemPrompt, imageForClaude, GeneratedSchema,
} from "./legacy";
export type { Generated, GenerateInput } from "./legacy";

// Wave 5 (package A, docs/council/requests-w5.md §1): the second provider. Images and voice go only through these
// functions; text agents choose Gemini with `defineAgent({ provider: "gemini", … })`. Refusals throw `AiUnavailable`
// (reason: no_key | paused | budget | agent_budget | disabled | depth | special_category | no_ai_contact | asset_class |
// image_limit | voice_limit) — the caller offers the manual path (own photo, typing).
export { callModel, generateImage, transcribeAudio, geminiAudioText, imageAllowance, AiUnavailable, REFUSAL_TEXT, AI_ASSET_CLASSES, aiReadyFor } from "./gateway";
export { askJson, type JsonCall, type JsonAnswer } from "./structured";
export type { GenerateImageCall, GenerateImageResult, GeneratedImage, TranscribeAudioCall, TranscribeAudioResult, RefusalReason } from "./gateway";
export type { GeminiStatus } from "./config";
