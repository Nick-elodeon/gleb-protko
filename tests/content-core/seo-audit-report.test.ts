import { describe, expect, it } from 'vitest';
import { buildReport, CATALOG, entryText } from '@/lib/content-core/seo-audit-report';
import type { SeoAuditResult, SeoFinding, SeoPage } from '@/lib/content-core/seo-types';

const page = (url: string, extra: Partial<SeoPage> = {}): SeoPage => ({ url, finalUrl: url, status: 200, redirectCount: 0, title: 'T', description: 'D', canonical: url, noindex: false, h1Count: 1, internalLinks: [], internalLinkCount: 0, missingAltImages: 0, internalLinksTruncated: false, hreflang: [], hreflangCount: 0, jsonLdBlocks: 0, invalidJsonLdBlocks: 0, depth: 0, ...extra });
const find = (code: string, url: string, severity: SeoFinding['severity'] = 'warning'): SeoFinding => ({ code, severity, url, evidence: '', recommendation: '' });
const result = (pages: SeoPage[], findings: SeoFinding[]): SeoAuditResult => ({ startUrl: pages[0].url, pages, findings, coverage: { requested: pages.length, crawled: pages.length, limit: 50, complete: true, reason: null, findingsTruncated: false } });

describe('seo audit report', () => {
  const pages = ['a', 'b', 'c', 'd', 'e', 'f'].map((x, index) => page(`https://x.lv/${x}`, { depth: index === 0 ? 0 : 1 }));
  it('scores a clean site at 100 and a noisy one lower', () => {
    expect(buildReport(result(pages, [])).score).toBe(100);
    const noisy = buildReport(result(pages, pages.map(item => find('title-missing', item.url, 'critical'))));
    expect(noisy.score).toBeLessThan(100);
    expect(noisy.actions[0]?.code).toBe('title-missing');
  });
  it('caps the score when the home page is hidden from Google', () => {
    const hidden = [page('https://x.lv/', { noindex: true }), ...pages.slice(1)];
    const report = buildReport(result(hidden, [find('noindex', 'https://x.lv/', 'critical')]));
    expect(report.score).toBeLessThanOrEqual(25);
    expect(report.capped).toBe(true);
  });
  it('does not count checks that old stored results cannot have run', () => {
    const old = buildReport(result(pages, []));
    expect(old.categories.find(category => category.id === 'mobile')?.score).toBeNull();
    const fresh = buildReport(result(pages.map(item => ({ ...item, wordCount: 400 })), []));
    expect(fresh.categories.find(category => category.id === 'mobile')?.score).toBe(100);
  });
  it('has plain text in every language for every catalogued check', () => {
    for (const code of Object.keys(CATALOG)) for (const locale of ['ru', 'en', 'lv'] as const) {
      const text = entryText(code, locale);
      expect(text.title.length).toBeGreaterThan(5); expect(text.how.length).toBeGreaterThan(5);
    }
  });
  it('ignores the languages category for single-language sites', () => {
    expect(buildReport(result(pages, [])).categories.find(category => category.id === 'languages')?.score).toBeNull();
  });
});

import { diffReports, lastHistoryPoints, shareSummary, sparklinePoints, type Report } from '@/lib/content-core/seo-audit-report';
describe('report history, diff and share', () => {
  const check = (code: string, severity: 'critical' | 'warning' | 'info' = 'warning') => ({ code, category: 'content' as const, severity, impact: 2, effort: 2, reach: 1, priority: 1, group: 'later' as const, count: 1, urls: [], evidence: '' });
  const report = (score: number, codes: Array<[string, 'critical' | 'warning' | 'info']>): Report => ({ score, band: 'good', preliminary: false, capped: false, categories: [], checks: codes.map(([code, severity]) => check(code, severity)), actions: [] });
  it('diffs new and fixed issues by code, most severe first', () => {
    const diff = diffReports(report(60, [['a', 'warning'], ['b', 'critical'], ['c', 'info']]), report(72, [['c', 'info'], ['z', 'info'], ['y', 'critical']]));
    expect(diff).toEqual({ scoreDelta: 12, newIssues: ['y', 'z'], fixedIssues: ['b', 'a'], unchanged: 1 });
    expect(diffReports(report(50, []), report(50, []))).toEqual({ scoreDelta: 0, newIssues: [], fixedIssues: [], unchanged: 0 });
  });
  it('keeps the last 10 history points in time order without duplicates', () => {
    const points = Array.from({ length: 14 }, (_, index) => ({ id: `r${index}`, createdAt: `2026-11-${String(index + 1).padStart(2, '0')}T00:00:00Z`, score: 50 + index }));
    const shuffled = [...points.slice(7), ...points.slice(0, 7), points[13]!];
    const kept = lastHistoryPoints(shuffled);
    expect(kept).toHaveLength(10);
    expect(kept[0]!.id).toBe('r4');
    expect(kept.at(-1)!.id).toBe('r13');
  });
  it('places sparkline points inside the box, higher score higher up', () => {
    const [low, high] = sparklinePoints([0, 100], 100, 40);
    expect(low!.y).toBeGreaterThan(high!.y);
    expect(low!.x).toBe(4); expect(high!.x).toBe(96);
    expect(sparklinePoints([50], 100, 40)[0]!.x).toBe(50);
    expect(sparklinePoints([150, -5], 100, 40).every(point => point.y >= 4 && point.y <= 36)).toBe(true);
  });
  it('writes the share summary in each locale', () => {
    const current = report(72, [['y', 'critical']]);
    const diff = diffReports(report(60, [['a', 'warning']]), current);
    const ru = shareSummary({ host: 'shop.example', report: current, pagesChecked: 12, locale: 'ru', diff });
    expect(ru).toContain('SEO-отчёт: shop.example');
    expect(ru).toContain('Балл: 72 из 100');
    expect(ru).toContain('+12');
    const en = shareSummary({ host: 'shop.example', report: current, pagesChecked: 12, locale: 'en' });
    expect(en).toContain('Score: 72 out of 100');
    expect(en).toContain('No urgent actions.');
    expect(en).not.toContain('Since the last check');
    expect(shareSummary({ host: 'x.lv', report: current, pagesChecked: 3, locale: 'lv' })).toContain('Vērtējums: 72 no 100');
  });
});
