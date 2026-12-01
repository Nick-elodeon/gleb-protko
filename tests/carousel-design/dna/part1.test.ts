import { describe, expect, it } from 'vitest';
import { metricsFontResolver as bundledFontResolver } from '@/lib/content-core/font-metrics';
import type { DefaultLayoutInput } from '@/lib/content-core/carousel-layout';
import { checkLayout } from '@/lib/content-core/carousel-design/layout-qa';
import { SAMPLE_KITS } from '@/lib/content-core/carousel-design/fixtures';
import { buildUniqueSlide } from '@/lib/content-core/carousel-design/dna/engine';
import { fillerKindAt, fillerOrder, keyFigure } from '@/lib/content-core/carousel-design/dna/filler';
import { glueWords, hasOrphan } from '@/lib/content-core/carousel-design/dna/frame';
import { generateDna, SHIPPED_ARCHETYPES } from '@/lib/content-core/carousel-design/dna/generate';
import { Frame } from '@/lib/content-core/carousel-design/dna/frame';
import { stickerCollage } from '@/lib/content-core/carousel-design/dna/archetypes/sticker-collage';
import { slideLayout } from '@/lib/content-core/carousel-layout';

const kit = SAMPLE_KITS.madgrow;
const inputOf = (over: Partial<DefaultLayoutInput> = {}): DefaultLayoutInput => ({
  headline: 'Начните сегодня', body: 'Первый месяц бесплатно, карту привязывать не нужно.', role: 'cta', strategy: 'typographic', brandName: kit.name, colors: kit.colors,
  index: 4, total: 5, hasBackgroundImage: false, fonts: bundledFontResolver, kicker: 'Соцсети под ключ', accentWords: ['сегодня'], cta: 'Получить консультацию', site: 'madgrow.lv', address: 'Rīga', ...over,
});

