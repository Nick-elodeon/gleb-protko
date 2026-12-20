import type { Fmt } from "@/lib/content/d/pure";
import { cardPostTitle } from "@/lib/content/post-title";
import { intlLocale, t } from "@/i18n";
import type { StatusTone } from "@/components/ui/status-pill";
import type { LibrarySort } from "@/lib/content/d/library-status";

export type Item = {
  id: string; business: "polar" | "homestory"; format: Fmt; status: string; shown: string; brief: string; caption: string; language: string; preset: string | null;
  hasOutput: boolean; deletable: boolean; progress: number | null; at: string; updatedAt: string; tagIds: string[]; favorite: boolean; thumb: string | null;
  assetCount: number; ideaTitle: string | null; insights: { views: number; reach: number; saves: number; shares: number } | null;
  archived: boolean;
  /** Reels: poster frame, length, the montage project and the MP4 to download (owner 13.12). */
  video: { poster: string; durationSec: number | null; projectId: string | null; download: string | null } | null;
};

/** «0:42» */
export const clipLength = (sec: number | null | undefined) => (sec && sec > 0 ? `${Math.floor(sec / 60)}:${String(Math.round(sec % 60) % 60).padStart(2, "0")}` : "");
export type Tag = { id: string; business: "polar" | "homestory"; name: string; color: string | null; n: number };
export type Best = { id: string; business: "polar" | "homestory"; format: Fmt; brief: string; caption: string; score: number | null; reason: string; thumbAssetId: string | null };
export type Resp = { items: Item[]; total: number; counts: Record<string, number>; headline?: import("@/lib/content/counts").ContentCounts; tags: Tag[] };
export type Layout = "grid" | "list";
export type { LibrarySort };

export const PAGE = 48;
export const LAYOUT_KEY = "gp-library-layout";

export const bizName = (b: string) => (b === "homestory" ? "HomeStory" : "Polar");

/** Название поста везде одно (post-title.ts, как на странице поста и в «Очереди»): тема без «Тема:» / «Крючок (…):», иначе первая строка подписи. */
/**
 * The card's name — round 4: the human title (post-title.ts) with the plan idea's title first; a free request typed in a hurry
 * («карусель про сауну зимой 5 слайдов») is never the name: then «Карусель · 12 дек» (the request stays under the name).
 */
export const titleOf = (x: { caption: string; brief: string; ideaTitle?: string | null; format?: string; at?: string }) =>
  (cardPostTitle({ ideaTitle: x.ideaTitle, brief: x.brief, caption: x.caption }) || (x.format ? `${formatLabel(x.format as Fmt)}${x.at ? ` · ${shortDay(x.at)}` : ""}` : "") || t("content.libraryView.bezNazvaniya")).slice(0, 90);
const shortDay = (iso: string) => new Intl.DateTimeFormat(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "short" }).format(new Date(iso)).replace(/\.$/u, "");

/** Подпись статуса карточки (то, что показывает последняя доставка, а не только статус поста). */
export function statusLabel(s: string): string {
  switch (s) {
    case "draft": return t("content.libraryView.stDraft");
    case "generating": return t("content.libraryView.stGenerating");
    case "ready": return t("content.libraryView.stReady");
    case "pending_approval": return t("content.libraryView.stPending");
    case "approved": return t("content.libraryView.stApproved");
    case "scheduled": return t("content.libraryView.stScheduled");
    case "publishing": return t("content.libraryView.stPublishing");
    case "published": return t("content.libraryView.stPublished");
    case "published_partial": return t("content.libraryView.stPartial");
    case "uncertain": return t("content.libraryView.stUncertain");
    case "failed": return t("content.libraryView.stFailed");
    case "creation_failed": return t("content.libraryView.stCreationFailed");
    case "rejected": return t("content.libraryView.stRejected");
    default: return t("content.libraryView.stAttention");
  }
}
export const statusTone = (s: string): StatusTone => (["failed", "creation_failed"].includes(s) ? "problem" : ["uncertain", "published_partial", "pending_approval", "ready"].includes(s) ? "waiting" : ["published", "approved"].includes(s) ? "done" : ["generating", "scheduled", "publishing"].includes(s) ? "progress" : s === "rejected" ? "muted" : "neutral");

export function formatLabel(f: Fmt): string {
  return f === "story" ? t("content.libraryView.fmtStory") : f === "post" ? t("content.libraryView.fmtPost") : f === "carousel" ? t("content.libraryView.fmtCarousel") : t("content.libraryView.fmtReel");
}

/** Адрес библиотеки с текущими фильтрами: его же карточка получает как `returnTo`, чтобы «Назад» вернул на те же фильтры. */
export function libraryUrl(f: { q: string; status: string; format: string; fav: boolean; tag: string; sort: LibrarySort; archived?: boolean }): string {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.status) p.set("status", f.status);
  if (f.format) p.set("format", f.format);
  if (f.fav) p.set("fav", "1");
  if (f.tag) p.set("tag", f.tag);
  if (f.sort !== "new") p.set("sort", f.sort);
  if (f.archived) p.set("archived", "1");
  const s = p.toString();
  return `/content/library${s ? `?${s}` : ""}`;
}

/** Library «Видео» (owner 09.12): video posts by where they are — drafts (in work, waiting, with a problem), approved (to go out), published. */
export type ReelGroupKey = "draft" | "approved" | "published";
const REEL_APPROVED = new Set(["approved", "scheduled", "publishing"]);
const REEL_PUBLISHED = new Set(["published", "published_partial", "uncertain"]);
export const reelGroupOf = (shown: string): ReelGroupKey => (REEL_PUBLISHED.has(shown) ? "published" : REEL_APPROVED.has(shown) ? "approved" : "draft");
export function reelGroups<T extends { shown: string }>(items: readonly T[]): { key: ReelGroupKey; title: string; items: T[] }[] {
  const order: ReelGroupKey[] = ["draft", "approved", "published"];
  const title: Record<ReelGroupKey, string> = { draft: t("content.wp4.lib.reelDrafts"), approved: t("content.wp4.lib.reelApproved"), published: t("content.wp4.lib.reelPublished") };
  return order.map((key) => ({ key, title: title[key], items: items.filter((i) => reelGroupOf(i.shown) === key) })).filter((g) => g.items.length > 0);
}

/** The line of a finished job: names what was made (not «карусель» for a video). */
export function settledText(format: Fmt, outcome: "ready" | "failed" | "stopped"): string {
  const what = formatLabel(format);
  return outcome === "ready" ? t("content.wp4.lib.jobReady", { what }) : outcome === "failed" ? t("content.wp4.lib.jobFailed", { what }) : t("content.wp4.lib.jobStopped", { what });
}
