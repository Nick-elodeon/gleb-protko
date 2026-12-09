/**
 * Lead 09.12, live test of «Новый ролик» (Polar, main video + 5 b-roll):
 *  1. the start screen opened the editor on a version without words; the automatic montage then recognised the draft in the BROWSER and
 *     hung at 93 % in a background tab. Root fixes checked here: the build recognises the draft on the server when the main speech was
 *     missed (the project is saved with its words), the start screen opens only the build's final version, and the editor's automatic
 *     paths of a server-made project never run the browser's Whisper (they reload the latest version and wait for the server's words);
 *  2. «Автомонтаж» showed «Стиль бренда» for a stored «Динамичное промо» request: the stored request is split back into own text + style.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { MONTAGE_PRESETS, STYLE_MARKER, composeMontageRequest, initialMontageBrief, splitMontageRequest } from "@/lib/montage/presets";
import { newerServerVersion, obtainSpeechWords, serverWordsOnly, type DeviceResult } from "@/lib/video-editor/speech-source";
import { openWhenFinished } from "@/lib/video-editor/new-video";
import { draftSpeech } from "@/lib/video-editor/from-materials";

const promo = MONTAGE_PRESETS.find((p) => p.id === "promo")!;
const texts = { device: (e: unknown) => `device:${(e as Error).message}`, server: (e: unknown) => `server:${(e as Error).message}` };
const W = [{ text: "Sveiki", start: 0.2, end: 0.6 }, { text: "visiem", start: 0.6, end: 1.1 }];

describe("the stored montage request → own text + style (inverse of composeMontageRequest)", () => {
  it("a preset's text alone is that style with no own text", () => {
    for (const p of MONTAGE_PRESETS) expect(splitMontageRequest(p.request)).toEqual({ brief: "", styleId: p.id });
    expect(splitMontageRequest(`  ${promo.request}\n`)).toEqual({ brief: "", styleId: "promo" });
  });
  it("own text + marker + a preset's text splits into both", () => {
    const own = "Покажи бассейн и сауну, в конце адрес";
    expect(splitMontageRequest(composeMontageRequest(own, "promo"))).toEqual({ brief: own, styleId: "promo" });
    expect(composeMontageRequest(own, "promo")).toContain(STYLE_MARKER);
  });
  it("anything else is own text with no style (never a second style added on top)", () => {
    expect(splitMontageRequest("Просто смонтируй красиво")).toEqual({ brief: "Просто смонтируй красиво", styleId: null });
    const edited = `Текст\n\n${STYLE_MARKER} ${promo.request} и ещё медленнее`;
    expect(splitMontageRequest(edited)).toEqual({ brief: edited, styleId: null });
    expect(splitMontageRequest(`${STYLE_MARKER} ${promo.request}`).styleId).toBeNull();
  });
  it("compose(split(x)) gives x back for every preset and own text", () => {
    for (const p of MONTAGE_PRESETS) for (const own of ["", "Свой текст", "Две строки\nвторая"]) {
      const req = composeMontageRequest(own, p.id);
      const s = splitMontageRequest(req);
      expect(composeMontageRequest(s.brief, s.styleId)).toBe(req);
    }
    for (const x of ["Свободный текст", `A\n\n${STYLE_MARKER} что-то своё`]) { const s = splitMontageRequest(x); expect(composeMontageRequest(s.brief, s.styleId)).toBe(x); }
  });
  it("«Автомонтаж» starts with the stored request's style; without one — what was kept, else the default", () => {
    expect(initialMontageBrief(promo.request, { brief: "старое", styleId: "brand" })).toEqual({ brief: "", styleId: "promo" });
    expect(initialMontageBrief(composeMontageRequest("Мой текст", "promo"), null)).toEqual({ brief: "Мой текст", styleId: "promo" });
    expect(initialMontageBrief("", { brief: "старое", styleId: "expert" })).toEqual({ brief: "старое", styleId: "expert" });
    expect(initialMontageBrief(undefined, { brief: "x", styleId: null })).toEqual({ brief: "x", styleId: null });
    expect(initialMontageBrief(undefined, { styleId: "gone" })).toEqual({ brief: "", styleId: MONTAGE_PRESETS[0].id });
    expect(initialMontageBrief(undefined, null)).toEqual({ brief: "", styleId: MONTAGE_PRESETS[0].id });
  });
  it("the editor uses it, and the whole stored request reaches it (not cut before the style)", () => {
    const hook = readFileSync("src/app/(app)/content/video/[id]/claude-montage.tsx", "utf8");
    expect(hook).toMatch(/initialMontageBrief\(initialRequest, kept\)/);
    expect(hook).not.toMatch(/useState\(initialRequest\?\.trim\(\)/);
    const editor = readFileSync("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
    expect(editor).toMatch(/get\("req"\) \?\? ""\)\)\.slice\(0, 2000\)/);
  });
});

describe("the start screen opens only a finished build", () => {
  const done = { status: "done", result: { url: "/content/video/p?source=a", version: 2 } };
  it("done + its final version is the project's current one → open", () => {
    expect(openWhenFinished(done, 2)).toBe(done.result.url);
    expect(openWhenFinished(done, 3)).toBe(done.result.url);
  });
  it("anything less → keep waiting", () => {
    expect(openWhenFinished(done, 1)).toBeNull();
    expect(openWhenFinished(done, null)).toBeNull();
    expect(openWhenFinished({ status: "running" }, 5)).toBeNull();
    expect(openWhenFinished({ status: "done", result: { url: "/x" } }, 1)).toBeNull();
  });
  it("start.tsx asks the project's current version before router.push", () => {
    const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
    expect(start).toMatch(/openWhenFinished\(st, cur\)/);
    expect(start).not.toMatch(/router\.push\(st\.result\.url\)/);
  });
  it("the build result names its final version and its words (the translation's version when there is one)", () => {
    const src = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(src).toMatch(/version = \(await \(await import\("\.\/translate-captions"\)\)\.translateCaptions/);
    expect(src).toMatch(/costCents, framesSent, version, words: kept\.length/);
    // the main speech missed in the build: the draft's own sound is recognised on the server before the project is saved
    expect(src.indexOf("draftSpeech(out")).toBeGreaterThan(0);
    expect(src.indexOf("draftSpeech(out")).toBeLessThan(src.indexOf("const project = await createProject"));
  });
});

describe("the draft's speech on the server (build fallback)", () => {
  it("no sound / silence → no recognition run, no words", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "gp-draft-"));
    try {
      const silent = path.join(dir, "silent.mp4");
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=64x64:d=3", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "3", "-shortest", "-c:v", "libx264", "-c:a", "aac", silent]);
      const mute = path.join(dir, "mute.mp4");
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=64x64:d=3", "-an", "-c:v", "libx264", mute]);
      const rec = vi.fn(async () => [{ id: 0, text: "x", start: 0, end: 1 }]);
      expect(await draftSpeech(silent, rec)).toEqual([]);
      expect(await draftSpeech(mute, rec)).toEqual([]);
      expect(await draftSpeech(path.join(dir, "missing.mp4"), rec)).toEqual([]);
      expect(rec).not.toHaveBeenCalled();
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30_000);
});

describe("server-made projects: the automatic paths never recognise in the browser", () => {
  it("which projects get their words from the server only", () => {
    expect(serverWordsOnly({ autoMontage: { request: "x" } }, { serverAsset: null })).toBe(true);
    expect(serverWordsOnly({ speechLanguageConfirmed: true }, { serverAsset: "a" })).toBe(true);
    expect(serverWordsOnly({}, { serverAsset: null, serverJob: true })).toBe(true);
    // a file only on this device, no job: the browser path stays
    expect(serverWordsOnly({ speechLanguageConfirmed: true }, { serverAsset: null })).toBe(false);
    expect(serverWordsOnly({}, { serverAsset: "a" })).toBe(false);
  });
  it("reload the latest version: only a newer one is adopted", () => {
    expect(newerServerVersion(2, 1)).toBe(2);
    expect(newerServerVersion(1, 1)).toBeNull();
    expect(newerServerVersion(null, 1)).toBeNull();
  });
  it("without a device step: the server's words with their holes, never the browser", async () => {
    const out = await obtainSpeechWords({ regions: [{ start: 0, end: 5 }], server: async () => ({ words: W }), deviceError: texts.device, serverError: texts.server });
    expect(out.kind).toBe("words");
    if (out.kind === "words") { expect(out.via).toBe("server"); expect(out.unrecognised?.length).toBeGreaterThan(0); }
  });
  it("without a device step: a server failure is said in words (no fallback that could hang a background tab)", async () => {
    const out = await obtainSpeechWords({ regions: [{ start: 0, end: 5 }], server: async () => { throw new Error("down"); }, deviceError: texts.device, serverError: texts.server });
    expect(out).toEqual({ kind: "failed", message: "server:down" });
    const none = await obtainSpeechWords({ regions: [{ start: 0, end: 5 }], deviceError: texts.device, serverError: texts.server });
    expect(none.kind).toBe("failed");
  });
  it("with a device step (projects where no server words can come) the browser still fills holes", async () => {
    const device = vi.fn(async (): Promise<DeviceResult> => ({ words: [{ text: "x", start: 2, end: 4.5 }] }));
    await obtainSpeechWords({ regions: [{ start: 0, end: 5 }], server: async () => ({ words: W }), device, deviceError: texts.device, serverError: texts.server });
    expect(device).toHaveBeenCalledTimes(1);
  });
  it("the editor wires it: onNeedWords and the automatic captions wait for the server, a picked-up job marks the project", () => {
    const editor = readFileSync("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
    expect(editor).toMatch(/const words = serverOnly\.current \? waitServerWords : getWords;/);
    expect(editor).toMatch(/opts\.auto && serverOnly\.current && !opts\.fresh \? await waitServerWords/);
    expect(editor).toMatch(/startCaptionsOnly\(\{ auto: true \}\)/);
    expect(editor).toMatch(/device: opts\.serverOnly \? undefined :/);
    expect(editor).toMatch(/serverOnly\.current = true;\s*\n\s*if \(asrRun\.current\) return;/);
    expect(editor).toMatch(/newerServerVersion\(cur, savedRef\.current\.version\)/);
    const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
    expect(ru["montage.speech.serverWait"]).toBe("Жду распознавание на сервере…");
  });
});