describe('Part 1 art-direction fixes', () => {
  it('poster-stack: the closing band numeral never touches the kicker (the Madgrow «СОЦСЕТИ ПОД КЛЮЧ» over «05» report)', () => {
    for (let reroll = 0; reroll < 4; reroll++) {
      const dna = generateDna({ brandId: `m-${reroll}`, name: kit.name, colors: kit.colors }, { archetypes: ['poster-stack'], reroll });
      for (const index of [2, 3, 4]) {
        const { layout, mode } = buildUniqueSlide(dna, inputOf({ index, role: index === 4 ? 'cta' : 'point' }));
        expect(mode).toBe('normal');
        const bad = checkLayout(layout, { fonts: bundledFontResolver, contrast: false }).filter(i => i.severity === 'error' && /deco-art/.test(i.other ?? ''));
        expect(bad).toEqual([]);
        const numeral = layout.elements.find(e => e.id === 'deco-art-numeral');
        if (numeral && !numeral.hidden) expect(numeral.kind === 'text' && numeral.fontSize).toBeGreaterThan(100);
      }
    }
  });

  it('sticker-collage cover: the tilted print keeps at least 16 px from the headline marker', () => {
    for (const reroll of [0, 1, 2, 3]) for (const kitId of ['madgrow', 'euroled', 'light-cream'] as const) {
      const k = SAMPLE_KITS[kitId];
      const dna = generateDna({ brandId: `s-${kitId}-${reroll}`, name: k.name, colors: k.colors }, { archetypes: ['sticker-collage'], reroll });
      const input = inputOf({ index: 0, role: 'hook', headline: 'Утро начинается с хорошего кофе', accentWords: ['Утро'], colors: k.colors, brandName: k.name });
      const frame = new Frame(dna, input);
      stickerCollage(frame);
      const layout = slideLayout.parse(frame.layout());
      const window = layout.elements.find(e => e.id === 'deco-window');
      const head = layout.elements.find(e => e.id === 'headline' && e.kind === 'text');
      expect(window && head && head.kind === 'text').toBeTruthy();
      if (window && window.kind === 'path' && head && head.kind === 'text') {
        const highlightTop = head.y - head.fontSize * 0.78;
        expect(highlightTop - (window.y + window.height)).toBeGreaterThanOrEqual(16);
      }
    }
  });

  it('fillers: the same filler never sits on two consecutive slides, whatever the copy', () => {
    for (const archetype of SHIPPED_ARCHETYPES) {
      const dna = generateDna({ brandId: `f-${archetype}`, name: 'Brand', colors: kit.colors }, { archetypes: [archetype] });
      const order = fillerOrder(dna);
      expect(new Set(order).size).toBe(4);
      // every combination of «this slide has a figure» over 8 slides
      for (let mask = 0; mask < 256; mask++) {
        const kinds = Array.from({ length: 8 }, (_, i) => fillerKindAt(order, i, Boolean(mask & (1 << i))));
        for (let i = 1; i < kinds.length; i++) expect(kinds[i]).not.toBe(kinds[i - 1]);
      }
    }
  });

  it('key figures come from the copy: number with its unit, never a number the headline already opens with', () => {
    expect(keyFigure('LED окупается за 14 месяцев', '')).toEqual({ value: '14', unit: 'месяцев' });
    expect(keyFigure('Завтрак за 8 евро', '')).toEqual({ value: '8', unit: 'евро' });
    expect(keyFigure('Цена', 'Панель 24,90 € с доставкой')).toEqual({ value: '24,90', unit: '€' });
    expect(keyFigure('5 ошибок освещения', 'Холодный свет')).toBeUndefined();
    expect(keyFigure('Скидка', 'Только 50% до воскресенья')).toEqual({ value: '50', unit: '%' });
    expect(keyFigure('Спор выигран', 'Взыскали 86 000 евро с подрядчика')).toEqual({ value: '86 000', unit: 'евро' });
  });

  it('no big window is filled with the generic glyph any more', () => {
    for (const archetype of SHIPPED_ARCHETYPES) {
      const dna = generateDna({ brandId: `g-${archetype}`, name: 'Brand', colors: kit.colors }, { archetypes: [archetype] });
      for (let index = 0; index < 5; index++) {
        const { layout } = buildUniqueSlide(dna, inputOf({ index, role: index === 4 ? 'cta' : 'point', headline: index === 3 ? 'Окупается за 14 месяцев' : 'Три причины вести соцсети' }));
        expect(layout.elements.some(e => e.id === 'deco-art-glyph')).toBe(false);
      }
    }
  });

  it('typography: a line never ends on a small word or opens with a dash; a number stays with its unit', () => {
    expect(glueWords('Тёплый свет для кафе и залов')).toBe('Тёплый свет для кафе и залов');
    expect(glueWords('LED окупается за 14 месяцев')).toBe('LED окупается за 14 месяцев');
    expect(glueWords('3 причины вести соцсети')).toBe('3 причины вести соцсети');
    expect(glueWords('Кофе — это ритуал')).toBe('Кофе — это ритуал');
    expect(hasOrphan(['Тёплый свет для кафе и', 'залов'])).toBe(true);
    expect(hasOrphan(['Тёплый свет для', 'кафе и залов'])).toBe(false);
    expect(hasOrphan(['Один месяц постов за один', 'вечер'])).toBe(false);
  });

  it('no call-to-action is cut short with an ellipsis in any archetype, kind or position', () => {
    const cut: string[] = [];
    for (const archetype of SHIPPED_ARCHETYPES) for (const kitId of ['madgrow', 'euroled'] as const) {
      const k = SAMPLE_KITS[kitId];
      const dna = generateDna({ brandId: `c-${archetype}-${kitId}`, name: k.name, colors: k.colors }, { archetypes: [archetype] });
      for (const [kind, strategy] of [['S', 'typographic'], ['P', 'generated-context']] as const) for (const index of [0, 4]) {
        const { layout } = buildUniqueSlide(dna, inputOf({ index, colors: k.colors, brandName: k.name, strategy, hasBackgroundImage: kind === 'P', role: index === 0 ? 'hook' : 'cta', cta: 'Получить консультацию' }));
        const label = layout.elements.find(e => e.id === 'cta-label' && e.kind === 'text');
        if (label && label.kind === 'text' && !label.hidden && label.text.includes('…')) cut.push(`${archetype}/${kitId}/${kind}/${index}`);
      }
    }
    expect(cut).toEqual([]);
  });
});
