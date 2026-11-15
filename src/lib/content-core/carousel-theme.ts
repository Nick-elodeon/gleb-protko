/**
 * Brand-driven slide themes. Deterministic and free: the theme is derived from the colours the
 * brand kit actually has. A light or dark surface is only ever a neutral or one of the brand's own
 * colours, never an invented brand colour. Without any kit colour the long-standing dark default stays.
 */
export type ThemeTone = 'light' | 'dark';

export const DEFAULT_DARK_SURFACE = '#1E2022';
export const DEFAULT_LIGHT_SURFACE = '#F4F3EF';
/** WCAG AA for normal text. */
export const AA_TEXT = 4.5;
/** WCAG AA for large text and graphics (headline accent words are 52px or larger). */
export const AA_LARGE = 3;

const HEX = /^#[\da-f]{6}$/iu;

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value);
}

export function relativeLuminance(color: string) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two #rrggbb colours, 1 to 21. */
export function contrastRatio(a: string, b: string) {
  const [high, low] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** The text colour with the better contrast on this background (near-black or white). */
export function bestTextOn(background: string) {
  return contrastRatio('#111111', background) >= contrastRatio('#FFFFFF', background) ? '#111111' : '#FFFFFF';
}

/** Keep the wanted colour when it reads at the given ratio, otherwise fall back to the readable one. */
export function ensureContrast(wanted: string, background: string, minimum = AA_TEXT) {
  return contrastRatio(wanted, background) >= minimum ? wanted : bestTextOn(background);
}

export type SlideTheme = {
  tone: ThemeTone;
  /** Surface of slides that carry their own background (typographic, infographic, product card). */
  background: string;
  text: string;
  body: string;
  /** Brand accent for shapes and the button; never equal to the surface. */
  accent: string;
  /** Second decorative colour; the accent again when the kit has only one colour. */
  secondary: string;
  /** Accent used for words inside the headline; falls back to the text colour when it would not read. */
  accentText: string;
  /** Label colour on top of the accent (button). */
  onAccent: string;
  /** True when the kit supplied the surface colour, false for the neutral default. */
  fromKit: boolean;
};

const DEFAULT_ACCENT = '#3D6BFF';
const DEFAULT_SECONDARY = '#38B67A';
const LIGHT_BRAND_LUMINANCE = 0.72;
const DARK_BRAND_LUMINANCE = 0.06;

/**
 * Pick tone and colours. Tone order: a clearly light or dark brand colour decides; otherwise the
 * style preset's hint; otherwise dark (the existing house look).
 */
export function resolveSlideTheme(colors: readonly string[], presetTone?: ThemeTone): SlideTheme {
  const kit = colors.filter(isHexColor);
  const light = kit.find(color => relativeLuminance(color) >= LIGHT_BRAND_LUMINANCE);
  const dark = kit.find(color => relativeLuminance(color) <= DARK_BRAND_LUMINANCE);
  const tone: ThemeTone = light && dark ? presetTone ?? 'dark' : light ? 'light' : dark ? 'dark' : presetTone ?? 'dark';
  const kitSurface = tone === 'light' ? light : dark;
  const background = kitSurface ?? (tone === 'light' ? DEFAULT_LIGHT_SURFACE : DEFAULT_DARK_SURFACE);
  const text = ensureContrast(tone === 'light' ? '#111111' : '#FFFFFF', background);
  const body = ensureContrast(tone === 'light' ? '#2B2B2B' : '#E9E9E9', background);
  const decorative = kit.filter(color => color.toLowerCase() !== background.toLowerCase());
  const accent = decorative[0] ?? (kit.length ? bestTextOn(background) : DEFAULT_ACCENT);
  const secondary = decorative[1] ?? (kit.length ? accent : DEFAULT_SECONDARY);
  return {
    tone, background, text, body, accent, secondary,
    accentText: contrastRatio(accent, background) >= AA_LARGE ? accent : text,
    onAccent: ensureContrast(relativeLuminance(accent) > 0.4 ? '#111111' : '#FFFFFF', accent),
    fromKit: Boolean(kitSurface),
  };
}
