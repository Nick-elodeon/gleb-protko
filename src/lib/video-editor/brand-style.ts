/**
 * Montage style of a brand. With the brand style pack (`src/lib/content/style-pack.ts`) the subtitles, plaques, grouping and
 * overlay timing follow the brand's Instagram; without one the old first guess from the kit colours (Social Assist
 * `styleFromBrandKit`) stays.
 */
import { styleFromBrandKit } from "@/lib/montage/from-brand";
import { euroledStyle } from "@/lib/montage/styles";
import type { CaptionLook, MontageStyle } from "@/lib/montage/types";
import type { FrameSettings } from "@/lib/montage/frame";
import type { StylePack } from "@/lib/content/style-pack";

export type BrandLike = { name: string; colors: { bg: string; ink: string; ice: string; accent: string; muted: string }; typography?: Record<string, unknown> | null };

const font = (v: unknown, fallback: string) => (typeof v === "string" && /^[\p{L}\p{N} _-]{2,40}$/u.test(v) ? v : fallback);

const rgba = (hex: string, a: number) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${+a.toFixed(2)})`; };

/** The montage style the brand pack describes. Every look gets the brand colours; the pack's look is the default. */
export function montageStyleFromPack(pack: StylePack, name: string, id: string): MontageStyle {
  const base = euroledStyle();
  const v = pack.video, sub = v.subtitles;
  const family = sub.font === "heading" ? pack.fonts.heading : pack.fonts.body;
  const brandLook: Partial<CaptionLook> = {
    sizePct: sub.sizePct, weight: sub.weight, upper: sub.upper, color: sub.color, accent: sub.accent, y: sub.y, maxLines: sub.maxLines,
    // «По слову»: one spoken word at a time (older packs stored it as a static look)
    wordMode: sub.look === "word" && sub.wordMode === "static" ? "single" : sub.wordMode,
    strokeColor: sub.stroke ? "rgba(0,0,0,.55)" : undefined, strokePct: sub.stroke ? 10 : 0, shadow: sub.shadow,
    chip: sub.box ? { color: rgba(sub.box.color, sub.box.opacity), padPct: sub.box.padPct, radiusPct: sub.box.radiusPct } : undefined,
  };
  const looks = Object.fromEntries(Object.entries(base.looks).map(([k, l]) => {
    const own: CaptionLook = { ...l, accent: sub.accent, color: l.chip && !sub.box ? "#FFFFFF" : sub.color };
    if (k === "block" && !sub.box) { own.chip = { color: rgba(pack.video.plaque.dark, 0.82), padPct: 3, radiusPct: 2.4 }; own.color = "#FFFFFF"; }
    return [k, k === sub.look ? { ...own, ...brandLook, id: k, name: l.name } as CaptionLook : own];
  }));
  const group: MontageStyle["group"] = sub.look === "word" ? { kind: "word" } : sub.look === "block" ? { kind: "sentence", maxChars: Math.max(20, sub.maxChars * sub.maxLines) } : { kind: "phrase", maxWords: sub.maxWords, maxChars: sub.maxChars };
  return {
    ...base, id, name,
    fontFamily: `"${family}", "${pack.fonts.body}", sans-serif`,
    palette: { accent: v.plaque.accent, dark: v.plaque.dark, light: v.plaque.light, text: v.plaque.text },
    looks, defaultLook: sub.look, group,
    rules: base.rules.map((r) => r.overlay === "hook" ? { ...r, hold: v.intro.hold || r.hold } : r.overlay === "endcard" ? { ...r, hold: v.outro.hold || r.hold } : r)
      .filter((r) => (r.overlay !== "hook" || v.intro.hook) && (r.overlay !== "endcard" || v.outro.endcard)),
    emphasis: { numbers: true, terms: [name.toLowerCase()] },
  };
}

/** Frame of a new project: the brand's Reels format. */
export const frameFromPack = (pack: StylePack): FrameSettings => ({ format: pack.video.aspect, fit: pack.video.fit, pan: 0.5 });

export function brandMontageStyle(b: BrandLike, id: string, pack?: StylePack): MontageStyle {
  if (pack) return montageStyleFromPack(pack, b.name, id);
  const hex = (c: string) => (/^#[0-9a-f]{6}$/iu.test(c) ? c : null);
  const colors = [b.colors.bg, b.colors.ink, b.colors.ice, b.colors.accent, b.colors.muted].map(hex).filter((c): c is string => !!c);
  return styleFromBrandKit({
    name: b.name, colors, headingFont: font(b.typography?.headingFont, "Manrope"), bodyFont: font(b.typography?.bodyFont, "Manrope"),
  }, id);
}

/** Bundled font families a montage style draws with (the editor loads them before drawing the canvas). */
export function styleFamilies(style: Pick<MontageStyle, "fontFamily">): string[] {
  return style.fontFamily.split(",").map((f) => f.trim().replace(/^["']|["']$/gu, "")).filter((f) => f && f !== "sans-serif");
}
