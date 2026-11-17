/**
 * Реклама: чистая часть (без базы, сети и времени «сейчас»). Формулы и пороги — из `@/lib/content-core/ads-insights`
 * (SA: мин. расход 30, ≥3 результатов, частота ≥4). Здесь: строки `ads_daily_v` (через `ads/repo`) → показатели, вердикты по-русски,
 * правила-фолбэк анализа (только гипотезы с окнами сравнения), до/после для журнала действий.
 *
 * У Polar и HomeStory цель рекламы — заявки и переписки, а не покупки в пикселе. Если покупок нет нигде, а заявки есть,
 * «результатом» считаются заявки (`resultKind = "leads"`): те же пороги, цена результата — цена заявки.
 */
import {
  buildActions, friendlyAdName, judge, measuresPurchases, MIN_PURCHASES, MIN_SPEND, HIGH_FREQUENCY, qualifies, rankAds,
  type AdLike, type CampaignLike, type InsightAction, type InsightLike, type Verdict, type VerdictReason,
} from "../content-core/ads-insights";

export { MIN_SPEND, MIN_PURCHASES, HIGH_FREQUENCY, qualifies, rankAds, judge, friendlyAdName };
export type { AdLike, CampaignLike, InsightLike, Verdict, VerdictReason, InsightAction };

/** Строка суточных данных по объявлению (как в `ads_daily_v`). Деньги — в центах. */
export type DailyRow = {
  date: string; campaignId: string; campaignName?: string | null; adsetId?: string | null; adId: string; adName?: string | null; creativeName?: string | null;
  spendCents: number; impressions: number; reach?: number | null; clicks: number; purchases: number; purchaseValueCents: number; leads: number; frequency?: number | null;
  business?: "polar" | "homestory" | null; currency?: string;
};

export type ResultKind = "purchases" | "leads";

export type Totals = { spend: number; impressions: number; reach: number | null; clicks: number; purchases: number; purchaseValue: number; leads: number; freqWeight: number; freqSum: number };
const emptyTotals = (): Totals => ({ spend: 0, impressions: 0, reach: null, clicks: 0, purchases: 0, purchaseValue: 0, leads: 0, freqWeight: 0, freqSum: 0 });

