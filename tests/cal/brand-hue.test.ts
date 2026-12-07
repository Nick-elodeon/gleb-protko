import { expect, it } from 'vitest';
import { brandHue } from '@/lib/content/cal/brand-hue';

it('is stable per slug, inside 0..359, and the same formula the old plan calendar used', () => {
  const old = (slug: string) => { let hash = 0; for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) % 360; return hash; };
  for (const slug of ['euroled', 'shop', 'ro', 'бренд-1', '']) { expect(brandHue(slug)).toBe(old(slug)); expect(brandHue(slug)).toBeGreaterThanOrEqual(0); expect(brandHue(slug)).toBeLessThan(360); }
  expect(brandHue('euroled')).toBe(brandHue('euroled'));
});
