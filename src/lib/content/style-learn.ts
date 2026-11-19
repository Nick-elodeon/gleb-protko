/**
 * «Изучить стиль по Instagram» — the pure part: deterministic palette (k-means over the pixels of the brand's own posts),
 * caption statistics, best posts by engagement, the rule-based style pack (no AI) and the schema of the AI answer.
 * No DB, no network: `style-learn-run.ts` fetches the posts and calls the model.
 */
import { z } from "zod";
import { StylePackSchema, deepMerge, type StylePack } from "./style-pack";
import { relativeLuminance, contrastRatio, ensureContrast } from "@/lib/content-core/carousel-theme";

export type Rgb = [number, number, number];
export type Cluster = { hex: string; share: number; lum: number; sat: number };

export const toHex = (c: readonly number[]) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
const sat = ([r, g, b]: Rgb) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx === 0 ? 0 : (mx - mn) / mx; };

/** k-means++-free deterministic k-means: seeds spread over the luminance-sorted pixels, fixed iterations. */
export function kmeans(pixels: Rgb[], k = 8, iterations = 12): Cluster[] {
  if (!pixels.length) return [];
  const sorted = [...pixels].sort((a, b) => a[0] * 0.3 + a[1] * 0.59 + a[2] * 0.11 - (b[0] * 0.3 + b[1] * 0.59 + b[2] * 0.11));
  let centres: Rgb[] = Array.from({ length: Math.min(k, sorted.length) }, (_, i) => [...sorted[Math.floor(((i + 0.5) * sorted.length) / Math.min(k, sorted.length))]!] as Rgb);
  let counts = new Array(centres.length).fill(0);
  for (let it = 0; it < iterations; it++) {
    const sums = centres.map(() => [0, 0, 0]);
    counts = new Array(centres.length).fill(0);
    for (const p of pixels) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < centres.length; c++) { const q = centres[c]!; const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (d < bd) { bd = d; best = c; } }
      sums[best]![0] += p[0]; sums[best]![1] += p[1]; sums[best]![2] += p[2]; counts[best]++;
    }
    centres = centres.map((c, i) => (counts[i] ? [sums[i]![0] / counts[i], sums[i]![1] / counts[i], sums[i]![2] / counts[i]] : c) as Rgb);
  }
  const total = pixels.length;
  return centres.map((c, i) => ({ hex: toHex(c), share: +(counts[i] / total).toFixed(4), lum: +relativeLuminance(toHex(c)).toFixed(4), sat: +sat(c).toFixed(3) }))
    .filter((c) => c.share > 0).sort((a, b) => b.share - a.share);
}

/**
 * Palette roles from clusters: surface = the most common clearly dark or clearly light colour, alt = the next of the same
 * tone, accent = the most saturated colour with a real share that reads on the surface, text = contrast colour.
 */
export function paletteRoles(clusters: Cluster[], fallback: StylePack["palette"]): StylePack["palette"] {
  if (!clusters.length) return fallback;
  const dark = clusters.filter((c) => c.lum < 0.08), light = clusters.filter((c) => c.lum > 0.6);
  const darkShare = dark.reduce((n, c) => n + c.share, 0), lightShare = light.reduce((n, c) => n + c.share, 0);
  const tone = darkShare >= lightShare ? dark : light;
  const surface = tone[0]?.hex ?? fallback.surface;
  const alt = tone.find((c) => c.hex !== surface && contrastRatio(c.hex, surface) < 2.2)?.hex ?? fallback.alt;
  const accent = [...clusters].filter((c) => c.share >= 0.01 && c.sat >= 0.35 && c.hex !== surface && contrastRatio(c.hex, surface) >= 2).sort((a, b) => b.sat * Math.sqrt(b.share) - a.sat * Math.sqrt(a.share))[0]?.hex ?? fallback.accent;
  const darkSurface = relativeLuminance(surface) < 0.3;
  const ink = darkSurface ? "#FFFFFF" : (clusters.filter((c) => c.lum < 0.05).sort((a, b) => b.share - a.share)[0]?.hex ?? "#111111");
  return {
    surface, alt, accent, ink: ensureContrast(ink, surface), body: ensureContrast(darkSurface ? "#DCE4EE" : "#333333", surface),
    onAccent: ensureContrast(relativeLuminance(accent) > 0.4 ? "#111111" : "#FFFFFF", accent), photoInk: "#FFFFFF",
    overlay: darkSurface ? surface : (dark[0]?.hex ?? "#111111"),
  };
}

export type IgPost = {
  id: string; caption?: string | null; media_type: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM" | string; media_product_type?: string | null;
  permalink?: string | null; timestamp?: string | null; like_count?: number | null; comments_count?: number | null;
};

