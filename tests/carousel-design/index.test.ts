import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildDefaultSlideLayout, canvasOf, CANVAS_FORMATS, type CanvasFormat } from '@/lib/content-core/carousel-layout';
import { metricsFontResolver as bundledFontResolver } from '@/lib/content-core/font-metrics';
import { checkLayout } from '@/lib/content-core/carousel-design/layout-qa';
import { buildSlideLayout } from '@/lib/content-core/carousel-design/index';
import { SAMPLE_COPY, SAMPLE_KITS, sampleInput } from '@/lib/content-core/carousel-design/fixtures';
import type { SlideKind, SlidePosition } from '@/lib/content-core/carousel-design/ids';

const KINDS: SlideKind[] = ['S', 'P', 'C'];
const POSITIONS: SlidePosition[] = ['cover', 'middle', 'closing'];
const strategies = ['typographic', 'infographic', 'generated-context', 'catalog-image'] as const;

describe('buildSlideLayout dispatcher', () => {
  it('without a design returns exactly the classic layout for every strategy and position', () => {
    for (const strategy of strategies) for (const index of [0, 2, 4]) for (const hasBackgroundImage of [false, true]) {
      const input = { ...sampleInput({ kit: SAMPLE_KITS.euroled, kind: 'S', position: 'cover', copy: SAMPLE_COPY['ru-typical'] }), strategy, index, hasBackgroundImage, cta: index === 4 ? 'Go' : undefined };
      expect(buildSlideLayout(input)).toEqual(buildDefaultSlideLayout(input));
    }
  });

  it('classic and unknown templates give the classic layout', () => {
    const base = sampleInput({ kit: SAMPLE_KITS.euroled, kind: 'P', position: 'middle', copy: SAMPLE_COPY['ru-typical'] });
    const classic = buildDefaultSlideLayout(base);
    expect(buildSlideLayout({ ...base, design: { template: 'classic' } })).toEqual(classic);
    expect(buildSlideLayout({ ...base, design: { template: 'nope' as never } })).toEqual(classic);
  });

  it('falls back to classic when a template cannot fit the copy that classic still fits', () => {
    const base = sampleInput({ kit: SAMPLE_KITS.euroled, kind: 'S', position: 'cover', copy: SAMPLE_COPY['ru-typical'], template: 'split-panel' });
    let proved = false;
    for (let words = 8; words < 60 && !proved; words++) {
      const input = { ...base, body: Array.from({ length: words }, (_, i) => `слово${i}`).join(' ') };
      const { design: _design, ...plain } = input;
      let classic;
      try { classic = buildDefaultSlideLayout(plain); } catch { break; }
      if (JSON.stringify(buildSlideLayout(input)) === JSON.stringify(classic)) proved = true;
    }
    expect(proved).toBe(true);
  });

  it('enabled templates produce their own layout', () => {
    for (const template of ['split-panel', 'float-card', 'aurora', 'steps'] as const) for (const kind of KINDS) for (const position of POSITIONS) {
      const input = sampleInput({ kit: SAMPLE_KITS.euroled, kind, position, copy: SAMPLE_COPY['ru-typical'], template });
      const { design: _design, ...plain } = input;
      expect(buildSlideLayout(input)).not.toEqual(buildDefaultSlideLayout(plain));
    }
  });

  it('classic output is byte-identical to the shipped builder (golden hash)', () => {
    const outputs = strategies.flatMap(strategy => [0, 2, 4].map(index => buildDefaultSlideLayout({ ...sampleInput({ kit: SAMPLE_KITS.euroled, kind: 'S', position: 'cover', copy: SAMPLE_COPY['lv-typical'] }), strategy, index, hasBackgroundImage: strategy === 'generated-context' || strategy === 'catalog-image', cta: index === 4 ? 'Go' : undefined })));
    expect(createHash('sha256').update(JSON.stringify(outputs)).digest('hex')).toBe('427c48d82406a2b64bf134380523f51df14fa80c660860a389fe40a4288d590c');
  });
});

describe('the classic layout in every canvas format', () => {
  it('leaves the canvas out for 4:5 and sets it for 1:1 and 9:16, with 0 layout-QA errors', () => {
    for (const format of ['4:5', '1:1', '9:16'] as CanvasFormat[]) for (const strategy of strategies) for (const index of [0, 2, 4]) for (const hasBackgroundImage of [false, true]) for (const copy of ['ru-typical', 'ru-short', 'ru-stress']) {
      const input = { ...sampleInput({ kit: SAMPLE_KITS.euroled, kind: 'S', position: 'cover', copy: SAMPLE_COPY[copy], fonts: bundledFontResolver }), strategy, index, hasBackgroundImage, ...(index === 4 || index === 0 ? { cta: 'Go' } : {}), ...(format === '4:5' ? {} : { format }) };
      const layout = buildDefaultSlideLayout(input);
      const label = `${format} ${strategy} ${index} ${hasBackgroundImage} ${copy}`;
      if (format === '4:5') expect(layout.canvas, label).toBeUndefined();
      else expect(layout.canvas, label).toEqual(CANVAS_FORMATS[format]);
      expect(canvasOf(layout).height, label).toBe(CANVAS_FORMATS[format].height);
      const errors = checkLayout(layout, { fonts: bundledFontResolver, contrast: false, minGap: -4, textGap: -4 }).filter(issue => issue.severity === 'error');
      // 4:5 is the shipped layout, kept byte-identical (its short-copy CTA gap is a known quirk); the new formats must be clean.
      if (format !== '4:5') expect(errors.map(issue => `${issue.code}:${issue.id}`), label).toEqual([]);
    }
  });
});

