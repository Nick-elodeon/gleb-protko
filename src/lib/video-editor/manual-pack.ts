/**
 * «Ручной пакет» for the publication queue (Instagram Reels and the channels without an API): the exported video, the caption,
 * the hashtags and the steps, in one object that the queue (package E) and the page can show or copy. Pure.
 */
import { mediaUrl } from "@/lib/files/media-url";
import { t } from "@/i18n";

export type PackInput = {
  project: { id: string; title: string; currentVersion: number; exportedVersion: number | null; durationSec: number | null; exportedAt: Date | null };
  frameFormat: "reel" | "square" | "portrait" | "source" | null;
  asset: { id: string; storageKey: string; bytes: number; width: number | null; height: number | null; durationSec: number | null } | null;
  post: { id: string; format: string; status: string; caption: string; hashtags: string[]; language: string } | null;
  /** Seconds of the video after the cuts. */
  outputSeconds: number | null;
  /** «не резать» (`doc.keepWhole`): the length is the person's choice, never a remark against it */
  keepWhole?: boolean;
};
export type PackWarning = { code: "no_export" | "stale_export" | "too_long" | "not_vertical" | "no_post" | "no_caption" | "post_locked"; text: string };
/** A neutral fact, not a problem (a keep-whole video longer than a usual Reel). */
export type PackNote = { code: "long_whole"; text: string };
export type ManualPack = {
  ready: boolean;
  title: string;
  /** `version`: the version the file was made from; `current` = it is the project's current version (else it is the previous one) */
  video: { assetId: string; fileName: string; url: string; bytes: number; width: number | null; height: number | null; seconds: number | null; version: number | null; current: boolean } | null;
  caption: string;
  hashtags: string[];
  /** Caption and hashtags as they are pasted into Instagram. */
  copyText: string;
  steps: string[];
  warnings: PackWarning[];
  notes: PackNote[];
};

export const REEL_MAX_SECONDS = 90;
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "video";

export function buildManualPack(i: PackInput): ManualPack {
  const w: PackWarning[] = [];
  const notes: PackNote[] = [];
  // the editor renders every saved version by itself (owner 12.12): these say what is going on, never «выгрузите заново»
  if (!i.asset) w.push({ code: "no_export", text: t("montage.pack.noExport") });
  else if (i.project.exportedVersion !== i.project.currentVersion) w.push({ code: "stale_export", text: t("montage.pack.staleExport", { cur: i.project.currentVersion, exp: i.project.exportedVersion ?? "?" }) });
  if (i.outputSeconds != null && i.outputSeconds > REEL_MAX_SECONDS) {
    if (i.keepWhole) notes.push({ code: "long_whole", text: t("montage.pack.wholeNote", { s: Math.round(i.outputSeconds) }) });
    else w.push({ code: "too_long", text: t("montage.pack.tooLong", { s: Math.round(i.outputSeconds), max: REEL_MAX_SECONDS }) });
  }
  if (i.frameFormat && i.frameFormat !== "reel") w.push({ code: "not_vertical", text: "Кадр не 9:16: при публикации Reels панель приведёт видео к 1080×1920, края могут обрезаться." });
  if (!i.post) w.push({ code: "no_post", text: t("montage.pack.noPost") });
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
    version: i.project.exportedVersion, current: i.project.exportedVersion === i.project.currentVersion,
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
    notes,
  };
}
