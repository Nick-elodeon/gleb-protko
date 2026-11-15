/** Contract types of the activity block (1B → 1A, 1D). Signatures fixed by ROADMAP «Контракты». */
export type EntityType = "task" | "order" | "deal" | "contact" | "booking" | "conversation" | "post" | "campaign" | "lab_item" | "payment" | "quote" | "user";

export type EntityActivityProps = {
  type: EntityType; id: string; compact?: boolean; defaultFilter?: "all" | "comments" | "changes" | "files" | "client";
  /** Pinned composer under the feed (default true). Pass false when the card renders its own `<Composer>`. */
  composer?: boolean;
};

export type EntityFilesProps = { type: EntityType; id: string; tags?: string[]; preset?: string; checklistItemId?: string };

export type ComposerProps = {
  type: EntityType; id: string; placeholder?: string;
  /** Reply mode (one level). */
  parentId?: string | null;
  autoFocus?: boolean;
  onPosted?: () => void;
  onCancel?: () => void;
  /** Show 🎤 (only when speech-to-text is configured). */
  stt?: boolean;
};
