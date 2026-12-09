/**
 * «Назад» from the montage editor (P0-5, 09.12): the editor always went to the montage start page, also when the person came from the
 * Library «Видео» or from a post — a surprise jump. Now: the screen the link came from (`?returnTo=`, the panel's return pattern, only
 * paths inside the panel), else the post the project belongs to, else the Library «Видео» where the drafts are. The label says where.
 */
import { t } from "@/i18n";
import { returnLabel, safeReturnTo } from "@/lib/ui/return-to";

export const LIBRARY_VIDEO = "/content/library?format=reel";

function labelOf(path: string): string {
  const p = path.split("?")[0];
  if (p.startsWith("/content/posts/")) return t("montage.editor.wp2.backPost");
  if (p === "/content/video") return t("montage.editor.wp2.backStart");
  if (p.startsWith("/content/library")) return t("montage.editor.wp2.backLibrary");
  if (p.startsWith("/content/pool")) return t("montage.editor.wp2.backPool");
  return returnLabel(path);
}

export function editorBack(returnTo: string | null | undefined, postId: string | null | undefined): { href: string; label: string } {
  const back = safeReturnTo(returnTo);
  // the editor itself is never a way back (a reload keeps `returnTo`, a loop would trap the person)
  if (back && !/^\/content\/video\/[^/?]+/u.test(back)) return { href: back, label: labelOf(back) };
  if (postId) return { href: `/content/posts/${postId}`, label: t("montage.editor.wp2.backPost") };
  return { href: LIBRARY_VIDEO, label: t("montage.editor.wp2.backLibrary") };
}
