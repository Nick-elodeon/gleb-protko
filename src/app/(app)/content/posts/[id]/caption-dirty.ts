/**
 * «Текст поста» of a carousel (caption + hashtags) is part of the post's unsaved changes (round 2: an edited caption was not, so
 * «Одобрить и запланировать» approved the old text). Pure, shared by the panel and its tests.
 */
export type CaptionDraft = { caption: string; tags: string } | null;

/** The hashtags as the field shows them: «#a #b». */
export const tagsText = (hashtags: readonly string[]) => hashtags.join(" ");

/** True when the draft differs from what the post has saved. */
export function isCaptionDirty(draft: CaptionDraft, post: { caption: string; hashtags: readonly string[] } | null): boolean {
  if (!draft || !post) return false;
  return draft.caption !== post.caption || draft.tags.trim() !== tagsText(post.hashtags).trim();
}

/** The main button of the carousel's action bar while nothing runs: unsaved slides or caption → save first, never approve. */
export function primaryKind(o: { readOnly: boolean; running: boolean; slidesDirty: boolean; captionDirty: boolean; aiTab: boolean; planned: boolean; canApprove: boolean; pending: boolean }):
  "readonly" | "running" | "save" | "ai" | "zip" | "approve" | "waiting" | "submit" {
  if (o.readOnly) return "readonly";
  if (o.running) return "running";
  if (o.slidesDirty || o.captionDirty) return "save";
  if (o.aiTab) return "ai";
  if (o.planned) return "zip";
  if (o.canApprove) return "approve";
  return o.pending ? "waiting" : "submit";
}
