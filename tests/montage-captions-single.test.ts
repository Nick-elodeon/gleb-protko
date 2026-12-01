import { expect, it } from 'vitest';
import { cardAt } from '@/lib/montage/captions';
import { euroledStyle } from '@/lib/montage/styles';
import type { Card, Word } from '@/lib/montage/types';

const words = [
  { id: 'a', text: 'Лучшие', start: 1, end: 1.4 },
  { id: 'b', text: 'плафоны', start: 1.5, end: 2 },
  { id: 'c', text: 'в', start: 2.1, end: 2.2 },
  { id: 'd', text: 'Латвии', start: 2.3, end: 2.9 },
] as unknown as Word[];
const card: Card = { id: 'c1', from: 0, to: 3, start: 0.95, end: 3.1 };

it('«По слову» shows only the word being spoken, one at a time', () => {
  const style = { ...euroledStyle(), defaultLook: 'word' };
  expect(cardAt(words, card, 1.0, style)).toMatchObject({ from: 0, to: 0 });
  expect(cardAt(words, card, 1.7, style)).toMatchObject({ from: 1, to: 1, start: 1.48 });
  expect(cardAt(words, card, 2.25, style)).toMatchObject({ from: 2, to: 2 });
  expect(cardAt(words, card, 3.0, style)).toMatchObject({ from: 3, to: 3, end: 3.1 });
});

it('a phrase look keeps the whole card, and the word look has the phrase style', () => {
  const style = euroledStyle();
  expect(cardAt(words, card, 1.7, style)).toBe(card);
  const { word, phrase } = style.looks;
  expect([word.strokePct, word.y, word.upper, word.weight]).toEqual([phrase.strokePct, phrase.y, phrase.upper, phrase.weight]);
});

it('projects saved with the old static word look still go word by word', () => {
  const s = euroledStyle();
  const style = { ...s, defaultLook: 'word', looks: { ...s.looks, word: { ...s.looks.word, wordMode: 'static' as const } } };
  expect(cardAt(words, card, 2.5, style)).toMatchObject({ from: 3, to: 3 });
});
