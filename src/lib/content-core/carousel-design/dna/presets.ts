import { fnv1a } from './seed';
import { ref } from './typefaces';
import type { Dna } from './types';

/** A complete DNA with sensible defaults; overrides are merged one level deep. Used by tests, sheets and the seeded generator. */
export function makeDna(overrides: { [K in keyof Dna]?: Dna[K] extends object ? Partial<Dna[K]> : Dna[K] } = {}): Dna {
  const base: Dna = {
    v: 1, seed: 'a0000000', hash: '', source: 'preset',
    intent: { tags: [], words: [], note: '' },
    composition: { archetype: 'poster-stack', mirror: false, margin: 84, align: 'start', focal: 'type', textMass: 0.5, textShape: 'ragged', rhythm: 'alternate', panorama: 'none' },
    type: { heading: ref('Montserrat'), body: ref('Inter', 400), headlineClass: 'large', case: 'upper', tracking: -1, leading: 1.04, accentStyle: 'color', numeralStyle: 'solid' },
    color: { scheme: 'brand-surface', harmony: 'analogous', surfaceL: 0.18, signalBudget: 0.15, invertEvery: 0 },
    shape: { family: 'soft', radius: 20, stroke: 2, shadow: 'none' },
    motif: { kind: 'blob', density: 2, scale: 'medium', placement: 'corner', texture: 'none', textureOpacity: 0.05 },
    photo: { window: 'rect-inset', grade: 'natural', scrim: 'bottom-gradient', zoom: 1, focus: { x: 0.5, y: 0.4 }, direction: 'soft-daylight' },
    chrome: { numbering: 'counter', swipeCue: 'arrow', cta: 'pill', footer: 'start', logo: 'footer' },
    signature: 'corner-brackets',
  };
  const merged = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(overrides)) merged[key] = value && typeof value === 'object' && !Array.isArray(value) ? { ...(base as Record<string, unknown>)[key] as object, ...value } : value;
  const dna = merged as Dna;
  return { ...dna, hash: dnaHash(dna) };
}

/** Uniqueness key: sha-style hash of the canonical look (seed, intent and the hash itself excluded). */
export function dnaHash(dna: Dna): string {
  const { seed: _seed, hash: _hash, intent: _intent, source: _source, ...look } = dna;
  void _seed; void _hash; void _intent; void _source;
  const canon = (value: unknown): unknown => Array.isArray(value) ? value.map(canon) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, canon(v)])) : value;
  const text = JSON.stringify(canon(look));
  return `${fnv1a(text)}${fnv1a(text.split('').reverse().join(''))}`;
}
