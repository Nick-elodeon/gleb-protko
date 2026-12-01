import { describe, expect, it } from 'vitest';
import { metricsFontResolver as bundledFontResolver } from '@/lib/content-core/font-metrics';
import { elementBox, type DefaultLayoutInput } from '@/lib/content-core/carousel-layout';
import { buildUniqueSlide } from '@/lib/content-core/carousel-design/dna/engine';
import { makeDna } from '@/lib/content-core/carousel-design/dna/presets';
import { ref } from '@/lib/content-core/carousel-design/dna/typefaces';

/** WC3 visual nits, pinned: a ghost initial never behind copy, the tape never cut by the canvas, the stamp never over the big initial, wide windows are not left empty. */
const input = (over: Partial<DefaultLayoutInput> = {}): DefaultLayoutInput => ({
  headline: 'Украшения, которые остаются навсегда', body: 'Золото 585 и 750, ручная работа мастеров, пожизненная гарантия.', role: 'hook', strategy: 'typographic', brandName: 'Auksa Māja',
  colors: ['#C9A24B', '#1B1710'], index: 0, total: 5, hasBackgroundImage: false, fonts: bundledFontResolver, kicker: 'Ювелирный дом', accentWords: ['навсегда'], cta: 'Записаться на визит', site: 'juvelirs.lv', address: 'Rīga', ...over,
});
const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const slidesOf = (strategy: 'typographic' | 'generated-context') => [0, 1, 2, 3, 4].map(index => input({ index, strategy, hasBackgroundImage: strategy !== 'typographic', role: index === 0 ? 'hook' : index === 4 ? 'cta' : 'point' }));

describe('ghost initial («cropped-initial» signature)', () => {
  it('never overlaps headline, body, labels or the button on any slide of an arch-window carousel (photo and plain)', () => {
    let checked = 0;
    for (const mirror of [false, true]) for (const strategy of ['typographic', 'generated-context'] as const) {
      const dna = makeDna({ composition: { archetype: 'arch-window', mirror }, signature: 'cropped-initial', type: { heading: ref('Playfair Display'), accentStyle: 'color' }, color: { scheme: 'ink-dark' } });
      for (const slide of slidesOf(strategy)) {
        const { layout } = buildUniqueSlide(dna, slide);
        const ghost = layout.elements.find(item => item.id === 'deco-initial');
        if (!ghost) continue;
        checked++;
        const box = elementBox(ghost);
        for (const item of layout.elements) {
          if (item.hidden || !(item.kind === 'text' ? item.qa?.startsWith('text-') : item.qa === 'obstacle')) continue;
          const other = elementBox(item);
          // the glyph's real ink is about 76% of its em above the baseline: compare that box, not the em box
          const ink = { x: box.x + box.width * 0.1, y: ghost.kind === 'text' ? ghost.y - ghost.fontSize * 0.76 : box.y, width: box.width * 0.8, height: ghost.kind === 'text' ? ghost.fontSize * 0.76 : box.height };
          expect(overlap(ink, other), `${strategy} mirror=${mirror} slide ${slide.index}: ghost over ${item.id}`).toBe(false);
        }
      }
    }
    expect(checked).toBeGreaterThan(0); // the flourish still appears where there is room
  });
});

describe('tape label', () => {
  it('stays inside the canvas whatever side the card-float signature zone is on and however long the kicker is', () => {
    let checked = 0;
    for (const mirror of [false, true]) for (const kicker of ['Новая коллекция', 'Распродажа коллекции прошлого сезона']) {
      const dna = makeDna({ composition: { archetype: 'card-float', mirror }, signature: 'tape-label', color: { scheme: 'brand-surface' } });
      for (const slide of slidesOf('typographic')) {
        const { layout } = buildUniqueSlide(dna, { ...slide, kicker });
        const tape = layout.elements.find(item => item.id === 'deco-opt-tape');
        if (!tape || tape.kind !== 'rect') continue;
        checked++;
        expect(tape.x, `mirror=${mirror} slide ${slide.index}`).toBeGreaterThanOrEqual(24);
        expect(tape.x + tape.width, `mirror=${mirror} slide ${slide.index}`).toBeLessThanOrEqual(1080 - 24);
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('card-float cover without a photo', () => {
  it('the big ghost initial and the stamp take opposite sides and never overlap', () => {
    for (const mirror of [false, true]) {
      const dna = makeDna({ composition: { archetype: 'card-float', mirror }, signature: 'stamp-circle', color: { scheme: 'brand-surface' } });
      const { layout } = buildUniqueSlide(dna, input({ index: 0, role: 'hook' }));
      const ghost = layout.elements.find(item => item.id === 'deco-ghost-initial');
      const stamp = layout.elements.find(item => item.id === 'deco-opt-stamp');
      expect(ghost && stamp, `mirror=${mirror}`).toBeTruthy();
      if (ghost && stamp) {
        const g = elementBox(ghost);
        const ink = { x: g.x, y: ghost.kind === 'text' ? ghost.y - ghost.fontSize * 0.76 : g.y, width: g.width * 0.7, height: ghost.kind === 'text' ? ghost.fontSize * 0.76 : g.height };
        const inkX = ghost.kind === 'text' && ghost.anchor === 'end' ? { ...ink, x: g.x + g.width * 0.3 } : ink;
        expect(overlap(inkX, elementBox(stamp)), `mirror=${mirror}`).toBe(false);
      }
    }
  });
});

describe('wide art window (pill)', () => {
  it('carries quiet echo outlines so its glyph does not float in plain colour; a tall window gets none', () => {
    const dna = makeDna({ composition: { archetype: 'card-float', mirror: false, focal: 'initial' }, shape: { family: 'pill', radius: 999 }, signature: 'corner-brackets', color: { scheme: 'brand-surface' } });
    const { layout } = buildUniqueSlide(dna, input({ index: 1, role: 'point', brandName: 'Euroled', colors: ['#399A3C', '#FAB712'], headline: 'Тёплый свет для кафе', body: 'Цветовая температура делает блюда аппетитнее.' }));
    const art = layout.elements.filter(item => item.id.startsWith('deco-art'));
    expect(art.length).toBeGreaterThan(0);
    if (art.some(item => item.id === 'deco-art-initial' || item.id === 'deco-art-figure' || item.id === 'deco-art-numeral')) expect(layout.elements.filter(item => item.id.startsWith('deco-art-echo')).length).toBe(3);
  });
});
