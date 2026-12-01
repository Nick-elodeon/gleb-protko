import { describe, expect, it } from 'vitest';
import { metricsFontResolver as bundledFontResolver } from '@/lib/content-core/font-metrics';
import { canvasOf, CANVAS_FORMATS, layoutToSvg, slideLayout, wrapLines, type CanvasFormat } from '@/lib/content-core/carousel-layout';
import { checkLayout } from '@/lib/content-core/carousel-design/layout-qa';
import { contrastIssues } from '@/lib/content-core/carousel-design/contrast';
import { SAMPLE_COPY, SAMPLE_KITS, sampleInput } from '@/lib/content-core/carousel-design/fixtures';
import { buildSlideLayout, buildSlideLayoutWithQa } from '@/lib/content-core/carousel-design/index';
import type { PaletteId, SlideKind, SlidePosition, TemplateId } from '@/lib/content-core/carousel-design/ids';
import { buildDefaultSlideLayout } from '@/lib/content-core/carousel-layout';

const TEMPLATES: TemplateId[] = ['split-panel', 'float-card', 'aurora', 'steps', 'editorial', 'minimal', 'dark-premium', 'pop', 'gallery-frame'];
const KINDS: SlideKind[] = ['S', 'P', 'C'];
const POSITIONS: SlidePosition[] = ['cover', 'middle', 'closing'];
const KITS = ['euroled', 'madgrow', 'plan-blue', 'light-cream'];
const COPIES = ['ru-typical', 'lv-typical', 'en-typical', 'ru-short', 'ru-stress', 'lv-stress'];
const MODES: Array<PaletteId | undefined> = [undefined, 'orange-zest', 'lagoon'];

describe.each(TEMPLATES)('template %s', template => {
  for (const copy of COPIES) for (const kit of KITS) it(`${copy} / ${kit}: valid layouts, no fallback, readable, inside the safe area`, () => {
    for (const kind of KINDS) for (const position of POSITIONS) for (const palette of MODES) {
      const input = sampleInput({ kit: SAMPLE_KITS[kit], kind, position, copy: SAMPLE_COPY[copy], template, palette, fonts: bundledFontResolver });
      const layout = buildSlideLayout(input);
      const { design: _design, ...plain } = input;
      const label = `${template} ${kind} ${position} ${palette ?? 'brand'}`;
      let classic: unknown; try { classic = buildDefaultSlideLayout(plain); } catch { classic = undefined; }
      expect(JSON.stringify(layout) === JSON.stringify(classic), `${label} fell back to classic`).toBe(false);
      expect(slideLayout.safeParse(layout).success, label).toBe(true);
      const ids = layout.elements.map(element => element.id);
      expect(new Set(ids).size, label).toBe(ids.length);
      expect(ids.length, label).toBeLessThanOrEqual(60);
      expect(ids, label).toContain('headline');
      expect(ids.includes('counter') && ids.includes('brand-footer'), label).toBe(true);
      if (position === 'closing') { expect(ids, label).toContain('brand-address'); expect(ids, label).toContain('cta-button'); expect(ids, label).toContain('cta-label'); }
      if (kind === 'C') expect(ids, label).toContain('product-card');
      for (const element of layout.elements) {
        if (element.kind !== 'text' || element.hidden || element.id.startsWith('deco-')) continue;
        const font = bundledFontResolver(element.fontFamily, element.weight)!;
        const measure = (value: string) => font.measure(value, element.fontSize, element.letterSpacing ?? 0);
        const width = Math.max(...(element.wrapWidth ? wrapLines(element.text, element.fontSize, element.wrapWidth, measure) : [element.text]).map(measure));
        const left = element.anchor === 'end' ? element.x - width : element.anchor === 'middle' ? element.x - width / 2 : element.x;
        if (!['counter', 'brand-address', 'brand-footer'].includes(element.id)) {
          expect(left, `${label} ${element.id} left`).toBeGreaterThanOrEqual(84 - 1);
          expect(left + width, `${label} ${element.id} right`).toBeLessThanOrEqual(996 + 1 + (element.anchor === 'middle' ? 0 : 0));
          expect(element.y, `${label} ${element.id} bottom`).toBeLessThanOrEqual(1170);
        }
      }
      const headline = layout.elements.find(element => element.id === 'headline');
      if (headline?.kind === 'text') expect(headline.fontSize, label).toBeGreaterThanOrEqual(44);
      // The wrap box of every text stays on the canvas, inside the card it sits on, and clear of the round next-arrow.
      const card = layout.elements.find(element => element.kind === 'rect' && ['panel-card', 'panel-plaque'].includes(element.id));
      const cue = layout.elements.find(element => element.id === 'deco-next');
      for (const element of layout.elements) {
        if (element.kind !== 'text' || element.hidden || !element.wrapWidth || element.id.startsWith('deco-') || ['counter', 'brand-address', 'brand-footer', 'cta-label'].includes(element.id)) continue;
        const left = element.anchor === 'end' ? element.x - element.wrapWidth : element.anchor === 'middle' ? element.x - element.wrapWidth / 2 : element.x;
        const right = left + element.wrapWidth;
        if (element.rotate) continue;
        expect(left, `${label} ${element.id} wrap left`).toBeGreaterThanOrEqual(0);
        expect(right, `${label} ${element.id} wrap right`).toBeLessThanOrEqual(1080);
        if (card?.kind === 'rect' && element.y >= card.y && element.y <= card.y + card.height) {
          expect(left, `${label} ${element.id} inside card (left)`).toBeGreaterThanOrEqual(card.x);
          expect(right, `${label} ${element.id} inside card (right)`).toBeLessThanOrEqual(card.x + card.width);
        }
        if (cue?.kind === 'circle') {
          const font = bundledFontResolver(element.fontFamily, element.weight)!;
          const measure = (value: string) => font.measure(value, element.fontSize, element.letterSpacing ?? 0);
          const lines = wrapLines(element.text, element.fontSize, element.wrapWidth, measure);
          const lineHeight = element.lineHeight ?? Math.round(element.fontSize * 1.2);
          lines.forEach((line, index) => {
            const baseline = element.y + index * lineHeight;
            if (baseline - element.fontSize * 0.72 < cue.cy + cue.r && baseline + element.fontSize * 0.25 > cue.cy - cue.r) expect(left + measure(line), `${label} ${element.id} line ${index} clear of the arrow`).toBeLessThanOrEqual(cue.cx - cue.r);
          });
        }
      }
      // A translucent glass card over a photo is one uniform sheet: no scrim or gradient may end behind it.
      if (kind === 'P' && card?.kind === 'rect' && (card.opacity ?? 1) < 0.9) {
        for (const element of layout.elements) {
          if (element.kind !== 'gradient') continue;
          const overlaps = element.y < card.y + card.height && element.y + element.height > card.y && element.x < card.x + card.width && element.x + element.width > card.x;
          expect(overlaps, `${label} ${element.id} would show a seam inside the glass card`).toBe(false);
        }
      }
      expect(() => layoutToSvg(layout, bundledFontResolver), label).not.toThrow();
      expect(contrastIssues(layout, bundledFontResolver), label).toEqual([]);
    }
  }, 60000);

  it('keeps the logo and uses the brand font when it is distinctive', () => {
    const input = sampleInput({ kit: { ...SAMPLE_KITS.euroled, headingFont: 'Playfair Display' }, kind: 'S', position: 'closing', copy: SAMPLE_COPY['ru-typical'], template, fonts: bundledFontResolver, logo: true });
    const layout = buildSlideLayout(input);
    expect(layout.elements.some(element => element.kind === 'logo')).toBe(true);
    const headline = layout.elements.find(element => element.id === 'headline');
    expect(headline?.kind === 'text' && headline.fontFamily).toContain('Playfair Display');
  });

  it('draws Cyrillic and Latvian glyphs', () => {
    const font = bundledFontResolver(template === 'float-card' || template === 'aurora' ? 'Manrope' : 'Montserrat', 700)!;
    for (const sample of ['Свет, который продаёт', 'Ķēķa ēdamzāle šķiltavas ŗ']) expect(font.measure(sample, 40, 0)).toBeGreaterThan(0);
  });
});

