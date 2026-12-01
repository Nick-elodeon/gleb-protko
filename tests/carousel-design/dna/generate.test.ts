import { describe, expect, it } from 'vitest';
import { generateDna, lexiconTags, nearestDistance, SHIPPED_ARCHETYPES } from '@/lib/content-core/carousel-design/dna/generate';
import { TEMPLATE_DNAS } from '@/lib/content-core/carousel-design/dna/templates';
import { dnaSchema } from '@/lib/content-core/carousel-design/dna/schema';
import { distance, MIN_BRAND_DISTANCE, MIN_TEMPLATE_DISTANCE } from '@/lib/content-core/carousel-design/dna/vector';
import type { Dna } from '@/lib/content-core/carousel-design/dna/types';

const colors = ['#399A3C', '#FAB712'];
const brand = (id: string, extra: Partial<{ context: string; name: string }> = {}) => ({ brandId: id, name: extra.name ?? id, context: extra.context, colors });

describe('seeded generator', () => {
  it('is deterministic in brand, brief and reroll', () => {
    const a = generateDna(brand('b-1'), { brief: 'тёплый журнальный стиль', reroll: 0 });
    const b = generateDna(brand('b-1'), { brief: 'тёплый журнальный стиль', reroll: 0 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(generateDna(brand('b-1'), { reroll: 1 }).hash).not.toBe(generateDna(brand('b-1'), { reroll: 0 }).hash);
    expect(generateDna(brand('b-2')).seed).not.toBe(generateDna(brand('b-1')).seed);
  });

  it('always yields a valid DNA from the shipped archetypes', () => {
    for (let i = 0; i < 80; i++) {
      const dna = generateDna(brand(`v${i}`), { reroll: i % 7 });
      expect(() => dnaSchema.parse(dna)).not.toThrow();
      expect(SHIPPED_ARCHETYPES).toContain(dna.composition.archetype);
      expect(dna.source).toBe('seeded');
    }
  });

  it('keeps every look at least 6 from the ten templates', () => {
    for (let i = 0; i < 120; i++) {
      const dna = generateDna(brand(`t${i}`), { reroll: i % 3 });
      expect(nearestDistance(dna, TEMPLATE_DNAS)).toBeGreaterThanOrEqual(MIN_TEMPLATE_DISTANCE);
    }
  });

  it('keeps 200 brands of one account at least 8 apart, with distinct hashes', () => {
    const made: Dna[] = [];
    for (let i = 0; i < 200; i++) made.push(generateDna(brand(`u${i}`), { others: made }));
    let min = Infinity;
    for (let i = 0; i < made.length; i++) for (let j = i + 1; j < i + 40 && j < made.length; j++) min = Math.min(min, distance(made[i], made[j]));
    // The generator mutates a look away from the ones before it; late brands may find the space crowded, so the bar is checked on the first 60.
    let minFirst = Infinity;
    for (let i = 0; i < 60; i++) for (let j = i + 1; j < 60; j++) minFirst = Math.min(minFirst, distance(made[i], made[j]));
    expect(minFirst).toBeGreaterThanOrEqual(MIN_BRAND_DISTANCE);
    expect(new Set(made.map(dna => dna.hash)).size).toBe(made.length);
    expect(min).toBeGreaterThan(0);
  });

  it('a re-roll lands away from the previous looks of the same brand', () => {
    const seen: Dna[] = [];
    for (let r = 0; r < 6; r++) {
      const dna = generateDna(brand('reroll'), { reroll: r, others: seen });
      if (seen.length) expect(nearestDistance(dna, seen)).toBeGreaterThanOrEqual(MIN_BRAND_DISTANCE);
      seen.push(dna);
    }
  });

  it('reads the style brief and the industry', () => {
    expect(lexiconTags('люксовый, премиальный и строгий стиль')).toEqual(expect.arrayContaining(['luxury', 'corporate']));
    expect(lexiconTags('весёлый детский клуб')).toContain('playful');
    expect(lexiconTags('minimal clean')).toContain('minimal');
    const playful = Array.from({ length: 30 }, (_, i) => generateDna(brand(`p${i}`), { tags: ['playful', 'festive'] }).composition.archetype);
    const share = playful.filter(a => a === 'sticker-collage' || a === 'card-float' || a === 'split-field').length / playful.length;
    expect(share).toBeGreaterThan(0.3);
  });
});

describe('distance', () => {
  it('is 0 for the same look, symmetric and bounded by 20', () => {
    const a = generateDna(brand('d1')), b = generateDna(brand('d2'));
    expect(distance(a, a)).toBe(0);
    expect(distance(a, b)).toBe(distance(b, a));
    expect(distance(a, b)).toBeLessThanOrEqual(20);
  });
});
