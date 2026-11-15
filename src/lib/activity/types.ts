/**
 * Shared shapes of the «Активность» / «Файлы» blocks (contract 1B → 1A, 1D). Client-safe: no server imports.
 *
 *   GET /api/entities/:type/:id/activity?filter=&cursor=  → ActivityPage
 *   GET /api/entities/:type/:id/attachments?tag=           → { items: AttachmentDTO[], tags: TagCount[], preset: string[] }
 */

export type ActivityFilter = "all" | "comments" | "changes" | "files" | "client" | "auto";

export type ActivityActor = {
  kind: "user" | "system" | "agent" | "automation" | "integration" | "client" | "client_link";
  id: string | null;
  name: string;
};

export type AttachmentDTO = {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  kind: "image" | "video" | "audio" | "document" | "other";
  tag: string | null;
  label: string | null;
  /** `/api/attachments/<id>` (inline for jpeg/png/webp, download otherwise). */
  url: string;
  /** Preview (images only, 320 px JPEG) or null → show a type icon. */
  thumbUrl: string | null;
  /** Where the file came from: a comment, a checklist item or the «Файлы» block itself. */
  origin: "files" | "comment" | "checklist";
  commentId: string | null;
  checklistItemId: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  canDelete: boolean;
  /** Показан клиенту на странице заказа `/o/<token>` (wave 4A; только заказ и КП). */
  clientVisible?: boolean;
};

export type FieldChange = { field: string; label: string; from: string; to: string };

type Base = { id: string; at: string; actor: ActivityActor };

export type CommentItem = Base & {
  kind: "comment";
  parentId: string | null;
  /** Empty when deleted («Комментарий удалён»). */
  body: string;
  deleted: boolean;
  editedAt: string | null;
  mentions: { id: string; name: string }[];
  refs: { type: string; id: string; label: string; title: string; href: string }[];
  seenBy: { id: string; name: string }[];
  /** The current user pressed «✓ Видел». */
  seenByMe: boolean;
  mine: boolean;
  attachments: AttachmentDTO[];
  /** Replies (one level), oldest first. Only on top-level comments. */
  replies: CommentItem[];
  canEdit: boolean;
  canDelete: boolean;
};

export type ChangeItem = Base & {
  kind: "change";
  action: string;
  /** Human sentence: «изменил(а) «Сумма»», «создал(а) задачу». */
  summary: string;
  changes: FieldChange[];
  /** Changes by the same person within 5 minutes are folded into one item: how many audit rows it holds. */
  folded: number;
};

/** A series of files by one person within 5 minutes is one item: `attachment` (newest) + `more` (older ones). */
export type AttachmentItem = Base & { kind: "attachment"; attachment: AttachmentDTO; more?: AttachmentDTO[] };

export type ClientMessageItem = Base & {
  kind: "client_message";
  text: string;
  channel: string;
  direction: "in" | "out";
  conversationId: string;
  href: string;
};

export type AutoItem = Base & { kind: "automation" | "ai"; text: string; href?: string | null };

export type ActivityItem = CommentItem | ChangeItem | AttachmentItem | ClientMessageItem | AutoItem;

export type ActivityPage = {
  /** Newest first. */
  items: ActivityItem[];
  /** Pass as `cursor` to load older items; null at the end. */
  nextCursor: string | null;
  /** Which filter chips have anything (the «ИИ и автоматика» chip is hidden while `auto` is 0). */
  has: { comments: boolean; changes: boolean; files: boolean; client: boolean; auto: boolean };
  /** Can the current user comment here. */
  canComment: boolean;
};

export type TagCount = { tag: string; count: number };

export type Watcher = { id: string; name: string; reason: string; muted: boolean };
export type WatchState = { watching: boolean; muted: boolean; watchers: Watcher[] };

/** Tag presets by entity type (SPEC §2.3). */
export const TAG_PRESETS: Record<string, string[]> = {
  order: ["Замер", "Ткань", "До", "После", "Акт", "Документ"],
  deal: ["Замер", "Ткань", "Документ"],
  quote: ["Документ"],
  booking: ["Справка", "Документ"],
  contact: ["Справка", "Документ"],
  task: ["Фото", "Документ"],
  payment: ["Чек"],
  post: ["Исходник"],
};

export function tagPreset(type: string, preset?: string): string[] {
  if (preset && TAG_PRESETS[preset]) return TAG_PRESETS[preset];
  return TAG_PRESETS[type] ?? ["Фото", "Документ"];
}

export const COMMENT_EDIT_MS = 15 * 60 * 1000;
export const FEED_PAGE = 50;
export const FOLD_MS = 5 * 60 * 1000;
