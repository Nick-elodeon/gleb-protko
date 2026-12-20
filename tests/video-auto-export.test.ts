/**
 * Owner 12.12: «можно просто после сохранения сразу выгружать видео актуальной версии?» — every saved version gets its MP4 by itself,
 * a newer save supersedes an older render, «Скачать» is only the current version's file (or the progress of making it), a keep-whole
 * video has no 90 s blocker, «не привязано к посту» is one «Создать пост Reels» button.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { autoExportStep, downloadView, packRemarks, type AutoExportIn } from "@/lib/video-editor/auto-export";
import { buildManualPack, REEL_MAX_SECONDS } from "@/lib/video-editor/manual-pack";

const base: AutoExportIn = { canWrite: true, savedVersion: 7, exportedVersion: 6, dirty: false, saving: false, hold: false, running: null, failed: null, stopped: null };

describe("autoExportStep", () => {
  it("a save → the render of THAT version is queued", () => {
    expect(autoExportStep(base)).toEqual({ kind: "start", version: 7 });
    expect(autoExportStep({ ...base, exportedVersion: null, savedVersion: 1 })).toEqual({ kind: "start", version: 1 });
  });
  it("nothing when the file is current, for a viewer, while editing/saving or while the source/sound/plaques load", () => {
    expect(autoExportStep({ ...base, exportedVersion: 7 }).kind).toBe("none");
    expect(autoExportStep({ ...base, canWrite: false }).kind).toBe("none");
    // owner 21.12: a save never starts a render by itself, only the export button does
    expect(autoExportStep({ ...base, manualOnly: true }).kind).toBe("none");
    expect(autoExportStep({ ...base, manualOnly: true, savedVersion: 8, running: { version: 7 } })).toEqual({ kind: "cancel", version: 7 });
    expect(autoExportStep({ ...base, dirty: true }).kind).toBe("none");
    expect(autoExportStep({ ...base, saving: true }).kind).toBe("none");
    expect(autoExportStep({ ...base, hold: true }).kind).toBe("none");
  });
  it("a newer save supersedes the running render of an older version", () => {
    expect(autoExportStep({ ...base, savedVersion: 8, running: { version: 7 } })).toEqual({ kind: "cancel", version: 7 });
    // even while the person keeps editing: the v7 file would be outdated at birth
    expect(autoExportStep({ ...base, savedVersion: 8, dirty: true, running: { version: 7 } })).toEqual({ kind: "cancel", version: 7 });
    expect(autoExportStep({ ...base, running: { version: 7 } }).kind).toBe("none");
    expect(autoExportStep({ ...base, running: { version: null } }).kind).toBe("none");
  });
  it("a failed or stopped render is not restarted in a loop; the next saved version starts again", () => {
    expect(autoExportStep({ ...base, failed: 7 }).kind).toBe("none");
    expect(autoExportStep({ ...base, stopped: 7 }).kind).toBe("none");
    expect(autoExportStep({ ...base, failed: 7, savedVersion: 8 })).toEqual({ kind: "start", version: 8 });
  });
  it("redesign 13.12: opening the editor never renders by itself; a version saved here does", () => {
    // opened on v7 without a file: nothing starts (the person presses «Выгрузить видео»)
    expect(autoExportStep({ ...base, openedVersion: 7 }).kind).toBe("none");
    // a save in this session (v8) is rendered by itself, as the owner wanted
    expect(autoExportStep({ ...base, openedVersion: 7, savedVersion: 8 })).toEqual({ kind: "start", version: 8 });
    // the old rule when the caller does not say which version was opened
    expect(autoExportStep({ ...base, running: null })).toEqual({ kind: "start", version: 7 });
  });
});

describe("downloadView: only the current version's file is offered as current", () => {
  it("current file", () => expect(downloadView({ savedVersion: 7, fileVersion: 7, running: null })).toEqual({ kind: "current", version: 7 }));
  it("while the current version renders: progress, the old file only as «previous»", () => {
    expect(downloadView({ savedVersion: 7, fileVersion: 6, running: { version: 7, progress: 0.454 } })).toEqual({ kind: "making", version: 7, pct: 45, previous: 6 });
    expect(downloadView({ savedVersion: 7, fileVersion: null, running: { version: null, progress: 0 } })).toEqual({ kind: "making", version: 7, pct: 0, previous: null });
  });
  it("an older file without a render is «previous», never current", () => {
    expect(downloadView({ savedVersion: 7, fileVersion: 6, running: null })).toEqual({ kind: "previous", version: 6, current: 7 });
    expect(downloadView({ savedVersion: 7, fileVersion: null, running: null })).toEqual({ kind: "none" });
  });
});

describe("manual pack remarks", () => {
  const pk = {
    project: { id: "p", title: "Reel", currentVersion: 7, exportedVersion: 6, durationSec: 259, exportedAt: new Date() },
    frameFormat: "reel" as const, outputSeconds: 259,
    asset: { id: "a", storageKey: "vid/x.mp4", bytes: 5_000_000, width: 1080, height: 1920, durationSec: 259 },
    post: null,
  };
  it("no «выгрузите заново» instruction; the stale file is marked as not current", () => {
    const p = buildManualPack(pk);
    expect(p.warnings.map((w) => w.text).join(" ")).not.toMatch(/выгрузите|нажмите/iu);
    expect(p.video).toMatchObject({ version: 6, current: false });
    expect(buildManualPack({ ...pk, project: { ...pk.project, exportedVersion: 7 } }).video).toMatchObject({ version: 7, current: true });
  });
  it("keep-whole: the length is a neutral note, not a remark", () => {
    const whole = buildManualPack({ ...pk, keepWhole: true });
    expect(whole.warnings.map((w) => w.code)).not.toContain("too_long");
    expect(whole.notes.map((n) => n.code)).toEqual(["long_whole"]);
    const cut = buildManualPack(pk);
    expect(cut.warnings.map((w) => w.code)).toContain("too_long");
    expect(cut.notes).toEqual([]);
    expect(buildManualPack({ ...pk, keepWhole: true, outputSeconds: REEL_MAX_SECONDS }).notes).toEqual([]);
  });
  it("the editor shows the file state and «no post» its own way (progress, a button), not as remarks", () => {
    const codes = packRemarks(buildManualPack(pk).warnings).map((w) => w.code);
    expect(codes).not.toContain("stale_export"); expect(codes).not.toContain("no_post"); expect(codes).toContain("too_long");
  });
});

describe("the editor wiring", () => {
  const DIR = "src/app/(app)/content/video/[id]";
  const pub = readFileSync(`${DIR}/panel-publish.tsx`, "utf8");
  const editor = readFileSync(`${DIR}/editor.tsx`, "utf8");
  it("the export panel is always mounted and follows autoExportStep (start = render of the saved version, cancel = supersede)", () => {
    expect(editor).toContain('TABS.filter((x) => visited.has(x.id) || x.id === "publish")');
    expect(pub).toContain("const step = autoExportStep({");
    expect(pub).toContain('if (step.kind === "cancel") { superseded.current = true; abort.current?.abort(); return; }');
    expect(pub).toContain("void runLatest.current(intent, true)");
  });
  it("«Скачать» links only the current version; an older file is «Предыдущая версия»; no «Соберите заново» text", () => {
    expect(pub).toMatch(/view\.kind === "current" && exp && exp\.version === view\.version/u);
    expect(pub).toContain('data-testid="download-previous"');
    expect(pub).not.toContain("content.videoPublish.soberiteZanovo");
    expect(pub).not.toContain("content.videoPublish.rolikUstarel");
    expect(pub).not.toContain("Пакет ещё не готов — см. замечания выше.");
    expect(pub).toContain('t("montage.autoExport.packMaking"');
  });
  it("no post → one «Создать пост Reels» button through the same link code", () => {
    expect(pub).toMatch(/onClick=\{\(\) => void doLink\(\{ create: true \}\)\} data-testid="pack-create-post"/u);
  });
  it("texts on ru and lv", () => {
    const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
    const lv = JSON.parse(readFileSync("src/messages/lv/montage.json", "utf8")) as Record<string, string>;
    for (const k of Object.keys(ru).filter((k) => k.startsWith("montage.autoExport.") || k.startsWith("montage.pack."))) expect(lv[k], k).toBeTruthy();
    expect(ru["montage.autoExport.making"]).toBe("Готовлю видео версии {v} · {pct} %");
  });
});
