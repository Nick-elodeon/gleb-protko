/**
 * content-core — pure functions shared by wave 5 packages (no DB, no network, no env). Ported from Social Assist with
 * their tests (tests/content-core/*). Import from here or from the module file.
 *
 *   composition schema v2      carousel-composition, carousel-composition-policy, carousel-alt-text, revision
 *   quality                    carousel-quality-gate (SA), gp-checks (GP rules), slide-lint (layers)
 *   layers / theme             carousel-layout (SlideLayout v2), carousel-theme (contrast)
 *   presets / seasons          carousel-style-presets, seasonal (LV/EU occasions, Easter)
 *   trends / viral             trends (RSS/Wikipedia parsers, blocked topics), viral-videos, viral-parsers
 *   ads                        ads-insights (verdicts, thresholds, actions)
 *   SEO                        seo-audit-report (score by category, diff, CSV), seo-types
 *   money                      ai-pricing / model-prices (SA USD micros — reference; GP budget uses src/lib/ai/pricing.ts)
 */
export * from './carousel-composition';
export * from './carousel-quality-gate';
export * from './gp-checks';
export * from './carousel-style-presets';
export * from './seasonal';
export { lintSlideLayouts } from './slide-lint';
export * from './ads-insights';
export { slideCopyRevisionInstruction } from './revision';
export type { SeoAuditResult, SeoFinding, SeoPage } from './seo-types';
