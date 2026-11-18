/**
 * Our verdict on Google's own recommendations (C.1 п.9, rules A4 / A5, `05` §2.1). Pure and deterministic: «безопасно» (can be applied
 * by hand after a look), «спорно» (think first) and «игнорировать» (with the reason). NOTHING is applied or dismissed by the panel in M2.
 *   A4  Smart Bidding (tCPA / tROAS / maximize) before 15 conversions in 30 days → ignore: the model has nothing to learn from;
 *   A5  broad match / «add keyword» in broad / display and partner expansion → ignore until 30+ conversions a month;
 *   everything that raises the budget or changes the bidding strategy is at least «спорно»; assets (sitelinks, callouts) are «безопасно».
 */
export type Verdict = "safe" | "disputed" | "ignore";
export type RecCtx = { conversions30d: number };

export const VERDICT_LABEL: Record<Verdict, string> = { safe: "безопасно", disputed: "спорно", ignore: "игнорировать" };

const SMART_BIDDING = new Set(["TARGET_CPA_OPT_IN", "TARGET_ROAS_OPT_IN", "MAXIMIZE_CONVERSIONS_OPT_IN", "MAXIMIZE_CONVERSION_VALUE_OPT_IN", "ENHANCED_CPC_OPT_IN", "UPGRADE_SMART_SHOPPING_CAMPAIGN_TO_PERFORMANCE_MAX", "FORECASTING_SET_TARGET_CPA", "FORECASTING_SET_TARGET_ROAS", "SET_TARGET_CPA", "SET_TARGET_ROAS"]);
const BROAD = new Set(["USE_BROAD_MATCH_KEYWORD", "KEYWORD_MATCH_TYPE", "SEARCH_PARTNERS_OPT_IN", "DISPLAY_EXPANSION_OPT_IN", "PERFORMANCE_MAX_OPT_IN"]);
const ASSETS = new Set(["SITELINK_ASSET", "CALLOUT_ASSET", "CALL_ASSET", "STRUCTURED_SNIPPET_ASSET", "IMAGE_ASSET", "LEAD_FORM_ASSET", "PRICE_ASSET", "PROMOTION_ASSET", "REPAIR_DISAPPROVED_AD", "RESPONSIVE_SEARCH_AD_IMPROVE_AD_STRENGTH", "REMOVE_REDUNDANT_KEYWORD", "REMOVE_NON_CONVERTING_KEYWORDS_NOT_ELIGIBLE"]);
const BUDGET = new Set(["CAMPAIGN_BUDGET", "FORECASTING_CAMPAIGN_BUDGET", "MARGINAL_ROI_CAMPAIGN_BUDGET", "MOVE_UNUSED_BUDGET", "RAISE_TARGET_CPA_BID_TOO_LOW"]);

export const SMART_BIDDING_MIN_CONVERSIONS = 15;
export const BROAD_MATCH_MIN_CONVERSIONS = 30;

export function classifyRecommendation(type: string, payload: Record<string, unknown>, ctx: RecCtx): { verdict: Verdict; reason: string } {
  const t = type.toUpperCase();
  const kw = (payload.keyword as { matchType?: string | null } | null)?.matchType;
  if (SMART_BIDDING.has(t) || t.includes("TARGET_CPA") || t.includes("TARGET_ROAS") || t.includes("MAXIMIZE_CONVERSION")) {
    if (ctx.conversions30d < SMART_BIDDING_MIN_CONVERSIONS)
      return { verdict: "ignore", reason: `Правило A4: автоматические ставки рано, у вас ${ctx.conversions30d} конверсий за 30 дней (нужно от ${SMART_BIDDING_MIN_CONVERSIONS}). Платформе не на чем учиться.` };
    return { verdict: "disputed", reason: "Смена стратегии ставок сбрасывает обучение: решайте сами и не в пик." };
  }
  if (BROAD.has(t) || (t === "KEYWORD" && kw === "BROAD")) {
    if (ctx.conversions30d < BROAD_MATCH_MIN_CONVERSIONS)
      return { verdict: "ignore", reason: `Правило A5: широкое соответствие и расширение показов без ${BROAD_MATCH_MIN_CONVERSIONS} конверсий в месяц уводят бюджет в нерелевантные запросы (сейчас ${ctx.conversions30d}).` };
    return { verdict: "disputed", reason: "Широкое соответствие допустимо с минус-словами и наблюдением за запросами." };
  }
  if (BUDGET.has(t)) return { verdict: "disputed", reason: "Google предлагает потратить больше. Сначала проверьте цену заявки по CRM, а не по конверсиям Google." };
  if (ASSETS.has(t)) return { verdict: "safe", reason: "Дополнение или починка объявления: не меняет ставки и бюджет. Проверьте текст на язык и формулировки." };
  if (t === "KEYWORD") return { verdict: "disputed", reason: "Новый ключ: добавляйте только после просмотра поисковых запросов и объёма." };
  return { verdict: "disputed", reason: "Не знаем этот вид рекомендации: смотрите вручную, ничего не применяем вслепую." };
}

/** A7: Auto-Apply switched on in the account lets Google change budgets, keywords and ads by itself. */
export function autoApplyWarning(types: { type: string; enabled: boolean }[]): { on: boolean; types: string[]; text: string | null } {
  const on = types.filter((x) => x.enabled).map((x) => x.type);
  if (!on.length) return { on: false, types: [], text: null };
  return {
    on: true, types: on,
    text: `В аккаунте включено автоприменение рекомендаций Google (${on.length}). Google меняет кампании без вас. Отключите: «Рекомендации → Автоприменение» и снимите все флажки.`,
  };
}
