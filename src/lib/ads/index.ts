/** Реклама (пакет F): отчёты по объявлениям, импорт, анализ, история. Импорт этого файла регистрирует агент `ads_analyst`. */
import "./analysis";
export * from "./core";
export * from "./data";
export { parseAdsCsv, importAdRows, normalizeRow, MAX_CSV_BYTES, MANUAL_ACCOUNT, type ParsedAds, type ImportRow, type ImportResult } from "./import";
export { startAnalysis, executeAnalysis, cancelAnalysis, listRuns, getRun, runAdsHypothesis, requestHypotheses, adsAnalyst, AdsAnalysisOutput, type AnalysisResult } from "./analysis";
export { addActivity, ActivityInput, listActivity, runBacktest, proposeLesson, listAdLessons, ACTIVITY_CATEGORIES, type ActivityCategory } from "./history";