describe.each(['1:1', '9:16'] as Array<Exclude<CanvasFormat, '4:5'>>)('templates in the %s canvas', format => {
  const stats = { slides: 0, fallbacks: 0 };
  for (const template of ['classic', ...TEMPLATES] as TemplateId[]) it(`${template}: right canvas size and 0 layout-QA errors on every kind, position and copy`, () => {
    const problems: string[] = [];
    for (const copy of ['ru-typical', 'ru-short', 'ru-stress', 'lv-stress']) for (const kit of ['euroled', 'madgrow']) for (const kind of KINDS) for (const position of POSITIONS) {
      const input = { ...sampleInput({ kit: SAMPLE_KITS[kit], kind, position, copy: SAMPLE_COPY[copy], template, fonts: bundledFontResolver }), format };
      const { layout, qa } = buildSlideLayoutWithQa(input);
      const size = canvasOf(layout);
      stats.slides++;
      if (qa.fallback) stats.fallbacks++;
      // The classic fallback is judged with the same loose gaps the shipped classic layout is.
      const errors = checkLayout(layout, { fonts: bundledFontResolver, contrast: false, ...(qa.fallback === 'classic' || template === 'classic' ? { minGap: -4, textGap: -4 } : {}) }).filter(issue => issue.severity === 'error');
      if (size.width !== CANVAS_FORMATS[format].width || size.height !== CANVAS_FORMATS[format].height || errors.length) problems.push(`${copy}/${kit}/${kind}/${position} ${size.height} ${errors.slice(0, 2).map(e => `${e.code}:${e.id}`).join(',')}`);
    }
    expect(problems.slice(0, 6)).toEqual([]);
  }, 60_000);

  it('rarely falls back to the classic layout', () => {
    expect(stats.slides).toBeGreaterThan(0);
    const rate = stats.fallbacks / stats.slides;
    console.log(`templates ${format}: ${stats.slides} slides, ${stats.fallbacks} fell back (${(rate * 100).toFixed(1)}%)`);
    expect(rate).toBeLessThan(0.06);
  });
});
