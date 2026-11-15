import { describe, expect, it } from 'vitest';
import { bestTextOn, contrastRatio, ensureContrast, resolveSlideTheme } from '@/lib/content-core/carousel-theme';
import { buildDefaultSlideLayout } from '@/lib/content-core/carousel-layout';

const base = { headline: 'Warm light for the garden', body: 'Soft evenings outside.', role: 'hook', strategy: 'typographic' as const, brandName: 'Brand', index: 0, total: 3, hasBackgroundImage: false };
const fill = (layout: ReturnType<typeof buildDefaultSlideLayout>, id: string) => (layout.elements.find(element => element.id === id) as { fill: string } | undefined)?.fill;

describe('carousel theme', () => {
  it('computes WCAG contrast', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 0);
    expect(contrastRatio('#777777', '#777777')).toBe(1);
    expect(bestTextOn('#FFEB3B')).toBe('#111111');
    expect(bestTextOn('#101820')).toBe('#FFFFFF');
    expect(ensureContrast('#FFFFFF', '#F4F3EF')).toBe('#111111');
    expect(ensureContrast('#111111', '#F4F3EF')).toBe('#111111');
  });

  it('keeps today\'s dark default when the kit has no colours and never invents brand colours for a kit', () => {
    const theme = resolveSlideTheme([]);
    expect(theme).toMatchObject({ tone: 'dark', background: '#1E2022', text: '#FFFFFF', accent: '#3D6BFF', secondary: '#38B67A' });
    const single = resolveSlideTheme(['#399A3C']);
    expect(single.accent).toBe('#399A3C');
    expect(single.secondary).toBe('#399A3C');
  });

  it('uses a light brand colour as a light surface with dark text', () => {
    const theme = resolveSlideTheme(['#FFF3D6', '#C2410C']);
    expect(theme).toMatchObject({ tone: 'light', background: '#FFF3D6', accent: '#C2410C', fromKit: true });
    expect(contrastRatio(theme.text, theme.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.body, theme.background)).toBeGreaterThanOrEqual(4.5);
  });

  it('uses a very dark brand colour as the dark surface and lets the preset break a tie', () => {
    expect(resolveSlideTheme(['#0B1F3A', '#F5A623'])).toMatchObject({ tone: 'dark', background: '#0B1F3A' });
    expect(resolveSlideTheme(['#FFFFFF', '#000000'], 'light')).toMatchObject({ tone: 'light', background: '#FFFFFF' });
    expect(resolveSlideTheme(['#FFFFFF', '#000000'])).toMatchObject({ tone: 'dark', background: '#000000' });
  });

  it('follows the preset tone for mid-tone brands without inventing a brand colour', () => {
    const theme = resolveSlideTheme(['#399A3C', '#FAB712'], 'light');
    expect(theme.tone).toBe('light');
    expect(theme.background).toBe('#F4F3EF');
    expect(theme.accent).toBe('#399A3C');
  });

  it('falls back to the text colour when an accent would not read on the surface', () => {
    const theme = resolveSlideTheme(['#101820', '#17202B']);
    expect(contrastRatio(theme.accent, theme.background)).toBeLessThan(3);
    expect(theme.accentText).toBe(theme.text);
  });

  it('renders a light brand slide on its own surface with dark, readable text and no dark shade', () => {
    const layout = buildDefaultSlideLayout({ ...base, colors: ['#FFF3D6', '#C2410C'], accentWords: ['light'] });
    expect(fill(layout, 'base')).toBe('#FFF3D6');
    expect(fill(layout, 'headline')).not.toBe('#FFFFFF');
    expect(contrastRatio(fill(layout, 'headline')!, '#FFF3D6')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fill(layout, 'body')!, '#FFF3D6')).toBeGreaterThanOrEqual(4.5);
    expect(layout.elements.some(element => element.kind === 'shade')).toBe(false);
  });

  it('keeps white copy over photos regardless of the brand tone', () => {
    const layout = buildDefaultSlideLayout({ ...base, strategy: 'generated-context', hasBackgroundImage: true, colors: ['#FFF3D6', '#C2410C'] });
    expect(fill(layout, 'headline')).toBe('#FFFFFF');
    expect(layout.elements.some(element => element.kind === 'shade')).toBe(true);
  });

  it('is unchanged for a dark default brand', () => {
    const layout = buildDefaultSlideLayout({ ...base, colors: ['#399A3C', '#FAB712'] });
    expect(fill(layout, 'base')).toBe('#1E2022');
    expect(fill(layout, 'headline')).toBe('#FFFFFF');
    expect(fill(layout, 'body')).toBe('#E9E9E9');
  });

  it('applies the education preset hint as a light surface', () => {
    const layout = buildDefaultSlideLayout({ ...base, colors: ['#399A3C', '#FAB712'], themeTone: 'light' });
    expect(fill(layout, 'base')).toBe('#F4F3EF');
    expect(fill(layout, 'headline')).toBe('#111111');
  });
});
