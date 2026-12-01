import { describe, expect, it } from 'vitest';
import { metricsFontResolver as bundledFontResolver } from '@/lib/content-core/font-metrics';
import type { DefaultLayoutInput } from '@/lib/content-core/carousel-layout';
import { buildSlideLayoutWithQa, bestTemplateFor } from '@/lib/content-core/carousel-design/index';
import { generateDna } from '@/lib/content-core/carousel-design/dna/generate';
import { designChoice, explicitDesign, resolvedDesign, type ResolvedDesign } from '@/lib/content-core/carousel-design/ids';
import { SAMPLE_KITS } from '@/lib/content-core/carousel-design/fixtures';

const kit = SAMPLE_KITS.madgrow;
const dna = generateDna({ brandId: 'wiring', name: kit.name, colors: kit.colors }, { reroll: 0 });
const input = (over: Partial<DefaultLayoutInput> = {}): DefaultLayoutInput => ({
  headline: 'Контент, который продаёт', body: 'Планируем месяц постов за вечер.', role: 'hook', strategy: 'typographic', brandName: kit.name, colors: kit.colors,
  index: 0, total: 5, hasBackgroundImage: false, fonts: bundledFontResolver, cta: 'Написать нам', ...over,
});
const unique = (over: Partial<Extract<ResolvedDesign, { template: 'unique' }>> = {}): ResolvedDesign => ({ template: 'unique', dna, ...over });

describe('the «unique» design in a request and in a stored brief', () => {
  it('a request may ask for it; a request can never carry a DNA of its own', () => {
    expect(designChoice.safeParse({ template: 'unique' }).success).toBe(true);
    expect(designChoice.safeParse({ template: 'unique', dna }).success).toBe(false);
    expect(explicitDesign({ template: 'unique' })).toBeUndefined();
  });
  it('the snapshot round-trips through the brief schema', () => {
    const parsed = resolvedDesign.parse(JSON.parse(JSON.stringify(unique({ fallback: bestTemplateFor(dna) }))));
    expect(parsed.template).toBe('unique');
    expect(resolvedDesign.safeParse({ template: 'aurora' }).success).toBe(true);
    expect(resolvedDesign.safeParse({ template: 'unique' }).success).toBe(false);
  });
});

describe('fallback chain: safe variant, then best template, then classic', () => {
  it('a healthy slide is composed by the engine', () => {
    const { layout, qa } = buildSlideLayoutWithQa({ ...input(), design: unique() });
    expect(layout.elements.length).toBeGreaterThan(5);
    expect(qa.fallback).toBeUndefined();
  });
  it('the same DNA and slide always give the same layout', () => {
    const a = buildSlideLayoutWithQa({ ...input(), design: unique() }).layout, b = buildSlideLayoutWithQa({ ...input(), design: unique() }).layout;
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
  it('the DNA\'s own safe variant is available on request', () => {
    const { layout } = buildSlideLayoutWithQa({ ...input(), design: unique({ safe: true }) });
    expect(layout.elements.length).toBeGreaterThan(3);
  });
  it('a stored DNA that does not parse: the best template builds the slide', () => {
    const bad = { template: 'unique', dna: { v: 1 } } as unknown as ResolvedDesign;
    const { layout, qa } = buildSlideLayoutWithQa({ ...input(), design: bad });
    expect(qa.fallback).toBe('template');
    expect(qa.reason).toBe('unique-bad-dna');
    expect(layout.elements.length).toBeGreaterThan(3);
  });
  it('copy no look can set: the classic layout still gives a slide and says why', () => {
    const { layout, qa } = buildSlideLayoutWithQa({ ...input({ headline: 'Я'.repeat(260), body: 'Ж'.repeat(400) }), design: unique({ fallback: 'minimal' }) });
    expect(layout.elements.length).toBeGreaterThan(0);
    expect(['classic', 'template']).toContain(qa.fallback);
    expect(qa.reason).toMatch(/^unique-|template|qa/u);
  });
});
