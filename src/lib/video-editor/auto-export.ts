/**
 * Every saved version gets its MP4 by itself (owner 12.12: «после сохранения сразу выгружать видео актуальной версии, а не ждать
 * каких-то обновлений»). The editor renders in the browser (WebCodecs), so the decision lives here and the panel only follows it:
 * a saved version without its file starts rendering on its own; a newer save cancels the older render; a render that failed or was
 * stopped by the person is not restarted in a loop (one «Повторить» button). Redesign 13.12: opening the editor never starts a render
 * by itself (a hidden action) — only a version saved in this editor session does; on open the person presses «Выгрузить видео».
 * The download link is the current version's file or the progress of making it — never an old file as if it were
 * current. Pure.
 */
import type { PackWarning } from "./manual-pack";

export type AutoExportIn = {
  canWrite: boolean;
  /** the version stored on the server for this editor (what the file must show) */
  savedVersion: number;
  /** the version the stored file was made from (null = no file yet) */
  exportedVersion: number | null;
  /** unsaved edits on screen: the render takes what is on screen, so it waits for the save that turns them into a version */
  dirty: boolean;
  saving: boolean;
  /** the source file, its sound, the plaque layer, the music or a recognition are not ready yet: the render would miss them */
  hold: boolean;
  /** a render in this tab; `version` null = it is still saving its version first */
  running: { version: number | null } | null;
  /** the version whose render failed / was stopped by the person here (not restarted by itself) */
  failed: number | null;
  stopped: number | null;
  /**
   * The version the editor opened with: a version not newer than it was not saved here, so it is never rendered by itself
   * (redesign 13.12: no hidden export on open). Left out (undefined) = the old rule.
   */
  openedVersion?: number | null;
  /**
   * Owner 21.12: the video is made ONCE, when the person is done editing and presses the export button — like CapCut/VEED/Descript —
   * not after every save. true = a save never starts a render (a render already running can still be cancelled by a newer save).
   */
  manualOnly?: boolean;
};
export type AutoExportStep = { kind: "none" } | { kind: "start"; version: number } | { kind: "cancel"; version: number };

const NONE: AutoExportStep = { kind: "none" };

export function autoExportStep(i: AutoExportIn): AutoExportStep {
  if (!i.canWrite) return NONE;
  if (i.running) {
    // a newer version was saved while an older one renders: the older file would be outdated at birth
    if (i.running.version !== null && i.running.version < i.savedVersion) return { kind: "cancel", version: i.running.version };
    return NONE;
  }
  if (i.exportedVersion !== null && i.exportedVersion >= i.savedVersion) return NONE;
  if (i.dirty || i.saving || i.hold) return NONE;
  if (i.failed === i.savedVersion || i.stopped === i.savedVersion) return NONE;
  if (i.manualOnly) return NONE;
  if (i.openedVersion != null && i.savedVersion <= i.openedVersion) return NONE;
  return { kind: "start", version: i.savedVersion };
}

export type DownloadView =
  | { kind: "current"; version: number }
  | { kind: "making"; version: number; pct: number; previous: number | null }
  | { kind: "previous"; version: number; current: number }
  | { kind: "none" };

/**
 * What «Скачать» offers. `fileVersion`: the version of the file at hand (rendered here or stored on the server); `running`: the render
 * of the current version with its progress (0..1).
 */
export function downloadView(i: { savedVersion: number; fileVersion: number | null; running: { version: number | null; progress: number } | null }): DownloadView {
  if (i.fileVersion !== null && i.fileVersion >= i.savedVersion) return { kind: "current", version: i.fileVersion };
  if (i.running) return { kind: "making", version: i.running.version ?? i.savedVersion, pct: Math.max(0, Math.min(100, Math.round(i.running.progress * 100))), previous: i.fileVersion };
  if (i.fileVersion !== null) return { kind: "previous", version: i.fileVersion, current: i.savedVersion };
  return { kind: "none" };
}

/**
 * The pack's remarks the editor shows as text. The file state (no file / older file) is the editor's own progress line, and «no post»
 * is the «Создать пост Reels» button: neither is an instruction to the person.
 */
const SHOWN_ELSEWHERE = new Set<PackWarning["code"]>(["no_export", "stale_export", "no_post"]);
export function packRemarks(warnings: PackWarning[]): PackWarning[] {
  return warnings.filter((w) => !SHOWN_ELSEWHERE.has(w.code));
}
