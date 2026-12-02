/**
 * «Офис маркетологов»: the shapes shared by the facts, the roles, the rules and the screen. Pure (no server import): the page imports it.
 * Every number the office shows comes from `OfficeFacts` — the roles may only cite numbers that are in it (checked in `verify.ts`).
 */
import type { Business } from "@/lib/db/schema";

export type Evidence = { metric: string; value: string };

export type OfficeAction = {
  priority: number;
  title: string;
  /** What to do, step by step, plain words. */
  what: string;
  why: string;
  evidence: Evidence[];
  expectedEffect: string;
  risk: string;
  /** Where the work is: the cabinet, the site, the texts of the ads, tracking. */
  area: "кабинет" | "сайт" | "тексты" | "аналитика" | "бюджет";
  horizon: "сегодня" | "неделя" | "месяц";
  confidence: "high" | "medium" | "low";
  /** What the devil's advocate said against it (empty when nothing). */
  challenge: string;
  /** Set by `verify.ts`: every cited number was found in the facts. */
  verified?: boolean;
  /** Evidence lines whose numbers were not found in the facts (removed from `evidence`). */
  dropped?: Evidence[];
};

export type OfficeReport = {
  summary: string;
  verdict: string;
  actions: OfficeAction[];
  /** Actions whose numbers did not match the data: shown apart, never as a recommendation. */
  unverified: OfficeAction[];
  dataGaps: string[];
  disagreements: string[];
  watch: string[];
};

export type ExpertFinding = { title: string; detail: string; severity: "high" | "medium" | "low"; evidence: Evidence[] };
export type ExpertProposal = { title: string; why: string; evidence: Evidence[]; impact: string; effort: "low" | "medium" | "high" };
export type ExpertNote = {
  role: RoleKey; title: string; headline: string;
  findings: ExpertFinding[]; actions: ExpertProposal[]; questions: string[];
  /** Devil's advocate only. */
  challenges?: { target: string; objection: string; evidence: Evidence[]; verdict: "keep" | "weaken" | "drop" }[];
  mode: "ai" | "rules" | "failed"; costCents: number; model: string | null; error?: string | null;
};

export type RoleKey = "ppc" | "performance" | "analyst" | "local" | "devil" | "chief";

export type FactsTotals = {
  spend_eur: number; impressions: number; clicks: number; ctr_pct: number | null; cpc_eur: number | null; conversions: number;
  conv_rate_pct: number | null; cost_per_conversion_eur: number | null; conversion_value_eur: number; roas: number | null;
};

export type OfficeFacts = {
  v: 1;
  business: Business;
  brand: { name: string; about: string; market: string };
  period: { from: string; to: string; days: number; label: string; prev_from: string; prev_to: string };
  currency: string;
  totals: FactsTotals;
  prev: FactsTotals | null;
  change_pct: Record<string, number | null>;
  crm: { leads: number; cost_per_lead_eur: number | null; target_cpl_eur: number | null };
  search_share: { impression_share_pct: number | null; lost_budget_pct: number | null; lost_rank_pct: number | null; top_pct: number | null; abs_top_pct: number | null };
  daily: { d: string; spend_eur: number; clicks: number; conv: number }[];
  campaigns: Record<string, string | number | null>[];
  ad_groups: Record<string, string | number | null>[];
  keywords: Record<string, string | number | null>[];
  quality: { keywords_with_score: number; avg_qs: number | null; low_qs_keywords: number; low_qs_spend_eur: number; below_avg_ctr: number; below_avg_relevance: number; below_avg_landing: number };
  search_terms: {
    terms: number; cost_eur: number; waste_eur: number; waste_terms: number; irrelevant_eur: number;
    top: Record<string, string | number | null>[];
    suggested_negatives: { term: string; reason: string; cost_eur: number; clicks: number }[];
  };
  breakdowns: { dow: Record<string, string | number | null>[]; hour: Record<string, string | number | null>[]; device: Record<string, string | number | null>[] };
  data_quality: { last_day: string | null; missing_days: string[]; missing_days_count: number; today_in_period: boolean; conversions_tracked: boolean; breakdowns_available: boolean; notes: string[] };
};

export const ROLE_TITLE: Record<RoleKey, string> = {
  ppc: "PPC-специалист Google Ads",
  performance: "Перформанс-маркетолог",
  analyst: "Аналитик-статистик",
  local: "Эксперт по рынку Риги и текстам (LV/RU)",
  devil: "Адвокат дьявола",
  chief: "Руководитель офиса",
};
export const ROLE_FOCUS: Record<RoleKey, string> = {
  ppc: "структура кампаний, типы соответствия, ключи и Quality Score, ставки и стратегии, поисковые запросы и минус-слова, потерянная доля показов",
  performance: "деньги: распределение бюджета между кампаниями, цена конверсии и отдача, заявки CRM против конверсий Google, масштабирование и цели",
  analyst: "достаточно ли данных, тренды по дням, сравнение с прошлым периодом, дни недели, часы, устройства, пропуски данных, ограничения атрибуции",
  local: "рынок Риги на латышском и русском: языки ключей и запросов, намерение запросов, темы и тексты объявлений, сезонность",
  devil: "оспаривает выводы и предложения остальных: где мало данных, где перепутаны причина и следствие, где совет навредит",
  chief: "сводит мнения в один отчёт с приоритетами, каждое действие — с цифрами",
};

export const AREA_VALUES = ["кабинет", "сайт", "тексты", "аналитика", "бюджет"] as const;
export const HORIZON_VALUES = ["сегодня", "неделя", "месяц"] as const;
export const CONFIDENCE_RU: Record<OfficeAction["confidence"], string> = { high: "уверенно", medium: "скорее да", low: "проверить" };
