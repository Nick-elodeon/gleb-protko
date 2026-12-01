import { bestTextOn, contrastRatio, resolveSlideTheme, isHexColor, type ThemeTone } from '../../carousel-theme';
import { mix } from '../theme';
import type { ColorRoles } from './types';

/** OKLCH helpers (Björn Ottosson's OKLab), enough to move hue and lightness without leaving sRGB. */
export type Lch = { l: number; c: number; h: number };

const toLinear = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const toSrgb = (v: number) => v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;

export function hexToLch(hex: string): Lch {
  const [r, g, b] = [1, 3, 5].map(i => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(A, B), h: (Math.atan2(B, A) * 180 / Math.PI + 360) % 360 };
}

export function lchToHex({ l, c, h }: Lch): string {
  // Reduce chroma until the colour is inside sRGB.
  for (let chroma = c; chroma >= 0; chroma -= 0.004) {
    const a = chroma * Math.cos(h * Math.PI / 180), b = chroma * Math.sin(h * Math.PI / 180);
    const l_ = l + 0.3963377774 * a + 0.2158037573 * b, m_ = l - 0.1055613458 * a - 0.0638541728 * b, s_ = l - 0.0894841775 * a - 1.291485548 * b;
    const [lc, mc, sc] = [l_ ** 3, m_ ** 3, s_ ** 3];
    const rgb = [4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc, -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc, -0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc];
    if (rgb.every(v => v >= -0.0005 && v <= 1.0005)) return `#${rgb.map(v => Math.round(Math.min(1, Math.max(0, toSrgb(Math.min(1, Math.max(0, v))))) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  }
  const gray = Math.round(Math.min(1, Math.max(0, l)) * 255).toString(16).padStart(2, '0');
  return `#${gray}${gray}${gray}`.toUpperCase();
}

const hueShift = (h: number, by: number) => (h + by + 360) % 360;

/** What a surface offers copy: ink and soft ink for text, an accent that reads on it, and an ink for labels on the signal colour. */
export type Ground = {
  bg: string;
  ink: string;
  inkSoft: string;
  /** Signal colour that reads as text (≥ 3:1) on this ground. */
  accent: string;
  /** The accent pushed to 4.5:1 (single-weight display faces are judged as regular text). */
  accentAA: string;
  /** The signal colour where it shows against this ground (decor), else the ink. */
  deco: string;
  /** Label colour on a signal-coloured fill. */
  onSignal: string;
  /** Hairline colour. */
  line: string;
  dark: boolean;
};

export type Palette = {
  signal: string;
  signal2: string;
  /** Signal lightly tinted (decorative fills on surface). */
  tint: string;
  /** Signal darkened until onSignal reads at 4.5:1. */
  deep: string;
  onSignal: string;
  /** The signal colour as a marker fill: moved until its best ink reads at 4.6:1. */
  marker: string;
  /** Primary and alternate surfaces and the signal-coloured field. */
  a: Ground;
  b: Ground;
  field: Ground;
  /** A deep dark surface (for contrast moments) and a light one. */
  night: Ground;
  day: Ground;
  /** Gradient wash endpoints, when the scheme is a wash. */
  wash?: { from: string; to: string };
  tone: ThemeTone;
  kitDark?: string;
};

const clampL = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function groundOn(bg: string, signal: string, preferInk?: string): Ground {
  const dark = contrastRatio('#FFFFFF', bg) > contrastRatio('#111111', bg);
  const ink = preferInk && contrastRatio(preferInk, bg) >= 7 ? preferInk : dark ? '#FFFFFF' : '#111111';
  const inkSoft = mix(ink, bg, dark ? 0.22 : 0.3);
  let accent = signal;
  if (contrastRatio(accent, bg) < 3) {
    const lch = hexToLch(signal);
    for (let step = 1; step <= 40 && contrastRatio(accent, bg) < 3.2; step++) accent = lchToHex({ ...lch, l: clampL(lch.l + (dark ? 0.015 : -0.015) * step, 0.05, 0.98), c: lch.c });
    if (contrastRatio(accent, bg) < 3) accent = ink;
  }
  let accentAA = accent;
  if (contrastRatio(accentAA, bg) < 4.6) {
    const lch = hexToLch(signal);
    for (let step = 1; step <= 60 && contrastRatio(accentAA, bg) < 4.6; step++) accentAA = lchToHex({ ...lch, l: clampL(lch.l + (dark ? 0.012 : -0.012) * step, 0.05, 0.98), c: lch.c });
    if (contrastRatio(accentAA, bg) < 4.5) accentAA = ink;
  }
  return { bg, ink, inkSoft: contrastRatio(inkSoft, bg) >= 4.5 ? inkSoft : ink, accent, accentAA, deco: contrastRatio(signal, bg) >= 1.8 ? signal : ink, onSignal: bestTextOn(signal), line: mix(bg, ink, 0.22), dark };
}

/**
 * Colour roles from the brand kit and the DNA's scheme. Brand colours are never invented: signal is the kit's accent,
 * surfaces are the kit's own dark or light colour or a neutral/tint derived from the signal hue.
 */
export function paletteFor(colors: readonly string[], roles: ColorRoles, presetTone?: ThemeTone): Palette {
  const theme = resolveSlideTheme(colors.filter(isHexColor), presetTone);
  const kit = colors.filter(isHexColor);
  const signalBase = theme.accent;
  const signalLch = hexToLch(signalBase);
  // A kit whose accent is grey (no chroma) borrows the second colour's hue for tints.
  const hue = signalLch.c > 0.03 ? signalLch.h : hexToLch(theme.secondary).c > 0.03 ? hexToLch(theme.secondary).h : 250;
  const kitHasSecond = kit.length > 0 && theme.secondary.toLowerCase() !== signalBase.toLowerCase();
  const shift = roles.harmony === 'mono' ? 0 : roles.harmony === 'analogous' ? 28 : roles.harmony === 'complementary' ? 180 : 150;
  const signal2 = kitHasSecond && roles.harmony !== 'mono' ? theme.secondary : shift ? lchToHex({ l: clampL(signalLch.l, 0.55, 0.82), c: Math.max(0.1, signalLch.c * 0.9), h: hueShift(hue, shift) }) : lchToHex({ l: clampL(signalLch.l + 0.12, 0.3, 0.9), c: signalLch.c * 0.8, h: hue });
  const onSignal = bestTextOn(signalBase);
  const tint = lchToHex({ l: 0.94, c: Math.min(0.05, signalLch.c * 0.35), h: hue });
  // Deep: signal moved darker until white reads on it.
  let deep = signalBase;
  for (let step = 0; step < 40 && contrastRatio('#FFFFFF', deep) < 7; step++) deep = lchToHex({ l: Math.max(0.12, signalLch.l - 0.012 * (step + 1)), c: signalLch.c * 0.9, h: hue });
  let marker = signalBase;
  {
    const ink = bestTextOn(marker), towardDark = ink === '#FFFFFF';
    for (let step = 1; step <= 60 && contrastRatio(ink, marker) < 4.6; step++) marker = lchToHex({ l: clampL(signalLch.l + (towardDark ? -0.012 : 0.012) * step, 0.05, 0.98), c: signalLch.c, h: hue });
  }
  const dayBg = lchToHex({ l: clampL(roles.surfaceL > 0.6 ? roles.surfaceL : 0.95, 0.9, 0.98), c: Math.min(0.022, 0.012 + signalLch.c * 0.05), h: hueShift(hue, 40) });
  const nightBg = lchToHex({ l: clampL(roles.surfaceL < 0.4 ? roles.surfaceL : 0.18, 0.1, 0.26), c: Math.min(0.05, 0.02 + signalLch.c * 0.1), h: hue });
  const night = groundOn(nightBg, signalBase, '#FFFFFF');
  const day = groundOn(dayBg, signalBase, lchToHex({ l: 0.2, c: 0.02, h: hue }));
  const fieldBg = marker, fieldInk = bestTextOn(fieldBg);
  const field = groundOn(fieldBg, signalBase);
  const fieldSoft = mix(fieldInk, fieldBg, 0.18);
  field.accent = fieldInk; field.accentAA = fieldInk; field.deco = fieldInk; field.ink = fieldInk; field.inkSoft = contrastRatio(fieldSoft, fieldBg) >= 4.5 ? fieldSoft : fieldInk; field.line = mix(fieldBg, fieldInk, 0.35); field.onSignal = fieldInk;
  const kitBg = groundOn(theme.background, signalBase);
  let a: Ground, b: Ground, wash: Palette['wash'];
  switch (roles.scheme) {
    case 'brand-surface': a = kitBg; b = theme.tone === 'dark' ? day : night; break;
    case 'signal-field': a = field; b = theme.tone === 'dark' ? kitBg : night; break;
    // Paper is paper: a warm cream sheet and a deeper kraft tone, whatever the brand hue (a blue brand gave a grey-lilac «paper»).
    case 'paper': a = groundOn(lchToHex({ l: clampL(roles.surfaceL > 0.6 ? roles.surfaceL + 0.04 : 0.95, 0.93, 0.97), c: 0.024, h: 85 }), signalBase, day.ink); b = groundOn(lchToHex({ l: 0.89, c: 0.035, h: 75 }), signalBase, day.ink); break;
    case 'ink-dark': a = night; b = groundOn(lchToHex({ l: 0.26, c: 0.05, h: hue }), signalBase, '#FFFFFF'); break;
    case 'duo-split': a = theme.tone === 'dark' ? kitBg : day; b = groundOn(signal2, signalBase); break;
    case 'gradient-wash': a = night; b = kitBg; wash = { from: mix(night.bg, signalBase, 0.28), to: night.bg }; break;
    case 'mono-tonal': a = groundOn(lchToHex({ l: clampL(roles.surfaceL > 0.7 ? roles.surfaceL : 0.93, 0.88, 0.97), c: Math.min(0.06, signalLch.c * 0.4), h: hue }), signalBase, deep); b = groundOn(deep, signalBase, '#FFFFFF'); break;
  }
  return { signal: signalBase, signal2, tint, deep, onSignal, marker, a, b, field, night, day, wash, tone: theme.tone, kitDark: theme.tone === 'dark' && theme.fromKit ? theme.background : undefined };
}