const EMOJI = /\p{Extended_Pictographic}/gu;
/** Caption habits: length, hashtags, emoji, mentions, language by letters, share of each media type. */
export function captionStats(posts: IgPost[]) {
  const caps = posts.map((p) => (p.caption ?? "").trim());
  const n = Math.max(1, caps.length);
  const tags = new Map<string, number>();
  let tagCount = 0, emoji = 0, mentions = 0, lv = 0, ru = 0, en = 0;
  for (const c of caps) {
    for (const t of c.match(/#[\p{L}\p{N}_]+/gu) ?? []) { tagCount++; tags.set(t.toLowerCase(), (tags.get(t.toLowerCase()) ?? 0) + 1); }
    emoji += (c.match(EMOJI) ?? []).length;
    if (/@[\w.]+/u.test(c)) mentions++;
    if (/[ĀāČčĒēĢģĪīĶķĻļŅņŠšŪūŽž]/u.test(c)) lv++; else if (/[А-Яа-яЁё]/u.test(c)) ru++; else if (/[A-Za-z]{3}/u.test(c)) en++;
  }
  const lengths = caps.map((c) => c.replace(/#[\p{L}\p{N}_]+/gu, "").trim().length).sort((a, b) => a - b);
  const types: Record<string, number> = {};
  for (const p of posts) { const k = p.media_product_type === "REELS" ? "REELS" : p.media_type; types[k] = (types[k] ?? 0) + 1; }
  return {
    posts: posts.length, medianChars: lengths[Math.floor(lengths.length / 2)] ?? 0, p90Chars: lengths[Math.floor(lengths.length * 0.9)] ?? 0,
    hashtagsPerPost: +(tagCount / n).toFixed(1), emojiPerPost: +(emoji / n).toFixed(1), mentionShare: +(mentions / n).toFixed(2),
    language: (lv >= ru && lv >= en ? "lv" : ru >= en ? "ru" : "en") as "lv" | "ru" | "en", languages: { lv, ru, en },
    topHashtags: [...tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([t]) => t), types,
  };
}
export type CaptionStats = ReturnType<typeof captionStats>;

/** Best posts: likes + 3 × comments (comments weigh more), top `n`. */
export function bestPosts(posts: IgPost[], n = 6) {
  return [...posts].map((p) => ({ id: p.id, permalink: p.permalink ?? null, type: p.media_product_type === "REELS" ? "REELS" : p.media_type, likes: p.like_count ?? 0, comments: p.comments_count ?? 0, score: (p.like_count ?? 0) + 3 * (p.comments_count ?? 0), caption: (p.caption ?? "").slice(0, 160) }))
    .sort((a, b) => b.score - a.score).slice(0, n);
}

/** No AI: palette from the pixels, caption habits from the statistics; layouts and video stay as in the current pack. */
export function ruleBasedPack(current: StylePack, clusters: Cluster[], stats: CaptionStats): StylePack {
  const palette = paletteRoles(clusters, current.palette);
  const next = deepMerge(current, {
    label: `Стиль по Instagram (без ИИ, ${stats.posts} постов)`, provisional: false, palette,
    video: { plaque: { dark: palette.surface, accent: palette.accent }, subtitles: { accent: palette.accent } },
    voice: { caption: { maxChars: Math.max(120, Math.min(2200, Math.round((stats.p90Chars || 300) / 50) * 50)), hashtags: Math.min(30, Math.round(stats.hashtagsPerPost)), emoji: stats.emojiPerPost < 0.5 ? "0" : `до ${Math.ceil(stats.emojiPerPost)}` } },
  });
  return StylePackSchema.parse(next);
}

/** What the model returns: the pack without its bookkeeping fields + the explanation for the owner. */
export const LearnedPackSchema = StylePackSchema.omit({ version: true, label: true, provisional: true });
export const StyleLearnOutput = z.object({
  pack: LearnedPackSchema,
  /** 3–6 sentences in Russian: what the brand's Instagram looks and sounds like. */
  summary: z.string().min(40).max(1500),
  /** Which of the best posts (by number in facts.best) performed and what they have in common. */
  bestCommon: z.string().max(800),
  best: z.array(z.object({ n: z.number().int().min(1).max(40), why: z.string().max(200) })).max(8).default([]),
});
export type StyleLearnOutput = z.infer<typeof StyleLearnOutput>;

export type LearnedVersion = {
  v: number; at: string; source: "ai" | "rules"; posts: number; label: string; pack: StylePack; summary: string; bestCommon: string;
  best: ReturnType<typeof bestPosts>; clusters: Cluster[]; stats: CaptionStats; aiRunId?: string | null;
};
/**
 * `applied`: the learned version in force as the base of the style pack (a new version is applied automatically; the owner may
 * pick another or `null` = the code default). The owner's own edits are stored separately (`kit_assets.stylePack`) and win.
 */
export type StyleLearnState = { status: "idle" | "running" | "done" | "failed"; error?: string | null; startedAt?: string | null; finishedAt?: string | null; versions: LearnedVersion[]; applied?: number | null };
export const MAX_LEARNED_VERSIONS = 5;

export function learnStateOf(kitAssets: unknown): StyleLearnState {
  const s = (kitAssets as { styleLearned?: StyleLearnState } | null)?.styleLearned;
  return s && Array.isArray(s.versions) ? s : { status: "idle", versions: [] };
}

/** Adds a version (newest first, at most 5). */
export function withVersion(state: StyleLearnState, v: Omit<LearnedVersion, "v">): StyleLearnState {
  const n = (state.versions[0]?.v ?? 0) + 1;
  return { ...state, status: "done", error: null, finishedAt: v.at, applied: state.applied === null ? null : n, versions: [{ ...v, v: n }, ...state.versions].slice(0, MAX_LEARNED_VERSIONS) };
}

/** The learned pack in force: the applied version (default: the newest), none when the owner chose the code default. */
export function appliedLearned(state: StyleLearnState): LearnedVersion | null {
  if (state.applied === null) return null;
  return (state.applied !== undefined ? state.versions.find((v) => v.v === state.applied) : undefined) ?? state.versions[0] ?? null;
}
