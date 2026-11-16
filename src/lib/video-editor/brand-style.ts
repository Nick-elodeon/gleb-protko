/** Montage style of a brand: colours and fonts of the GP brand kit (Social Assist `styleFromBrandKit`). */
import { styleFromBrandKit } from "@/lib/montage/from-brand";
import type { MontageStyle } from "@/lib/montage/types";

export type BrandLike = { name: string; colors: { bg: string; ink: string; ice: string; accent: string; muted: string }; typography?: Record<string, unknown> | null };

const font = (v: unknown, fallback: string) => (typeof v === "string" && /^[\p{L}\p{N} _-]{2,40}$/u.test(v) ? v : fallback);

export function brandMontageStyle(b: BrandLike, id: string): MontageStyle {
  const hex = (c: string) => (/^#[0-9a-f]{6}$/iu.test(c) ? c : null);
  const colors = [b.colors.bg, b.colors.ink, b.colors.ice, b.colors.accent, b.colors.muted].map(hex).filter((c): c is string => !!c);
  return styleFromBrandKit({
    name: b.name, colors, headingFont: font(b.typography?.headingFont, "Manrope"), bodyFont: font(b.typography?.bodyFont, "Manrope"),
  }, id);
}
