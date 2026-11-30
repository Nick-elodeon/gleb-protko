/**
 * Limits, windows and caption rules of the networks (SOCIAL-ASSIST-PORT F25). Pure functions: the adapters call them in
 * `check()`, the approval card shows them before the decision, the manual package applies them to texts.
 * Numbers are from the Meta documentation of 2026 and SA; re-check before App Review.
 */
import type { DeliveryFormat, LimitIssue, MediaItem, Network, PublishSpec } from "./types";

const MB = 1024 * 1024;
export const LIMITS = {
  /** SA: 20 MB per picture, 120 MB per carousel. */
  imageBytes: 20 * MB,
  carouselBytes: 120 * MB,
  /** Instagram accepts only JPEG up to 8 MB through the API. */
  igImageBytes: 8 * MB,
  igCaption: 2200,
  igHashtags: 30,
  igCarouselMin: 2,
  igCarouselMax: 10,
  igStoryVideoSec: 60,
  igReelMinSec: 3,
  igReelMaxSec: 15 * 60,
  /** Reels file through the API: up to 300 MB. */
  igReelBytes: 300 * MB,
  /** API-published posts per rolling 24 h (a carousel counts as one). */
  igPerDay: 100,
  fbMessage: 5000,
  fbPhotos: 10,
  fbPerDay: 50,
  threadsText: 500,
  threadsCarouselMin: 2,
  threadsCarouselMax: 20,
  threadsPerDay: 250,
  threadsImageBytes: 8 * MB,
  /** A scheduled publication further than this is refused (the plan changes long before). */
  maxScheduleDays: 75,
} as const;

export const PER_DAY: Record<Network, number> = { instagram: LIMITS.igPerDay, facebook: LIMITS.fbPerDay, threads: LIMITS.threadsPerDay };
export const DAY_MS = 86_400_000;

/** Story frames are vertical 9:16 (tolerance for rounding). */
export function isStoryRatio(m: Pick<MediaItem, "width" | "height">): boolean {
  if (!m.width || !m.height) return true; // unknown size: do not block, the network will tell
  const r = m.width / m.height;
  return r >= 0.5 && r <= 0.6;
}
/** Instagram feed picture: 4:5 … 1.91:1. */
export function isFeedRatio(m: Pick<MediaItem, "width" | "height">): boolean {
  if (!m.width || !m.height) return true;
  const r = m.width / m.height;
  return r >= 0.8 - 0.005 && r <= 1.91 + 0.005;
}

/** Normalise hashtags (#word, no spaces, unique, keep order). */
export function cleanTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const w = t.trim().replace(/^#+/, "").replace(/\s+/g, "");
    if (!w || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    out.push(`#${w}`);
  }
  return out;
}

/** Caption plus as many whole hashtags as fit (never a tag cut in half; the caption itself is checked separately). */
function fitTags(caption: string, tags: readonly string[], max: number): string {
  const kept = [...tags];
  const join = () => [caption, kept.join(" ")].filter(Boolean).join("\n\n");
  while (kept.length && join().length > max) kept.pop();
  return join().slice(0, max);
}

/** Final text of the network: caption + hashtags under that network's rules (Threads takes one topic tag). */
export function captionFor(network: Network, caption: string, hashtags: readonly string[], format: DeliveryFormat = "feed"): string {
  if (format === "story") return "";
  const tags = cleanTags(hashtags);
  if (network === "instagram") return fitTags(caption.trim(), tags.slice(0, LIMITS.igHashtags), LIMITS.igCaption);
  if (network === "facebook") return fitTags(caption.trim(), tags.slice(0, 10), LIMITS.fbMessage);
  // Threads: one topic tag counts, the text is short.
  const base = caption.trim();
  const tag = tags[0];
  const text = tag && !base.includes(tag) && base.length + tag.length + 1 <= LIMITS.threadsText ? `${base}\n${tag}` : base;
  return text.slice(0, LIMITS.threadsText);
}

function mediaIssues(network: Network, spec: Pick<PublishSpec, "media" | "format" | "postFormat">): LimitIssue[] {
  const out: LimitIssue[] = [];
  const total = spec.media.reduce((s, m) => s + m.bytes, 0);
  if (!spec.media.length) out.push({ code: "no_media", message: "Нет файлов для публикации." });
  if (total > LIMITS.carouselBytes && spec.postFormat !== "reel") out.push({ code: "too_big", message: "Файлы весят больше 120 МБ вместе." });
  for (const [i, m] of spec.media.entries()) {
    const n = i + 1;
    if (m.kind === "image" && m.bytes > LIMITS.imageBytes) out.push({ code: "image_big", message: `Картинка ${n} больше 20 МБ.` });
    if (network === "instagram" && m.kind === "image") {
      if (!/jpe?g/i.test(m.mime)) out.push({ code: "ig_jpeg", message: `Картинка ${n}: Instagram принимает только JPEG.` });
      if (m.bytes > LIMITS.igImageBytes) out.push({ code: "ig_8mb", message: `Картинка ${n} больше 8 МБ для Instagram.` });
      if (spec.format === "feed" && !isFeedRatio(m)) out.push({ code: "ig_ratio", message: `Картинка ${n}: для ленты Instagram нужны пропорции от 4:5 до 1,91:1.` });
    }
    if (network === "threads" && m.kind === "image" && m.bytes > LIMITS.threadsImageBytes) out.push({ code: "threads_8mb", message: `Картинка ${n} больше 8 МБ для Threads.` });
    if (spec.format === "story" && m.kind === "image" && !isStoryRatio(m)) out.push({ code: "story_ratio", message: `Кадр ${n} не вертикальный 9:16: для сторис нужны кадры 9:16.` });
    if (spec.format === "story" && m.kind === "video" && (m.durationSec ?? 0) > LIMITS.igStoryVideoSec) out.push({ code: "story_long", message: `Видео ${n} длиннее 60 секунд.` });
  }
  return out;
}