function add(t: Totals, r: DailyRow) {
  t.spend += r.spendCents / 100; t.impressions += r.impressions; t.clicks += r.clicks; t.purchases += r.purchases;
  t.purchaseValue += r.purchaseValueCents / 100; t.leads += r.leads;
  if (r.reach != null) t.reach = (t.reach ?? 0) + r.reach;
  if (r.frequency != null && r.impressions > 0) { t.freqWeight += r.impressions; t.freqSum += r.frequency * r.impressions; }
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Итоги → показатели. `kind = leads`: заявки подставляются в «результаты» (пороги и вердикты те же), ROAS не считается. */
export function toInsight(t: Totals, kind: ResultKind): InsightLike {
  const results = kind === "leads" ? t.leads : t.purchases;
  return {
    spend: round(t.spend), impressions: t.impressions, reach: t.reach, clicks: t.clicks,
    ctr: t.impressions > 0 ? round((t.clicks / t.impressions) * 100) : null,
    cpc: t.clicks > 0 ? round(t.spend / t.clicks) : null,
    purchases: results, purchaseValue: kind === "leads" ? 0 : round(t.purchaseValue),
    cpa: results > 0 ? round(t.spend / results) : null,
    roas: kind === "purchases" && t.spend > 0 && t.purchaseValue > 0 ? round(t.purchaseValue / t.spend, 3) : null,
    frequency: t.freqWeight > 0 ? round(t.freqSum / t.freqWeight) : null,
  };
}

export function resultKindOf(rows: DailyRow[]): ResultKind {
  const p = rows.reduce((s, r) => s + r.purchases, 0), l = rows.reduce((s, r) => s + r.leads, 0);
  return p === 0 && l > 0 ? "leads" : "purchases";
}

export type AdReport = {
  kind: ResultKind; currency: string; from: string | null; to: string | null; days: number;
  overview: InsightLike; campaigns: CampaignLike[]; ads: AdLike[];
  /** Кампании без бренда: показываются отдельно, не угадываются по имени. */
  unassigned: { campaignId: string; campaignName: string; spend: number }[];
};

export function buildReport(rows: DailyRow[]): AdReport {
  const kind = resultKindOf(rows);
  const all = emptyTotals();
  const byCamp = new Map<string, { name: string; t: Totals }>();
  const byAd = new Map<string, { row: DailyRow; t: Totals }>();
  const days = new Set<string>();
  const unassigned = new Map<string, { campaignId: string; campaignName: string; spend: number }>();
  for (const r of rows) {
    add(all, r); days.add(r.date);
    const c = byCamp.get(r.campaignId) ?? { name: r.campaignName ?? "", t: emptyTotals() };
    if (r.campaignName) c.name = r.campaignName;
    add(c.t, r); byCamp.set(r.campaignId, c);
    const a = byAd.get(r.adId) ?? { row: r, t: emptyTotals() };
    a.row = { ...a.row, adName: r.adName ?? a.row.adName, campaignName: r.campaignName ?? a.row.campaignName };
    add(a.t, r); byAd.set(r.adId, a);
    if (!r.business) {
      const u = unassigned.get(r.campaignId) ?? { campaignId: r.campaignId, campaignName: r.campaignName ?? "", spend: 0 };
      u.spend = round(u.spend + r.spendCents / 100); unassigned.set(r.campaignId, u);
    }
  }
  const sorted = [...days].sort();
  return {
    kind, currency: rows[0]?.currency ?? "EUR", from: sorted[0] ?? null, to: sorted[sorted.length - 1] ?? null, days: days.size,
    overview: toInsight(all, kind),
    campaigns: [...byCamp.entries()].map(([campaignId, c]) => ({ campaignId, campaignName: c.name, ...toInsight(c.t, kind) })).sort((a, b) => b.spend - a.spend),
    ads: [...byAd.entries()].map(([adId, a]) => ({ adId, adName: a.row.adName ?? "", adsetName: a.row.creativeName ?? "", campaignName: a.row.campaignName ?? "", ...toInsight(a.t, kind) })).sort((a, b) => b.spend - a.spend),
    unassigned: [...unassigned.values()].sort((a, b) => b.spend - a.spend),
  };
}

// ------------------------------------------------------------------ words

export const VERDICT_RU: Record<Verdict, string> = { working: "Работает", early: "Мало данных", attention: "Требует внимания", unmeasured: "Не измеряется" };
export const REASON_RU: Record<VerdictReason, (kind: ResultKind) => string> = {
  enough: (k) => `расход и ${k === "leads" ? "заявок" : "покупок"} достаточно для сравнения`,
  lowSpend: () => `расход меньше ${MIN_SPEND}: рано делать выводы`,
  fewPurchases: (k) => `меньше ${MIN_PURCHASES} ${k === "leads" ? "заявок" : "покупок"}: рано делать выводы`,
  noPurchases: (k) => `расход есть, а ${k === "leads" ? "заявок" : "покупок"} нет`,
  lowRoas: () => "реклама приносит меньше, чем стоит (ROAS ниже 1)",
  highFrequency: () => `частота показов ${HIGH_FREQUENCY}+ на человека: аудитория устала`,
  noMeasure: () => "результаты не измеряются (нет пикселя или заявок)",
};

export function verdictOf(row: InsightLike, kind: ResultKind, measured: boolean) {
  const j = judge(row, measured);
  return { ...j, word: VERDICT_RU[j.verdict], why: REASON_RU[j.reason](kind) };
}

/** Действия (до 3) словами по-русски: числа берутся из показателей, ничего не придумывается. */
export function actionText(a: InsightAction, kind: ResultKind): string {
  const p = a.params;
  const res = kind === "leads" ? "заявок" : "покупок";
  const eur = (n?: number) => (n === undefined ? "" : `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(n)} €`);
  switch (a.kind) {
    case "noPurchasesAtAll": return `Расход ${eur(p.spend)}, а ${res} нигде не записано: проверьте пиксель или форму заявок, прежде чем судить о рекламе.`;
    case "noResultsCampaign": return `Кампания «${p.name}» потратила ${eur(p.spend)} (${p.share}% расхода) без ${res}. Проверьте оффер и аудиторию; отключать или менять бюджет решаете вы.`;
    case "highFrequency": return `Частота показов ${p.frequency}: одни и те же люди видят рекламу слишком часто. Стоит освежить креатив.`;
    case "bestAd": return `Лучший подтверждённый сигнал: «${p.name}» — ${p.purchases} ${res} при расходе ${eur(p.spend)}${p.roas ? `, ROAS ${p.roas}×` : ""}. Сделайте похожий материал для следующего теста.`;
    case "wait": return `Объявлений с малым расходом: ${p.count}. Подождите, пока наберётся ${MIN_SPEND} € расхода и ${MIN_PURCHASES} ${res}.`;
    default: return "Явных проблем по порогам нет. Ничего менять не нужно.";
  }
}
export const actionsOf = (report: AdReport) => buildActions({ overview: report.overview, campaigns: report.campaigns, ads: report.ads });

export function isMeasured(report: AdReport): boolean { return measuresPurchases(report.overview); }

// ------------------------------------------------------------------ rules analysis (fallback without a model)

export type Hypothesis = {
  title: string;
  /** Что наблюдаем (факт с числами). */
  observation: string;
  /** Гипотеза: не причинность, а предположение. */
  hypothesis: string;
  /** Окна сравнения: до и после, даты. */
  windows: { before: { from: string; to: string }; after: { from: string; to: string } };
  /** Метрика для проверки из каталога метрик или «ads». */
  metric: string;
  confidence: "low" | "medium";
};

export type AnalysisFacts = {
  period: { from: string; to: string }; kind: ResultKind; currency: string;
  overview: InsightLike; campaigns: { name: string; spend: number; results: number; cpa: number | null; frequency: number | null; verdict: string }[];
  ads: { name: string; spend: number; results: number; cpa: number | null; roas: number | null; verdict: string }[];
  actions: string[]; enoughData: boolean;
};

const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Половины периода как окна «до» и «после». */
export function halves(from: string, to: string) {
  const total = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  const h = Math.floor(total / 2);
  return { total, before: { from, to: dayAdd(from, h - 1) }, after: { from: dayAdd(from, h), to } };
}

export function factsOf(report: AdReport): AnalysisFacts | null {
  if (!report.from || !report.to) return null;
  const measured = isMeasured(report);
  return {
    period: { from: report.from, to: report.to }, kind: report.kind, currency: report.currency, overview: report.overview,
    campaigns: report.campaigns.slice(0, 20).map((c) => ({ name: c.campaignName || c.campaignId, spend: c.spend, results: c.purchases, cpa: c.cpa, frequency: c.frequency, verdict: verdictOf(c, report.kind, measured).word })),
    ads: rankAds(report.ads).slice(0, 30).map((a) => ({ name: friendlyAdName(a, "Объявление"), spend: a.spend, results: a.purchases, cpa: a.cpa, roas: a.roas, verdict: verdictOf(a, report.kind, measured).word })),
    actions: actionsOf(report).map((a) => actionText(a, report.kind)),
    enoughData: report.overview.spend >= MIN_SPEND && report.days >= 7,
  };
}

/**
 * Правила-фолбэк: что видно по порогам и какие гипотезы стоит проверить. Меньше порогов (расход < 30, период < 7 дней) —
 * только «мало данных», без гипотез. Каждая гипотеза несёт окна «до» и «после»; причинность не утверждается.
 */
export function analyzeByRules(report: AdReport): { summary: string[]; hypotheses: Hypothesis[]; enoughData: boolean } {
  const facts = factsOf(report);
  if (!facts) return { summary: ["Данных за период нет: загрузите отчёт или введите строки вручную."], hypotheses: [], enoughData: false };
  const w = halves(facts.period.from, facts.period.to);
  const summary = [...facts.actions];
  if (!facts.enoughData) {
    return { summary: [`Мало данных: расход ${facts.overview.spend} при периоде ${w.total} дн. Нужно хотя бы ${MIN_SPEND} расхода и 7 дней; выводов пока не делаем.`, ...summary], hypotheses: [], enoughData: false };
  }
  const hyps: Hypothesis[] = [];
  const measured = isMeasured(report);
  const res = report.kind === "leads" ? "заявок" : "покупок";
  const metric = report.kind === "leads" ? "ads_leads" : "ads_purchases";
  const fatigued = report.campaigns.filter((c) => (c.frequency ?? 0) >= HIGH_FREQUENCY).sort((a, b) => (b.frequency ?? 0) - (a.frequency ?? 0))[0];
  if (fatigued) {
    hyps.push({
      title: `Освежить креатив в «${fatigued.campaignName || fatigued.campaignId}»`,
      observation: `Частота показов ${fatigued.frequency} при расходе ${fatigued.spend}.`,
      hypothesis: "Возможно, аудитория устала от одного и того же материала; новый креатив мог бы вернуть интерес. Причина не доказана.",
      windows: { before: w.before, after: w.after }, metric, confidence: "low",
    });
  }
  const best = measured ? rankAds(report.ads).find((a) => judge(a, true).verdict === "working") : undefined;
  if (best) {
    hyps.push({
      title: `Повторить подход объявления «${friendlyAdName(best, "Объявление")}»`,
      observation: `${best.purchases} ${res} при расходе ${best.spend}${best.cpa !== null ? `, цена результата ${best.cpa}` : ""}.`,
      hypothesis: "Возможно, этот формат или оффер работает лучше остальных; проверим на похожем материале. Выборка небольшая, причина не доказана.",
      windows: { before: w.before, after: w.after }, metric, confidence: best.purchases >= MIN_PURCHASES * 3 ? "medium" : "low",
    });
  }
  const worst = measured ? report.campaigns.filter((c) => c.purchases === 0 && c.spend >= MIN_SPEND && report.overview.spend > 0 && c.spend / report.overview.spend >= 0.25).sort((a, b) => b.spend - a.spend)[0] : undefined;
  if (worst) {
    hyps.push({
      title: `Пересобрать оффер кампании «${worst.campaignName || worst.campaignId}»`,
      observation: `Расход ${worst.spend} без ${res} за ${w.total} дн.`,
      hypothesis: "Возможно, оффер или аудитория не совпадают с запросом людей. Сравним две половины периода после правки.",
      windows: { before: w.before, after: w.after }, metric, confidence: "low",
    });
  }
  if (!hyps.length) summary.push("Гипотез по порогам нет: ничего не мешает продолжать как есть.");
  return { summary, hypotheses: hyps.slice(0, 3), enoughData: true };
}

/** Проверка ответа модели: только известные имена и числа из фактов, окна внутри периода, без «причина доказана». */
export function validateHypotheses(hyps: Hypothesis[], facts: AnalysisFacts): string[] {
  const issues: string[] = [];
  const ok = new Set((JSON.stringify(facts).match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(",", ".")));
  for (const h of hyps) {
    for (const k of ["before", "after"] as const) {
      const wd = h.windows[k];
      if (wd.from < facts.period.from || wd.to > facts.period.to || wd.from > wd.to) issues.push(`Окно «${k}» вне периода анализа`);
    }
    for (const n of (`${h.observation} ${h.title}`.match(/\d+(?:[.,]\d+)?/g) ?? []).map((x) => x.replace(",", "."))) {
      if (!ok.has(n) && Number(n) > 12) issues.push(`Число «${n}» не из фактов`);
    }
    if (/(?:доказано|точно из-за|именно поэтому|гарантированно)/i.test(h.hypothesis)) issues.push("Гипотеза выдаёт предположение за доказанную причину");
  }
  return issues;
}

// ------------------------------------------------------------------ before / after

export type BacktestVerdict = "better" | "worse" | "unclear" | "too_little_data";
export const BACKTEST_RU: Record<BacktestVerdict, string> = { better: "Стало лучше", worse: "Стало хуже", unclear: "Неясно", too_little_data: "Мало данных" };
/** Минимум дней в каждом окне и расход в каждом окне; изменение цены результата меньше порога — «неясно». */
export const BACKTEST_MIN_DAYS = 3;
export const BACKTEST_MIN_SPEND = MIN_SPEND / 2;
export const BACKTEST_THRESHOLD = 0.2;

export type Window = { from: string; to: string };
export type BacktestMetrics = { before: { spend: number; results: number; cpa: number | null; days: number }; after: { spend: number; results: number; cpa: number | null; days: number }; changePct: number | null };

export function windowsAround(at: string, span = 7): { before: Window; after: Window } {
  return { before: { from: dayAdd(at, -span), to: dayAdd(at, -1) }, after: { from: dayAdd(at, 1), to: dayAdd(at, span) } };
}

function sumWindow(rows: DailyRow[], w: Window, kind: ResultKind) {
  const inW = rows.filter((r) => r.date >= w.from && r.date <= w.to);
  const t = emptyTotals();
  for (const r of inW) add(t, r);
  const results = kind === "leads" ? t.leads : t.purchases;
  return { spend: round(t.spend), results, cpa: results > 0 ? round(t.spend / results) : null, days: new Set(inW.map((r) => r.date)).size };
}

/**
 * До/после для действия в кабинете. Наблюдение, не причина: в те же дни меняются сезон, спрос и другие объявления.
 * «Лучше/хуже» только при данных в обоих окнах и изменении цены результата больше порога.
 */
export function backtest(rows: DailyRow[], before: Window, after: Window, kind: ResultKind): { verdict: BacktestVerdict; metrics: BacktestMetrics } {
  const b = sumWindow(rows, before, kind), a = sumWindow(rows, after, kind);
  const metrics: BacktestMetrics = { before: b, after: a, changePct: null };
  if (b.days < BACKTEST_MIN_DAYS || a.days < BACKTEST_MIN_DAYS || b.spend < BACKTEST_MIN_SPEND || a.spend < BACKTEST_MIN_SPEND) return { verdict: "too_little_data", metrics };
  if (b.cpa === null || a.cpa === null) {
    if (b.results === 0 && a.results === 0) return { verdict: "unclear", metrics };
    return { verdict: a.results > b.results ? "better" : "worse", metrics };
  }
  metrics.changePct = round(((a.cpa - b.cpa) / b.cpa) * 100, 1);
  const ch = (a.cpa - b.cpa) / b.cpa;
  return { verdict: Math.abs(ch) < BACKTEST_THRESHOLD ? "unclear" : ch < 0 ? "better" : "worse", metrics };
}
