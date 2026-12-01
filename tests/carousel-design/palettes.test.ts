import { describe, expect, it } from 'vitest';
import { contrastRatio } from '@/lib/content-core/carousel-theme';
import { PALETTE_IDS } from '@/lib/content-core/carousel-design/ids';
import { PALETTES } from '@/lib/content-core/carousel-design/palettes';
import { themeFor } from '@/lib/content-core/carousel-design/theme';

describe('curated palettes', () => {
  it('has ten unique palettes with names in three languages', () => {
    expect(PALETTES.map(item => item.id).sort()).toEqual([...PALETTE_IDS].sort());
    for (const palette of PALETTES) for (const name of Object.values(palette.name)) expect(name.length).toBeGreaterThan(2);
  });

  it.each(PALETTES)('$id: readable pairs', palette => {
    const t = themeFor([], undefined, palette.id);
    expect(t.BG.toLowerCase()).toBe(palette.background.toLowerCase());
    expect(t.tone).toBe(palette.tone);
    expect(contrastRatio(t.TX, t.BG)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(t.BD, t.BG)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(t.SCT, t.SC)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(t.OA, t.ACD)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(t.ACI, t.BG)).toBeGreaterThanOrEqual(4.5);
    if (palette.accentInk) expect(contrastRatio(palette.accentInk, palette.background)).toBeGreaterThanOrEqual(4.5);
    // Large bold text on the raw accent (buttons, chips) needs 3:1.
    expect(contrastRatio(t.OA, t.AC)).toBeGreaterThanOrEqual(3);
  });
});
