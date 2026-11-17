/**
 * «Ручной пакет» for the publication queue (Instagram Reels and the channels without an API): the exported video, the caption,
 * the hashtags and the steps, in one object that the queue (package E) and the page can show or copy. Pure.
 */
import { mediaUrl } from "@/lib/files/media-url";

export type PackInput = {
  project: { id: string; title: string; currentVersion: number; exportedVersion: number | null; durationSec: number | null; exportedAt: Date | null };
  frameFormat: "reel" | "square" | "portrait" | "source" | null;
  asset: { id: string; storageKey: string; bytes: number; width: number | null; height: number | null; durationSec: number | null } | null;
  post: { id: string; format: string; status: string; caption: string; hashtags: string[]; language: string } | null;
  /** Seconds of the video after the cuts. */
  outputSeconds: number | null;
};
export type PackWarning = { code: "no_export" | "stale_export" | "too_long" | "not_vertical" | "no_post" | "no_caption" | "post_locked"; text: string };
export type ManualPack = {
  ready: boolean;
  title: string;
  video: { assetId: string; fileName: string; url: string; bytes: number; width: number | null; height: number | null; seconds: number | null } | null;
  caption: string;
  hashtags: string[];
  /** Caption and hashtags as they are pasted into Instagram. */
  copyText: string;
  steps: string[];
  warnings: PackWarning[];
};

export const REEL_MAX_SECONDS = 90;
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "video";

export function buildManualPack(i: PackInput): ManualPack {
  const w: PackWarning[] = [];
  if (!i.asset) w.push({ code: "no_export", text: "Видео ещё не выгружено: нажмите «Экспорт» в редакторе." });
  else if (i.project.exportedVersion !== i.project.currentVersion) w.push({ code: "stale_export", text: `Выгрузка сделана из версии ${i.project.exportedVersion ?? "?"}, сейчас версия ${i.project.currentVersion}: выгрузите видео заново.` });
  if (i.outputSeconds != null && i.outputSeconds > REEL_MAX_SECONDS) w.push({ code: "too_long", text: `Ролик ${Math.round(i.outputSeconds)} с, для Reels лучше до ${REEL_MAX_SECONDS} с.` });
  if (i.frameFormat && i.frameFormat !== "reel") w.push({ code: "not_vertical", text: "Кадр не 9:16: при публикации Reels панель приведёт видео к 1080×1920, края могут обрезаться." });
  if (!i.post) w.push({ code: "no_post", text: "Видео не привязано к посту Reels: подпись и хэштеги добавьте в пост." });
  else {
    if (!i.post.caption.trim()) w.push({ code: "no_caption", text: "У поста нет подписи." });
    if (["scheduled", "publishing", "published"].includes(i.post.status)) w.push({ code: "post_locked", text: "Пост уже запланирован или опубликован: новое видео в него не попадёт." });
  }
  const caption = i.post?.caption.trim() ?? "";
  const hashtags = i.post?.hashtags ?? [];
  const copyText = [caption, hashtags.join(" ")].filter(Boolean).join("\n\n");
  const video = i.asset ? {
    assetId: i.asset.id, fileName: `${slug(i.project.title)}-v${i.project.exportedVersion ?? i.project.currentVersion}.mp4`,
    url: mediaUrl({ id: i.asset.id, key: i.asset.storageKey }, "original"), bytes: i.asset.bytes, width: i.asset.width, height: i.asset.height, seconds: i.asset.durationSec,
  } : null;
  const blocking = new Set<PackWarning["code"]>(["no_export", "stale_export", "post_locked"]);
  return {
    ready: !w.some((x) => blocking.has(x.code)), title: i.project.title, video, caption, hashtags, copyText,
    steps: [
      "Скачайте видео.",
      "Откройте Instagram → «+» → Reels и выберите файл.",
      "Вставьте подпись и хэштеги (кнопка «Скопировать подпись»).",
      "Проверьте обложку и отметки, опубликуйте и вернитесь в панель: отметьте пост как опубликованный.",
    ],
    warnings: w,
  };
}
