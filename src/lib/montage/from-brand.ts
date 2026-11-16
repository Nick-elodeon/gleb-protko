import { euroledStyle, withAccent } from './styles';
import type { MontageStyle } from './types';

/** What the workspace already knows about a brand (the saved brand kit). */
export type BrandKitLike = { name: string; colors: string[]; headingFont: string; bodyFont: string; voice?: string; rules?: string[]; logoUrl?: string };

const toRgb = (hex: string): [number, number, number] => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const toHex = (c: number[]) => `#${c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const saturation = (hex: string) => { const [r, g, b] = toRgb(hex); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx === 0 ? 0 : (mx - mn) / mx; };

/** Lighten a colour toward white until it reads on the dark base (WCAG large-text ratio 3:1). */
export function readableOn(color: string, base: string, ratio = 3): string {
  let c = toRgb(color);
  for (let i = 0; i < 12 && contrast(toHex(c), base) < ratio; i++) c = c.map(v => v + (255 - v) * 0.12) as [number, number, number];
  return toHex(c);
}

/**
 * First-guess montage style straight from the brand kit, so a new workspace has a usable look
 * before anyone writes a brief: accent = the most vivid brand colour that reads on the dark base,
 * dark/light = the kit's own darkest/lightest tones, fonts = heading font then body font.
 */
export function styleFromBrandKit(kit: BrandKitLike, id: string): MontageStyle {
  const colors = kit.colors.filter(c => /^#[0-9a-f]{6}$/iu.test(c));
  const byLum = [...colors].sort((a, b) => luminance(a) - luminance(b));
  const darkest = byLum[0], lightest = byLum.at(-1);
  const dark = darkest && luminance(darkest) < 0.12 ? darkest : '#16181C';
  const light = lightest && luminance(lightest) > 0.6 ? lightest : '#EDEDED';
  const vivid = colors.filter(c => c !== dark && c !== light).sort((a, b) => saturation(b) - saturation(a))[0] ?? colors.find(c => c !== dark) ?? '#4DA3FF';
  const accent = readableOn(vivid, dark);
  const base = withAccent(euroledStyle(), accent);
  return {
    ...base, id, name: kit.name,
    fontFamily: `"${kit.headingFont}", "${kit.bodyFont}", sans-serif`,
    palette: { accent, dark, light, text: '#FFFFFF' },
    emphasis: { numbers: true, terms: [kit.name.toLowerCase()] },
  };
}
