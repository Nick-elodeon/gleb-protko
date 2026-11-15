import { describe, expect, it } from 'vitest';
import { carouselCompositionPolicy, carouselCompositionPolicySchema } from '@/lib/content-core/carousel-composition-policy';
import { presetSlideRange, presetThemeTone, STYLE_PRESET_IDS, STYLE_PRESETS } from '@/lib/content-core/carousel-style-presets';

describe('preset slide counts and themes', () => {
  it('declares a valid range per preset and falls back to 3-4', () => {
    expect(presetSlideRange(undefined)).toEqual({ min: 3, max: 4 });
    expect(presetSlideRange('auto')).toEqual({ min: 3, max: 4 });
    expect(presetSlideRange('education')).toEqual({ min: 7, max: 10 });
    for (const id of STYLE_PRESET_IDS) {
      const range = presetSlideRange(id);
      expect(range.min).toBeGreaterThanOrEqual(1);
      expect(range.max).toBeGreaterThanOrEqual(range.min);
      expect(range.max).toBeLessThanOrEqual(20);
    }
    expect(presetThemeTone('education')).toBe('light');
    expect(presetThemeTone('auto')).toBeUndefined();
    expect(STYLE_PRESETS.sale.slides).toEqual({ min: 4, max: 6 });
  });

  it('puts the range into the v11 policy and keeps v10 policies readable', () => {
    const policy = carouselCompositionPolicy('en', presetSlideRange('education'));
    expect(policy).toMatchObject({ version: 11, slideCount: { typicalMin: 7, typicalMax: 10, maximum: 20 } });
    expect(policy.instructions.at(-1)).toContain('slideRange');
    expect(carouselCompositionPolicySchema.safeParse(policy).success).toBe(true);
    const v10 = { ...carouselCompositionPolicy('en'), version: 10, instructions: carouselCompositionPolicy('en').instructions.slice(0, -1) };
    expect(carouselCompositionPolicySchema.safeParse(v10).success).toBe(true);
    expect(carouselCompositionPolicySchema.safeParse({ ...v10, slideCount: { typicalMin: 7, typicalMax: 10, maximum: 20 } }).success).toBe(false);
    expect(carouselCompositionPolicySchema.safeParse({ ...policy, slideCount: { typicalMin: 9, typicalMax: 4, maximum: 20 } }).success).toBe(false);
  });
});
