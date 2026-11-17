/**
 * Agent framework (SPEC §7). An agent is a typed function «context → structured output» with a manual twin:
 * without a key (or over budget, paused, C3 in the context…) `runAgent` creates a human step (`tasks.kind='ai_step'`)
 * with a form built from the same output schema. The result of both paths goes through the same `apply`.
 * Numbers and money are computed by code; the model only formulates.
 */
import type { z } from "zod";
import type { Business } from "../db/schema";
import type { Actor } from "../mutate";
import type { DataClass } from "./classes";

export type AgentEntity = { type: string; id: string } | null;

/** One piece of text that came from outside (client message, file name, web page): wrapped in `<untrusted>`. */
export type UntrustedText = { source: string; text: string };

/**
 * What an agent may show to the model. `facts` are trusted values (C0/C1, C2 only masked by the gateway).
 * Never put C3 (health, questionnaire, photos of people) or C4 (tokens, keys) here: the gateway refuses the run.
 */
export type ContextPack = {
  facts: Record<string, unknown>;
  untrusted?: UntrustedText[];
  /** Images allowed for the model (`visibility=public` assets only), already loaded. Anthropic only. */
  images?: Buffer[];
  /** M0-1: asset id of each entry of `images` (same order). Without it the gateway refuses inline images (`asset_class`). */
  imageIdsOfInline?: string[];
  /**
   * Wave 5: images as asset ids — the gateway loads them and refuses the run (`asset_class` → manual step) unless every
   * asset is `visibility=public`, `data_class` C0/C1, not deleted. Preferred over `images`; required for Gemini.
   */
  imageAssetIds?: string[];
  /** Contacts this run is about (`ai_runs.contact_ids`; `contacts.profile.no_ai` → manual only). */
  contactIds?: string[];
  /** Known names from the contact card: masked as `[PERSON_n]`. */
  names?: string[];
  business?: Business | null;
  /** Classes the agent declares it sends (manifest). C3/C4 → refused. */
  classes?: DataClass[];
  /** Explicit special-category marker (privacy R4): refused. */
  specialCategory?: boolean;
  /** Deterministic one-line hint for the human form («База: 42 записи за 8 недель»). */
  hint?: string;
};

export type BudgetHint = { maxInputTokens?: number; maxOutputTokens?: number; timeoutMs?: number };

export type ApplyCtx<I> = {
  entity: AgentEntity;
  input: I;
  actor: Actor;
  /** ai_runs.id */
  runId: string;
  mode: "ai" | "manual";
};

export type HumanForm<I, O> = {
  /** Step title in «Решения» / the task («Сформулировать гипотезы»). Default: agent title. */
  title?: string;
  /** Who does the step by hand. Default: the owner. */
  assignee?: (entity: AgentEntity, input: I) => Promise<string | null> | string | null;
  /** Prefill from facts only (never invented values). */
  prefill?: (ctx: ContextPack, input: I) => Partial<O> | Record<string, unknown>;
  /** Due in N days (default 2). */
  dueDays?: number;
  /** «Шаг 2 из 5». */
  step?: { n: number; of: number };
};

export type AgentDef<I = unknown, O = unknown> = {
  key: string;
  version?: number;
  title: string;
  /** One sentence: what the agent does (shown on «ИИ и бюджет» and in the copied task). */
  purpose: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  /** Facts for the run. Read only the fields you need (manifest); the gateway masks C2 and blocks C3. */
  context: (entity: AgentEntity, input: I) => Promise<ContextPack> | ContextPack;
  /**
   * Approval kind that the AI result needs before it takes effect (`lab.hypotheses`, `post.publish`…) or null.
   * With an approval `runAgent` never calls `apply` for an AI result: the caller creates the approval.
   * A manual submit is a human decision: `apply` runs.
   */
  approval?: string | null;
  budgetHint?: BudgetHint;
  /** Model tier (overridable on «ИИ и бюджет»). */
  model?: "fast" | "main";
  /**
   * Wave 5: provider of the agent (default "anthropic"). "gemini" — the same forced-JSON contract through Gemini
   * (model from «ИИ и бюджет» → Gemini → «Модель текста»). Images and audio are not agents: `generateImage` /
   * `transcribeAudio` from `@/lib/ai`.
   */
  provider?: "anthropic" | "gemini";
  /** Wave 5: spend by feature (content-core `AiFeature`: carousel, revision, plan, ads, montage…). */
  feature?: string;
  /** Agent-specific system instructions. */
  instructions?: string;
  /** Reads untrusted text → gets no write tools (reader ≠ executor). Set automatically when `untrusted` is non-empty. */
  untrusted?: boolean;
  /** Extra checks of the output (numbers vs facts…): non-empty list → run failed validation. */
  validate?: (out: O, ctx: ContextPack) => string[];
  humanForm?: HumanForm<I, O>;
  /**
   * false → no manual step without AI: the caller has a deterministic fallback (e.g. `daily_brief` → the fact list).
   * runAgent then returns `{mode: "manual", reason}` without a task. Default true.
   */
  manualStep?: boolean;
  /** Effect of a result (AI without approval, or manual submit). */
  apply?: (out: O, ctx: ApplyCtx<I>) => Promise<void>;
  /** Repeated run for the same entity within N ms → previous result (no model call). */
  debounceMs?: number;
  /** Only one running run per (agent, entity). */
  singleton?: boolean;
  /** Top-level output string fields that may be detokenized (`[PERSON_1]` → name): only message drafts. */
  detokenize?: string[];
};

const g = globalThis as unknown as { __gpAgents?: Map<string, AgentDef<any, any>> };
const registry = () => (g.__gpAgents ??= new Map());

/** Register an agent (idempotent by key: re-import in dev replaces it). */
export function defineAgent<I, O>(def: AgentDef<I, O>): AgentDef<I, O> {
  if (!/^[a-z][a-z0-9_]*$/.test(def.key)) throw new Error(`Ключ агента «${def.key}»: только a-z, 0-9, _`);
  registry().set(def.key, def as AgentDef<any, any>);
  return def;
}

export const getAgent = (key: string): AgentDef<any, any> | undefined => registry().get(key);
export const allAgents = (): AgentDef<any, any>[] => [...registry().values()].sort((a, b) => a.key.localeCompare(b.key));
