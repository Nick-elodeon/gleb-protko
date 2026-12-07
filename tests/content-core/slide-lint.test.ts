import { describe, expect, it } from 'vitest';
import fixtures from './slide-lint.fixtures.json';
import { slideLayout, type SlideLayout } from '@/lib/content-core/carousel-layout';
import { lintSlideLayouts } from '@/lib/content-core/slide-lint';

const brand = ['#399A3C', '#FFFFFF', '#1E2022'];
const load = (key: 'v1' | 'v2' | 'v5') => ({ layouts: fixtures[key].layouts.map(item => slideLayout.parse(item)), slides: fixtures[key].slides });
const rules = (key: 'v1' | 'v2' | 'v5') => { const { layouts, slides } = load(key); return lintSlideLayouts(layouts, { brandColors: brand, slides }); };

function layoutWith(text: Record<string, unknown>): SlideLayout {
  return slideLayout.parse({ version: 1, background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: [{ id: 'headline', kind: 'text', text: 'SĀC VASARU', x: 84, y: 400, fontSize: 88, weight: 700, fill: '#FFFFFF', wrapWidth: 900, maxLines: 3 }, { id: 'body', kind: 'text', text: 'Īss teksts.', x: 84, y: 700, fontSize: 36, weight: 400, fill: '#FFFFFF', wrapWidth: 900, maxLines: 4, ...text }] });
}

describe('lintSlideLayouts', () => {
  it('finds the real defects of early Euroled versions', () => {
    const v1 = rules('v1').map(issue => issue.rule);
    expect(v1).toContain('MIN_FONT');
    expect(v1).toContain('MIXED_SCRIPT');
    expect(rules('v2').filter(issue => issue.severity === 'error').map(issue => issue.rule)).toEqual(['TEXT_OVERLAP']);
  });

  it('flags a product slide that shows no product and nothing else on the current version', () => {
    // the one slide-load limit (headline ≤6 words, text ≤120) may also flag a long headline of this old version: only the product defect is asserted
    expect(rules('v5').filter(issue => !['HEADLINE_LONG', 'BODY_LONG'].includes(issue.rule)).map(issue => `${issue.slide}:${issue.rule}`)).toEqual(['3:PRODUCT_SLIDE_WITHOUT_PRODUCT']);
  });

  it('does not report a Cyrillic word as mixed script, only letters mixed inside one word', () => {
    expect(lintSlideLayouts([layoutWith({ text: 'Привет мир' })]).map(issue => issue.rule)).not.toContain('MIXED_SCRIPT');
    expect(lintSlideLayouts([layoutWith({ text: 'iekārtо gaisma' })]).map(issue => issue.rule)).toContain('MIXED_SCRIPT');
  });

  it('flags text that does not fit its lines and text running past the slide edge', () => {
    const long = 'gaisma '.repeat(60);
    expect(lintSlideLayouts([layoutWith({ text: long })]).some(issue => issue.rule === 'TEXT_OVERFLOW' && issue.severity === 'error')).toBe(true);
    expect(lintSlideLayouts([layoutWith({ x: 700, text: 'Gaismas virtenes visai vasarai' })]).map(issue => issue.rule)).toContain('SAFE_ZONE');
  });

  it('warns about a call to action with no address or site and about a broken counter', () => {
    const cta = slideLayout.parse({ version: 1, background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: [{ id: 'cta-label', kind: 'text', text: 'APMEKLĒ VEIKALU', x: 84, y: 1153, fontSize: 30, weight: 700, fill: '#FFFFFF', wrapWidth: 900, maxLines: 1 }, { id: 'counter', kind: 'text', text: '03 / 04', x: 84, y: 1246, fontSize: 28, weight: 600, fill: '#FFFFFF' }] });
    const found = lintSlideLayouts([cta]).map(issue => issue.rule);
    expect(found).toContain('CTA_WITHOUT_ADDRESS');
    expect(found).toContain('COUNTER_SEQUENCE');
  });
});

describe("TEXT_OVERFLOW with the bundled font's real widths", () => {
  it("does not stop a condensed headline that fits", async () => {
    const { approximateTextWidth } = await import("@/lib/content-core/carousel-layout");
    const { metricsFont } = await import("@/lib/content-core/font-metrics");
    const text = "ПОСМОТРИТЕ";
    const est = approximateTextWidth(text, 80), real = metricsFont("Oswald", 700)!.measure(text, 80, 0);
    expect(real).toBeLessThan(est);
    const layout = { width: 1080, height: 1350, elements: [{ id: "headline", kind: "text", text, x: 100, y: 400, fontSize: 80, weight: 700, fill: "#111111", wrapWidth: Math.round((est + real) / 2), maxLines: 1, fontFamily: "Oswald, sans-serif" }] } as never;
    expect(lintSlideLayouts([layout]).filter((i) => i.rule === "TEXT_OVERFLOW")).toEqual([]);
  });
});
