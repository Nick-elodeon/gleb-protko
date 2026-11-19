/**
 * AI analysis of marketing (M7): the shapes of the aggregated facts, of the analysis and of the ideas / hypotheses.
 * Client-safe (no database). The model output is validated by `AnalysisOutput` (zod) and then by `validateOutput` (digits only through
 * `{f:id}` references in the explaining texts, no links, no unknown fact ids).
 */
import { z } from "zod";

export const PARAM_KEYS = ["spend", "leads", "cpl", "ctr", "cpc", "budget", "campaigns", "creatives", "search_terms", "content", "funnel"] as const;
export type ParamKey = (typeof PARAM_KEYS)[number];
export const PARAM_LABEL: Record<ParamKey, string> = {
  spend: "Расход", leads: "Заявки", cpl: "Цена заявки", ctr: "Кликабельность (CTR)", cpc: "Цена клика (CPC)", budget: "Темп бюджета",
  campaigns: "Кампании", creatives: "Объявления и креативы", search_terms: "Поисковые запросы", content: "Контент", funnel: "Путь до денег",
};
export const CHANNELS = ["all", "meta", "google", "content", "crm"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABEL: Record<Channel, string> = { all: "Все каналы", meta: "Meta", google: "Google", content: "Контент", crm: "CRM и воронка" };

export const VERDICTS = ["good", "watch", "bad", "unknown"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const VERDICT_LABEL: Record<Verdict, string> = { good: "в порядке", watch: "присмотреться", bad: "требует внимания", unknown: "мало данных" };

export const PRIORITIES = ["high", "medium", "low"] as const;
export const PRIORITY_LABEL = { high: "Высокий", medium: "Средний", low: "Низкий" } as const;

// Model output: an over-long text is cut at a word boundary instead of failing the whole analysis (live 19.11: one 340-char comment rejected everything).
const cut = (max: number) => (v: unknown) => (typeof v === "string" && v.trim().length > max ? `${v.trim().slice(0, max - 1).replace(/\s+\S*$/, "")}…` : v);
const text = (max: number, min = 1) => z.preprocess(cut(max), z.string().trim().min(min).max(max));
const capped = <T extends z.ZodTypeAny>(item: T, max: number) => z.preprocess((v) => (Array.isArray(v) ? v.slice(0, max) : v ?? []), z.array(item).max(max));

export const ParamNote = z.object({ key: z.enum(PARAM_KEYS), verdict: z.enum(VERDICTS), comment: text(320) });
export type ParamNote = z.infer<typeof ParamNote>;

export const IdeaBody = z.object({
  title: text(120),
  /** Why: which numbers say so (references `{f:id}` in the model answer; plain text with numbers after substitution). */
  why: text(420),
  what: text(420),
  channel: z.enum(CHANNELS).default("all"),
  impact: z.enum(PRIORITIES).default("medium"),
  effort: z.enum(PRIORITIES).default("medium"),
});
export type IdeaBody = z.infer<typeof IdeaBody>;

export const HypothesisBody = z.object({
  title: text(120),
  /** «Если … то … потому что …» */
  hypothesis: text(420),
  why: text(420),
  howToTest: text(420),
  metric: text(80),
  expectedEffect: text(240),
  durationDays: z.number().int().min(3).max(90),
  /** Test budget in whole euros; 0 = no extra money. Never applied anywhere: it is a proposal for a person. */
  budgetEur: z.number().int().min(0).max(1000),
  channel: z.enum(CHANNELS).default("all"),
  priority: z.enum(PRIORITIES).default("medium"),
});
export type HypothesisBody = z.infer<typeof HypothesisBody>;

export const AnalysisOutput = z.object({
  summary: text(1100, 40),
  params: capped(ParamNote, 12),
  ideas: capped(IdeaBody, 6),
  hypotheses: capped(HypothesisBody, 5),
});
export type AnalysisOutput = z.infer<typeof AnalysisOutput>;

/** What is stored in `marketing_analyses.summary`. */
export type AnalysisSummary = { summary: string; params: ParamNote[] };

/** One aggregated number with an id the model may refer to (`{f:f3}`). */
export type InsightFact = { id: string; label: string; value: number | string; unit: "cents" | "count" | "pct" | "ratio" | "text" | "date" };

export type Totals = { spendCents: number; impressions: number; clicks: number; leads: number };
export type CampaignRow = { name: string; spendCents: number; clicks: number; impressions: number; leads: number; prevSpendCents: number | null; prevLeads: number | null };
export type AdRow = { name: string; spendCents: number; impressions: number; clicks: number; leads: number; frequency: number | null; ctrDropPct: number | null };
export type TermAgg = { terms: number; wasteTerms: number; wasteCents: number; totalCostCents: number; top: { term: string; costCents: number; clicks: number }[] };
export type ContentAgg = { posts: number; reach: number; engagement: number; savesShares: number; prevReach: number | null; best: string | null };

/** The aggregated, personal-data-free picture of one business over a period and the one before it. */
export type BizFacts = {
  business: "polar" | "homestory";
  from: string; to: string; days: number; prevFrom: string | null; prevTo: string | null;
  cur: Totals; prev: Totals | null;
  byPlatform: { meta: Totals; google: Totals };
  targetCplCents: number | null;
  budget: { monthlyCents: number; spentMtdCents: number; dayOfMonth: number; daysInMonth: number } | null;
  campaigns: CampaignRow[];
  ads: AdRow[];
  terms: TermAgg | null;
  content: ContentAgg | null;
  /** CRM funnel (counts only). */
  funnel: { leads: number; results: number; paid: number; revenueCents: number; prevLeads: number | null } | null;
  dataDays: number;
  lastDay: string | null;
};
export type InsightFacts = { scope: "polar" | "homestory" | "all"; from: string; to: string; days: number; businesses: BizFacts[] };
