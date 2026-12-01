import { describe, expect, it } from 'vitest';
import { metricsFontResolver as bundledFontResolver } from '@/lib/content-core/font-metrics';
import { backdropAt, contrastIssues } from '@/lib/content-core/carousel-design/contrast';
import type { SlideLayout } from '@/lib/content-core/carousel-layout';

const text = (fill: string, extra: Record<string, unknown> = {}) => ({ id: 'headline', kind: 'text' as const, text: 'Hello world', x: 100, y: 600, fontSize: 40, weight: 700, fill, ...extra });
const layout = (elements: SlideLayout['elements']): SlideLayout => ({ version: 1, background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements });

describe('contrast gate', () => {
  it('flags white text over a bare photo and accepts it behind a strong scrim', () => {
    expect(contrastIssues(layout([text('#FFFFFF')]), bundledFontResolver).length).toBeGreaterThan(0);
    const scrim = { id: 'bg-grad', kind: 'gradient' as const, x: 0, y: 0, width: 1080, height: 1350, fill: '#071018', from: 0.9, to: 0.9, direction: 'down' as const };
    expect(contrastIssues(layout([scrim, text('#FFFFFF')]), bundledFontResolver)).toEqual([]);
  });

  it('a 55% scrim is not enough over a white photo, 62% is (white text)', () => {
    const scrim = (alpha: number) => ({ id: 'bg-veil', kind: 'rect' as const, x: 0, y: 0, width: 1080, height: 1350, fill: '#071018', opacity: alpha });
    expect(contrastIssues(layout([scrim(0.55), text('#FFFFFF', { fontSize: 28, weight: 400 })]), bundledFontResolver, ['#FFFFFF']).length).toBeGreaterThan(0);
    expect(contrastIssues(layout([scrim(0.62), text('#FFFFFF', { fontSize: 28, weight: 400 })]), bundledFontResolver, ['#FFFFFF'])).toEqual([]);
  });

  it('composites gradients, circles and rotated rects, and ignores hidden and decorative layers', () => {
    const l = layout([
      { id: 'a', kind: 'rect', x: 0, y: 0, width: 1080, height: 1350, fill: '#000000' },
      { id: 'b', kind: 'circle', cx: 100, cy: 100, r: 50, fill: '#FFFFFF' },
      { id: 'c', kind: 'rect', x: 0, y: 0, width: 1080, height: 1350, fill: '#FF0000', hidden: true },
      { id: 'g', kind: 'gradient', x: 0, y: 200, width: 100, height: 100, fill: '#FFFFFF', from: 0, to: 1, direction: 'down' },
    ]);
    expect(backdropAt(l, 4, { x: 100, y: 100 }, '#808080')).toBe('#FFFFFF');
    expect(backdropAt(l, 4, { x: 500, y: 500 }, '#808080')).toBe('#000000');
    expect(backdropAt(l, 4, { x: 50, y: 250 }, '#808080')).toBe('#808080');
    expect(contrastIssues(layout([{ ...text('#111111'), id: 'deco-number' }]), bundledFontResolver, ['#000000'])).toEqual([]);
  });
});
