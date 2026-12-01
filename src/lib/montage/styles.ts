import type { CaptionLook, MontageStyle } from './types';

const base: Omit<CaptionLook, 'id' | 'name'> = {
  sizePct: 7.2, weight: 800, upper: true, lineHeight: 1.12, color: '#FFFFFF', accent: '#399A3C',
  strokeColor: 'rgba(0,0,0,.55)', strokePct: 10, shadow: true, align: 'center', x: 0.5, y: 0.7,
  maxWidthPct: 80, maxLines: 2, wordMode: 'static', enter: 'fade', exit: 'fade',
};

export const withAccent = (style: MontageStyle, accent: string): MontageStyle => ({
  ...style, palette: { ...style.palette, accent },
  looks: Object.fromEntries(Object.entries(style.looks).map(([k, l]) => [k, { ...l, accent }])),
});

/** Starter styles. In the product these are saved per brand; presets are plain data. */
export function euroledStyle(): MontageStyle {
  const looks: Record<string, CaptionLook> = {
    // same look as the phrase, one spoken word at a time: picking «по слову» must not change the style
    word: { ...base, id: 'word', name: 'По слову', sizePct: 7.2, maxLines: 1, wordMode: 'single', y: 0.665, strokePct: 0, enter: 'pop', exit: 'none' },
    phrase: { ...base, id: 'phrase', name: 'Фраза (слова по ходу речи)', sizePct: 5.6, maxLines: 2, wordMode: 'reveal-fade', y: 0.665, strokePct: 0, enter: 'none', exit: 'fade' },
    karaoke: { ...base, id: 'karaoke', name: 'Фраза с подсветкой слова', sizePct: 6.4, maxLines: 2, wordMode: 'karaoke', y: 0.72 },
    block: { ...base, id: 'block', name: 'Блок', sizePct: 5.2, upper: false, weight: 700, maxLines: 3, maxWidthPct: 84, wordMode: 'reveal-fade', y: 0.74,
      chip: { color: 'rgba(30,32,34,.82)', padPct: 3, radiusPct: 2.4 }, strokePct: 0, shadow: false },
  };
  return {
    id: 'euroled', name: 'EuroLED', fontFamily: '"Stolzl", "DM Sans", sans-serif',
    palette: { accent: '#399A3C', dark: '#1E2022', light: '#E9E9E9', text: '#FFFFFF' },
    looks, defaultLook: 'phrase', group: { kind: 'phrase', maxWords: 4, maxChars: 26 },
    rules: [
      { entity: 'hook', overlay: 'hook', hold: 2.8 },
      { entity: 'price', overlay: 'price', hold: 2.4 },
      { entity: 'stat', overlay: 'stat', hold: 2.2 },
      { entity: 'address+domain', overlay: 'endcard', hold: 3.4 },
    ],
    minGap: 1.2, maxPerMinute: 8, emphasis: { numbers: true, terms: ['euroled', 'fito'] },
  };
}

export function caseStyle(): MontageStyle {
  const s = euroledStyle();
  const accent = '#FAB712';
  const looks = Object.fromEntries(Object.entries(s.looks).map(([k, v]) => [k, { ...v, accent, color: k === 'word' ? accent : v.color }]));
  return { ...s, id: 'case', name: 'Разбор дела', palette: { accent, dark: '#14161A', light: '#EFE6D6', text: '#FFFFFF' }, looks, defaultLook: 'word', group: { kind: 'word' } };
}

export const STYLE_PRESETS: Record<string, () => MontageStyle> = { euroled: euroledStyle, case: caseStyle };
