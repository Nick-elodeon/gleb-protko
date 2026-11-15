/**
 * Types of the SEO crawler result (from Social Assist `src/server/seo-audit-crawl.ts`). The crawler itself is package F:
 * it must fetch pages only through `safeFetch` (`src/lib/safe-fetch.ts`) and treat page text as untrusted.
 */
export type SeoFinding = { code: string; severity: 'critical' | 'warning' | 'info'; url: string; evidence: string; recommendation: string; /** Raw facts behind `evidence`. Absent in older stored runs. */ params?: Record<string, string | number> };
export type SeoPage = {
  url: string; finalUrl: string; status: number; redirectCount: number; title: string | null; description: string | null;
  canonical: string | null; noindex: boolean; h1Count: number; internalLinks: string[]; internalLinkCount: number; missingAltImages: number;
  internalLinksTruncated: boolean; hreflang: Array<{ language: string; href: string }>; hreflangCount: number;
  jsonLdBlocks: number; invalidJsonLdBlocks: number; depth: number | null;
  /** Added in the v2 report; absent in results stored before it. */
  wordCount?: number; h2Count?: number; hasViewport?: boolean; htmlLang?: string | null; ogComplete?: boolean; mixedContent?: number; imageCount?: number; schemaTypes?: string[]; bytes?: number; ms?: number;
};
export type SeoAuditResult = {
  startUrl: string; pages: SeoPage[]; findings: SeoFinding[]; coverage: { requested: number; crawled: number; limit: number; complete: boolean; reason: string | null; findingsTruncated: boolean };
};
