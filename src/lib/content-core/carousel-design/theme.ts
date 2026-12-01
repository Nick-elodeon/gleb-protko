import { bestTextOn, contrastRatio, ensureContrast, resolveSlideTheme, type SlideTheme } from '../carousel-theme';
import type { PaletteId } from './ids';
import { paletteById } from './palettes';

export const DARK = '#071018';
export const WHITE = '#FFFFFF';
export const INK = '#111111';

/** The colours every template draws with, derived once per slide from the brand (or a curated palette). */
export type DesignTheme = {
  tone: SlideTheme['tone'];
  BG: string; TX: string; BD: string; AC: string; SC: string; AT: string; OA: string;
  /** Accent as small text on BG. */
  ACI: string;
  /** Text on the secondary colour. */
  SCT: string;
  /** Label on a TX-coloured button. */
  INV: string;
  /** The accent deepened (or lightened) just enough that OA text reads on it at 4.5:1; equals AC when it already does. */
  ACD: string;
};

export function themeFor(colors: readonly string[], themeTone?: SlideTheme['tone'], palette?: PaletteId): DesignTheme {
  const chosen = paletteById(palette);
  const base = chosen ? resolveSlideTheme([chosen.background, chosen.accent, chosen.secondary], chosen.tone) : resolveSlideTheme(colors, themeTone);
  const BG = chosen ? chosen.background : base.background;
  const AT = chosen?.accentInk ?? base.accentText;
  return {
    tone: chosen ? chosen.tone : base.tone,
    BG, TX: base.text, BD: base.body, AC: base.accent, SC: base.secondary, AT, OA: base.onAccent,
    ACI: ensureContrast(base.accent, BG, 4.5),
    SCT: bestTextOn(base.secondary),
    INV: ensureContrast(BG, base.text),
    ACD: reach(base.accent, base.onAccent, 4.6),
  };
}

/** Moves `fill` away from `ink` (towards black under light ink, white under dark ink) until `ink` reads on it at `minimum`. */
export function reach(fill: string, ink: string, minimum: number) {
  if (contrastRatio(ink, fill) >= minimum) return fill;
  const target = contrastRatio(ink, '#000000') > contrastRatio(ink, '#FFFFFF') ? '#000000' : '#FFFFFF';
  for (let t = 0.04; t <= 1; t += 0.04) {
    const next = mix(fill, target, t);
    if (contrastRatio(ink, next) >= minimum) return next;
  }
  return target;
}

/** The colour itself when it reads on `background` at `minimum`, else lightened towards white (dark backgrounds) or darkened (light ones). */
export function lift(color: string, background: string, minimum: number) {
  if (contrastRatio(color, background) >= minimum) return color;
  const target = contrastRatio('#FFFFFF', background) >= contrastRatio('#000000', background) ? '#FFFFFF' : '#000000';
  for (let t = 0.05; t <= 1; t += 0.05) {
    const next = mix(color, target, t);
    if (contrastRatio(next, background) >= minimum) return next;
  }
  return target;
}

/** Linear blend of two #rrggbb colours (t = 0 gives `a`, 1 gives `b`). */
export function mix(a: string, b: string, t: number) {
  const channel = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5].map(i => Math.round(channel(a, i) * (1 - t) + channel(b, i) * t).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

export { contrastRatio };
