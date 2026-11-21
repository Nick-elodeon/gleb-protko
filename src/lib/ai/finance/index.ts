export { categorizeMonth, guessCategory, applyCategory, categorizerAgent, lessonPrefix, ruleCategory, historyCategory, lessonCategory, CATEGORIZER_RULES } from "./categorize";
export { learnFromEdits, rememberSupplier, categoryShadowReport } from "./learn";
export { buildMonthReport, offerClose, monthFacts, runFinanceMonth, runFinancePortion, monthReportAgent, prevMonth, MONTH_REPORT_RULES, type MonthReport } from "./month";

/** Названия функций P9 для владельца (в тени и журнале). */
export async function financeFnTitle(fn: string): Promise<string | null> {
  const { t } = await import("@/i18n");
  return fn === "finance.category" ? t("decisions.fin.fnCategory") : fn === "finance.close" ? t("decisions.fin.fnClose") : null;
}
