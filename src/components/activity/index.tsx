"use client";
/**
 * Activity block — contract of wave 1 (package 1B → 1A, 1D). Signatures fixed (docs/council/ROADMAP.md, «Контракты»).
 *
 *   <EntityActivity type="order" id={id} />            feed + chips + pinned composer (composer={false} to render your own)
 *   <EntityFiles type="order" id={id} preset="order" /> files grid, drop on the whole card, ⌘V, camera, Lightbox
 *   <Composer type="task" id={id} />                    comment box; the feed of the same object refreshes itself
 *
 * Helpers for the phone bottom bar `[Главная] [💬] [📷] [⋯]`: focusComposer({type, id}), openCamera({type, id}).
 */
export type { EntityType, EntityActivityProps, EntityFilesProps, ComposerProps } from "./types";
export { EntityActivity, WatchButton } from "./feed";
export { EntityFiles } from "./files";
export { Composer, MentionInput } from "./composer";
export { Lightbox } from "./lightbox";
export { CameraSlot } from "./camera-slot";
export { focusComposer, openCamera, activityChanged } from "./shared";