/** A masked value ("[PHONE_1]") left in the text by the AI must never be published. */
const MASK_TOKEN = /\[(?:EMAIL|PHONE|IBAN|CARD|ADDR|HANDLE|PERSON)_\d+\]/u;
function maskIssues(spec: PublishSpec): LimitIssue[] {
  return MASK_TOKEN.test(spec.caption) ? [{ code: "mask_token", message: "В подписи осталась заглушка вроде [PHONE_1]: впишите настоящий телефон или адрес." }] : [];
}

export function checkInstagram(spec: PublishSpec): LimitIssue[] {
  const out = [...mediaIssues("instagram", spec), ...maskIssues(spec)];
  if (spec.format === "feed") {
    if (spec.caption.trim().length > LIMITS.igCaption) out.push({ code: "ig_caption", message: `Подпись длиннее ${LIMITS.igCaption} знаков.` });
    if (spec.postFormat === "carousel" && spec.media.length < LIMITS.igCarouselMin && spec.media.length > 0) out.push({ code: "ig_carousel_min", message: "В карусели нужно минимум 2 кадра." });
    if (spec.postFormat === "carousel" && spec.media.length > LIMITS.igCarouselMax) out.push({ code: "ig_carousel_max", message: "В карусели Instagram не больше 10 кадров." });
    if (spec.postFormat === "reel") {
      const v = spec.media[0];
      if (v?.kind !== "video") out.push({ code: "reel_video", message: "Для Reels нужно видео." });
      else {
        if (v.durationSec != null && v.durationSec < LIMITS.igReelMinSec) out.push({ code: "reel_short", message: `Видео короче ${LIMITS.igReelMinSec} секунд: для Reels нужно от ${LIMITS.igReelMinSec} секунд.` });
        if (v.durationSec != null && v.durationSec > LIMITS.igReelMaxSec) out.push({ code: "reel_long", message: `Видео длиннее ${LIMITS.igReelMaxSec / 60} минут: Reels принимает не больше ${LIMITS.igReelMaxSec / 60} минут.` });
        if (v.width && v.height && v.width >= v.height) out.push({ code: "reel_ratio", message: "Видео не вертикальное: для Reels нужен формат 9:16." });
        if (v.bytes > LIMITS.igReelBytes) out.push({ code: "reel_big", message: "Видео больше 300 МБ: Instagram не примет такой файл для Reels." });
      }
    }
  }
  return out;
}
export function checkFacebook(spec: PublishSpec): LimitIssue[] {
  const out = [...mediaIssues("facebook", spec), ...maskIssues(spec)];
  if (spec.format === "feed" && spec.media.filter((m) => m.kind === "image").length > LIMITS.fbPhotos) out.push({ code: "fb_photos", message: "В посте Facebook не больше 10 фото." });
  if (spec.format === "story" && spec.media.some((m) => m.kind === "video")) out.push({ code: "fb_story_video", message: "Видео-сторис Facebook пока выгружаются вручную." });
  return out;
}
export function checkThreads(spec: PublishSpec): LimitIssue[] {
  const out = mediaIssues("threads", spec);
  if (spec.format === "story") out.push({ code: "threads_story", message: "В Threads нет сторис." });
  if (spec.media.length > LIMITS.threadsCarouselMax) out.push({ code: "threads_carousel_max", message: "В Threads не больше 20 кадров." });
  if (captionFor("threads", spec.caption, spec.hashtags).length === 0 && spec.media.length === 0) out.push({ code: "threads_empty", message: "Пустой пост." });
  return out;
}

export const CHECKERS: Record<Network, (s: PublishSpec) => LimitIssue[]> = { instagram: checkInstagram, facebook: checkFacebook, threads: checkThreads };

/**
 * Rolling 24 h window: how many publications were already sent and when the next slot frees up.
 * `sentAt` are `started_at` of published/submitting deliveries of that account.
 */
export function windowState(network: Network, sentAt: readonly Date[], now: Date): { used: number; limit: number; full: boolean; freeAt: Date | null } {
  const limit = PER_DAY[network];
  const live = sentAt.filter((d) => now.getTime() - d.getTime() < DAY_MS).sort((a, b) => a.getTime() - b.getTime());
  const full = live.length >= limit;
  return { used: live.length, limit, full, freeAt: full ? new Date(live[live.length - limit].getTime() + DAY_MS) : null };
}

/** Is the wanted time acceptable? Returns a reason text when not. */
export const PAST_TEXT = "Это время уже прошло. Выберите время позже";
export function scheduleProblem(at: Date, now = new Date()): string | null {
  if (at.getTime() < now.getTime() - 2 * 60_000) return PAST_TEXT;
  if (at.getTime() > now.getTime() + LIMITS.maxScheduleDays * DAY_MS) return `Слишком далеко: можно планировать не дальше чем на ${LIMITS.maxScheduleDays} дней.`;
  return null;
}
