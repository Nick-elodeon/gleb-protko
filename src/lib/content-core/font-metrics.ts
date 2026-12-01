import { FONT_METRIC_CHARS, FONT_METRIC_TABLE } from './font-metrics.data';
import type { FontResolver, GlyphFont } from './carousel-layout';

/**
 * Text widths of the bundled free fonts from their real advance widths (generated table, see scripts/gen-font-metrics.mjs).
 * Pure and isomorphic: the design engine, the layout QA, the server render and the browser editor measure the same way, so
 * copy that the engine fitted is wrapped identically everywhere. Kerning is ignored (it only makes the drawn text a little
 * narrower). A brand's own uploaded font has no metrics: callers fall back to the estimate.
 */
const INDEX = new Map<string, number>(Array.from(FONT_METRIC_CHARS).map((ch, i) => [ch, i]));
const DIRS: Record<string, string> = {
  manrope: 'Manrope', inter: 'Inter', montserrat: 'Montserrat', roboto: 'Roboto', 'open sans': 'OpenSans', 'pt sans': 'PTSans',
  'pt serif': 'PTSerif', lora: 'Lora', 'playfair display': 'PlayfairDisplay', oswald: 'Oswald',
};
const cache = new Map<string, GlyphFont | null>();

function table(dir: string, weight: 400 | 700): number[] | undefined {
  const raw = FONT_METRIC_TABLE[`${dir}:${weight}`];
  return raw ? raw.split('.').map(v => parseInt(v, 36)) : undefined;
}

/** The family name a CSS list starts with, lower case, without quotes. */
const familyKey = (css: string | undefined) => (css?.split(',')[0]?.trim().replace(/^['"]|['"]$/gu, '') ?? '').toLowerCase();

/** A measuring font for a bundled family (no outlines: text is still drawn by the renderer as <text>). */
export function metricsFont(cssFamily: string | undefined, weight: number): GlyphFont | undefined {
  const key0 = familyKey(cssFamily);
  // A family the server does not have (Arial, sans-serif…) is drawn by the export with its default face, Manrope: measure it so.
  // A brand's own uploaded font (`gpf-…`) has no table: the estimate is used everywhere instead.
  const dir = DIRS[key0] ?? (/^gpf-/u.test(key0) ? undefined : 'Manrope');
  if (!dir) return undefined;
  const w: 400 | 700 = weight >= 600 ? 700 : 400;
  const key = `${dir}:${w}`;
  if (!cache.has(key)) {
    const widths = table(dir, w);
    if (!widths) cache.set(key, null);
    else {
      const fallback = widths[INDEX.get('n') ?? 0] ?? 550;
      cache.set(key, {
        measure(text: string, fontSize: number, letterSpacing: number) {
          let units = 0, count = 0;
          for (const ch of text) { units += widths[INDEX.get(ch) ?? -1] ?? fallback; count += 1; }
          return units * fontSize / 1000 + letterSpacing * count;
        },
      });
    }
  }
  return cache.get(key) ?? undefined;
}

export const metricsFontResolver: FontResolver = (family, weight) => metricsFont(family, weight);
export const hasFontMetrics = (cssFamily: string | undefined) => Boolean(DIRS[familyKey(cssFamily)]);
