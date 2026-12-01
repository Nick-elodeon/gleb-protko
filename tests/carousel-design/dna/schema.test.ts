import { describe, expect, it } from 'vitest';
import { generateDna } from '@/lib/content-core/carousel-design/dna/generate';
import { dnaHash, makeDna } from '@/lib/content-core/carousel-design/dna/presets';
import { dnaSchema, parseDna, snapDna } from '@/lib/content-core/carousel-design/dna/schema';
import { fnv1a, Rng, seedNumber } from '@/lib/content-core/carousel-design/dna/seed';
import { FACES } from '@/lib/content-core/carousel-design/dna/typefaces';
import { ARCHETYPES } from '@/lib/content-core/carousel-design/dna/types';

const brand = { brandId: 'b1', name: 'Test', colors: ['#14103A', '#7C5CFF'] };

describe('DNA grammar', () => {
  it('accepts every generated and preset DNA', () => {
    for (let i = 0; i < 60; i++) expect(() => dnaSchema.parse(generateDna({ ...brand, brandId: `b${i}` }, { reroll: i % 5 }))).not.toThrow();
    expect(() => dnaSchema.parse(makeDna())).not.toThrow();
  });

  it('rejects unknown keys, unknown enum values and out-of-range dials', () => {
    const base = makeDna();
    expect(() => dnaSchema.parse({ ...base, extra: 1 })).toThrow();
    expect(() => dnaSchema.parse({ ...base, composition: { ...base.composition, archetype: 'tarot' } })).toThrow();
    expect(() => dnaSchema.parse({ ...base, composition: { ...base.composition, margin: 50 } })).toThrow();
    expect(() => dnaSchema.parse({ ...base, type: { ...base.type, tracking: 40 } })).toThrow();
    expect(() => dnaSchema.parse({ ...base, motif: { ...base.motif, textureOpacity: 0.9 } })).toThrow();
    expect(() => dnaSchema.parse({ ...base, signature: '<script>' })).toThrow();
    expect(() => dnaSchema.parse({ ...base, seed: 'not-hex!' })).toThrow();
  });

  it('snaps invalid pairs instead of rejecting them', () => {
    const base = makeDna();
    const bad = { ...base, shape: { ...base.shape, family: 'sharp' as const, radius: 36 as const }, signature: 'marker-highlight' as const, motif: { ...base.motif, kind: 'glyph' as const } };
    const { dna, snapped } = snapDna(bad);
    expect(dna.shape.radius).toBe(0);
    expect(dna.type.accentStyle).toBe('highlight');
    expect(dna.motif.glyph).toBeTruthy();
    expect(snapped.length).toBeGreaterThanOrEqual(3);
    expect(() => dnaSchema.parse(dna)).not.toThrow();
  });

  it('replaces unknown font families with a safe pair', () => {
    const base = makeDna();
    const { dna } = snapDna({ ...base, type: { ...base.type, heading: { family: 'Comic Neue', weight: 700, source: 'bundled' } } });
    expect(FACES.some(face => face.family === dna.type.heading.family)).toBe(true);
  });

  it('parseDna is strict first, then snaps', () => {
    expect(() => parseDna({ nonsense: true })).toThrow();
    const { dna } = parseDna(makeDna());
    expect(ARCHETYPES).toContain(dna.composition.archetype);
  });

  it('hash ignores seed, intent and source but reacts to the look', () => {
    const a = makeDna(), b = { ...a, seed: 'ffffffff', intent: { tags: ['bold' as const], words: ['x'], note: 'y' }, source: 'llm' as const };
    expect(dnaHash(a)).toBe(dnaHash(b));
    expect(dnaHash(a)).not.toBe(dnaHash({ ...a, signature: 'tape-label' }));
  });
});

describe('seeds', () => {
  it('fnv1a and the RNG are stable', () => {
    expect(fnv1a('madgrow')).toBe(fnv1a('madgrow'));
    expect(fnv1a('a')).not.toBe(fnv1a('b'));
    const a = new Rng(seedNumber('x')), b = new Rng(seedNumber('x'));
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(Array.from({ length: 5 }, () => b.next()));
  });
});
