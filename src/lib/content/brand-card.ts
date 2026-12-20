/**
 * «Стиль бренда» как живая карточка: чистые правила без БД и без сети.
 *  - `previewOf`      — что рисует предпросмотр (шрифт, размер, цвет, акцент, обводка, высота титров; цвета плашки; метка музыки);
 *  - `summaryOf`      — то, что нужно миниатюре (чипы стилей) от пакета стиля;
 *  - `stylePackPatch` — какие разделы пакета отправить в `PUT /api/content/brand` (только изменённые, целиком);
 *  - `brandStyleChanges` — что изменится в ролике от «Применить стиль бренда» (до нажатия).
 */
import { StylePackSchema, type StylePack } from "@/lib/content/style-pack";
import type { MontageStyle } from "@/lib/montage/types";
import type { FrameSettings } from "@/lib/montage/frame";
import { groupIdOf, type SavedStyle } from "@/lib/video-editor/saved-styles";
import { montageStyleFromPack } from "@/lib/video-editor/brand-style";

export const CAPTION_LOOKS = ["phrase", "word", "karaoke", "block"] as const;
export type CaptionLookId = (typeof CAPTION_LOOKS)[number];
export const ASPECTS = ["reel", "portrait", "square"] as const;

/** What the thumbnails and the preview need of a style pack (the full pack is not sent to every screen). */
export type StyleSummary = {
  label: string;
  palette: StylePack["palette"];
  fonts: StylePack["fonts"];
  video: Pick<StylePack["video"], "aspect" | "subtitles" | "plaque" | "music">;
};

export function summaryOf(pack: StylePack): StyleSummary {
  const v = pack.video;
  return { label: pack.label, palette: pack.palette, fonts: pack.fonts, video: { aspect: v.aspect, subtitles: v.subtitles, plaque: v.plaque, music: v.music } };
}

const rgba = (hex: string, a: number) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${+a.toFixed(2)})`; };
const RATIO = { reel: "9 / 16", portrait: "4 / 5", square: "1 / 1" } as const;

export type SampleWord = { text: string; accent: boolean };
/** The words of the sample caption as the look would show them: «По слову» one word, the others up to `maxWords` per line. */
export function sampleWords(sample: string, look: CaptionLookId, maxWords: number, maxLines: number): SampleWord[][] {
  const words = sample.trim().split(/\s+/u).filter(Boolean);
  if (!words.length) return [];
  if (look === "word") return [[{ text: words[Math.min(1, words.length - 1)]!, accent: false }]];
  const per = Math.max(1, Math.min(maxWords, 6));
  const lines: SampleWord[][] = [];
  const cap = Math.max(1, maxLines) * per;
  words.slice(0, cap).forEach((w, i) => {
    const li = Math.floor(i / per);
    (lines[li] ??= []).push({ text: w, accent: look === "karaoke" && i === Math.min(1, words.length - 1) });
  });
  return lines;
}

export type CardPreview = {
  ratio: string;
  frame: { surface: string; alt: string };
  caption: {
    fontFamily: string; fontSizeCqw: number; fontWeight: number; color: string; accent: string; upper: boolean; topPct: number;
    stroke: boolean; shadow: boolean; look: CaptionLookId; lines: SampleWord[][];
    box: { background: string; padCqw: number; radiusCqw: number } | null;
  };
  plaque: StylePack["video"]["plaque"];
  music: { volumePct: number; duck: boolean; mood: string };
};

/** What the preview draws, from the pack's values (nothing else): changing a field changes this at once. */
export function previewOf(view: StyleSummary, sample: string): CardPreview {
  const s = view.video.subtitles;
  const family = s.font === "heading" ? view.fonts.heading : view.fonts.body;
  return {
    ratio: RATIO[view.video.aspect],
    frame: { surface: view.palette.surface, alt: view.palette.alt },
    caption: {
      fontFamily: `"${family}", sans-serif`, fontSizeCqw: s.sizePct, fontWeight: s.weight, color: s.color, accent: s.accent, upper: s.upper, topPct: Math.round(s.y * 100),
      stroke: s.stroke, shadow: s.shadow, look: s.look, lines: sampleWords(sample, s.look, s.maxWords, s.maxLines),
      box: s.box ? { background: rgba(s.box.color, s.box.opacity), padCqw: s.box.padPct, radiusCqw: s.box.radiusPct } : null,
    },
    plaque: view.video.plaque,
    music: { volumePct: Math.round(view.video.music.volume * 100), duck: view.video.music.duck, mood: view.video.music.mood },
  };
}

/** The sections of the pack that differ from the saved one, each whole (the server merges per section). */
export function stylePackPatch(draft: StylePack, saved: StylePack): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ["palette", "fonts", "video"] as const) if (JSON.stringify(draft[k]) !== JSON.stringify(saved[k])) out[k] = draft[k];
  return out;
}

export const packChanged = (draft: StylePack, saved: StylePack) => Object.keys(stylePackPatch(draft, saved)).length > 0;

/** `null` when the pack is valid, else the first problem in words (the save button stays off and says why). */
export function packProblem(pack: StylePack): string | null {
  const r = StylePackSchema.safeParse(pack);
  if (r.success) return null;
  const i = r.error.issues[0];
  return `${i?.path.join(".") ?? ""}: ${i?.message ?? ""}`;
}

/** «Сохранить как мой стиль»: the three things a saved style keeps (accent, look, grouping), read from the pack. */
export function savedStyleOfPack(pack: StylePack, name: string, business: "polar" | "homestory"): SavedStyle {
  const st = montageStyleFromPack(pack, name, "saved");
  return { name, business, accent: pack.video.plaque.accent, look: pack.video.subtitles.look, group: groupIdOf(st) };
}

export type StyleChange = { key: "font" | "accent" | "look" | "group" | "frame" | "plaque"; from: string; to: string };
const family = (s: MontageStyle) => s.fontFamily.split(",")[0]?.replace(/["']/gu, "").trim() ?? "";

/** What «Применить стиль бренда» would change in this project: only the differences, as «было → станет». */
export function brandStyleChanges(cur: { style: MontageStyle; frame?: FrameSettings | null }, brand: { style: MontageStyle; frame: FrameSettings }): StyleChange[] {
  const out: StyleChange[] = [];
  const push = (key: StyleChange["key"], from: string, to: string) => { if (from !== to) out.push({ key, from, to }); };
  push("font", family(cur.style), family(brand.style));
  push("look", cur.style.looks[cur.style.defaultLook]?.name ?? cur.style.defaultLook, brand.style.looks[brand.style.defaultLook]?.name ?? brand.style.defaultLook);
  push("accent", cur.style.palette.accent.toUpperCase(), brand.style.palette.accent.toUpperCase());
  push("plaque", `${cur.style.palette.dark.toUpperCase()} / ${cur.style.palette.light.toUpperCase()}`, `${brand.style.palette.dark.toUpperCase()} / ${brand.style.palette.light.toUpperCase()}`);
  push("group", groupIdOf(cur.style), groupIdOf(brand.style));
  push("frame", cur.frame?.format ?? "source", brand.frame.format);
  return out;
}
