/**
 * «Новый ролик» (WP-1, 09.12): one flow, main video + b-roll → ONE server montage; only the MAIN video's speech is recognised, on the
 * server (lead P0: the browser hung 15+ min on a locked laptop); the state survives a reload; links from Студия carry the CAPTION language.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  NEW_VIDEO_LIMITS, captionLangFromLink, speechLangFromLink, fileProblem, fitsEditor, keepMain, montageOrder, montageProblems, pickMain, readNewVideo, saveNewVideo,
  serverPercent, uploadPercent, type NewItem,
} from "@/lib/video-editor/new-video";
import { FROM_MATERIALS, jobSig, mainClipRule, mainFirst, mainSegments, montageClipGate, openFromMaterialsJob } from "@/lib/video-editor/from-materials";
import { mainEngines, recogniseMainOnServer, type MainSpeechDeps } from "@/lib/video-editor/main-speech";

const file = (key: string, duration: number, bytes = 50e6): NewItem => ({ key, kind: "file", name: `${key}.mov`, bytes, duration });
const mat = (key: string, duration: number): NewItem => ({ key, kind: "material", materialId: `m-${key}`, assetId: `a-${key}`, name: key, bytes: 9e8, duration, business: "polar" });

describe("main video and b-roll", () => {
  it("the longest is the main one by default; a kept pick survives adding more; main goes first", () => {
    const xs = [file("a", 12), mat("b", 95), file("c", 30)];
    expect(pickMain(xs)).toBe("b");
    expect(keepMain(xs, "c")).toBe("c");
    expect(keepMain(xs, "gone")).toBe("b");
    expect(montageOrder(xs, "c").map((x) => x.key)).toEqual(["c", "a", "b"]);
  });
  it("main + 8 b-roll fits (the old 3-file limit is gone); 11 videos or 31 min together do not", () => {
    const nine = [file("main", 60), ...Array.from({ length: 8 }, (_, i) => file(`b${i}`, 120))];
    expect(montageProblems(nine)).toEqual([]);
    expect(montageProblems([...nine, file("x", 10), file("y", 10)]).map((p) => p.code)).toContain("too_many");
    expect(montageProblems([file("a", 600), file("b", 600), file("c", 601)]).map((p) => p.code)).toEqual(expect.arrayContaining(["too_long", "total_long"]));
    expect(FROM_MATERIALS.maxClips).toBe(NEW_VIDEO_LIMITS.maxItems);
    expect(FROM_MATERIALS.maxTotalSec).toBe(NEW_VIDEO_LIMITS.maxTotalSec);
  });
  it("files: not a video / empty / over 2 GB are said by name; a 1.5 GB .MOV is fine; «Только титры» only within the editor's limits", () => {
    expect(fileProblem({ name: "a.pdf", type: "application/pdf", size: 10 })?.code).toBe("not_video");
    expect(fileProblem({ name: "IMG_1.MOV", type: "", size: 1.5 * 1024 ** 3 })).toBeNull();
    expect(fileProblem({ name: "b.mp4", type: "video/mp4", size: 3 * 1024 ** 3 })?.code).toBe("too_big");
    expect(fitsEditor({ bytes: 200e6, duration: 170 })).toBe(true);
    // owner 12.12: an edited reel opens whole up to 10 min (4:19 was refused)
    expect(fitsEditor({ bytes: 200e6, duration: 400 })).toBe(true);
    expect(fitsEditor({ bytes: 200e6, duration: 601 })).toBe(false);
    expect(fitsEditor({ bytes: 400e6, duration: 60 })).toBe(false);
  });
});

describe("progress: phase + %", () => {
  it("server steps map onto one growing percent; «n/m» inside a step counts", () => {
    const seq = [serverPercent("prepare"), serverPercent("speech", "основное видео"), serverPercent("choose"), serverPercent("render", "1/4"), serverPercent("render", "3/4"), serverPercent("save")];
    for (let i = 1; i < seq.length; i++) expect(seq[i]).toBeGreaterThanOrEqual(seq[i - 1]);
    expect(serverPercent("render", "3/4")).toBeGreaterThan(serverPercent("render", "1/4"));
    expect(serverPercent("save")).toBeLessThan(100);
  });
  it("uploads count bytes over all files", () => {
    expect(uploadPercent([100, 300], 0, 50)).toBe(13);
    expect(uploadPercent([100, 300], 1, 0)).toBe(25);
    expect(uploadPercent([100, 300], 1, 100)).toBe(100);
  });
});

describe("survives a reload", () => {
  it("items, main, text, style (also «no style»), job id round-trip through sessionStorage", () => {
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    saveNewVideo(st, { business: "polar", items: [file("a", 10), mat("b", 40)], main: "b", brief: "Ledus vanna", styleId: null, jobId: "j1" });
    // one saved slot per business (8dd5941)
    const r = readNewVideo(st, "polar")!;
    expect(r.items.map((x) => x.key)).toEqual(["a", "b"]);
    expect(r).toMatchObject({ business: "polar", main: "b", brief: "Ledus vanna", styleId: null, jobId: "j1" });
    for (const k of [...m.keys()]) if (k.startsWith("gp-video-new:v1")) m.set(k, "{broken");
    expect(readNewVideo(st, "polar")).toBeNull();
    expect(readNewVideo(st)).toBeNull();
  });
  it("a Студия link: `lang` is the post's language = the CAPTIONS, never the speech (P1-2)", () => {
    expect(captionLangFromLink({ lang: "lv" })).toBe("lv");
    expect(captionLangFromLink({ lang: "lv", capLang: "ru" })).toBe("ru");
    expect(captionLangFromLink({ lang: "de" })).toBeUndefined();
    const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
    expect(start).toContain("captions: pre.capLang");
    expect(start).toContain("scrollIntoView");
    expect(start).toContain('"/api/video/from-materials?open=1"');
  });
});

describe("server build: the main video", () => {
  it("main first; every spoken piece from it; the director is told so", () => {
    expect(mainFirst(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
    expect(mainFirst(["a", "b"], "x")).toEqual(["a", "b"]);
    expect(mainSegments([{ clip: 0, start: 1, end: 5 }, { clip: 2, start: 0, end: 3 }], 0)).toEqual([{ clip: 0, start: 1, end: 5 }]);
    expect(mainClipRule(0, 4)).toMatch(/ОСНОВНОЕ.*только подсъёмы/su);
  });
  it("a clip's sound is read only when it is listened to (owner 13.12: every clip within the build's limit); the engines are the server's, not the browser's", () => {
    const src = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(src).toContain("if (info.hasAudio && listens)");
    expect(src).toContain("recogniseMainOnServer(");
    const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
    expect(start).not.toMatch(/transcribeLocal|client\/asr/u);
    expect(start).toContain("mainId: ordered[0].materialId");
    // Polar privacy as decided by the owner (3cc234a): the same consent as before, nothing new
    expect(start).toContain("aiConsent: true, speechConsent: true");
  });
  it("engines: Polar never gets the cloud (owner's flag off); HomeStory gets it only within the sound size the cloud takes", () => {
    expect(mainEngines({ business: "polar", seconds: 60, cloudProvider: "elevenlabs", gemini: true, whisper: true, cloudAllowed: false })).toEqual(["whisper"]);
    expect(mainEngines({ business: "homestory", seconds: 60, cloudProvider: null, gemini: true, whisper: true, cloudAllowed: true })).toEqual(["gemini", "whisper"]);
    // owner 12.12 (a whole 4:19 reel): Gemini takes a long recording in pieces; the one-shot cloud call only ≤ maxSpeechSeconds
    expect(mainEngines({ business: "homestory", seconds: 400, cloudProvider: null, gemini: true, whisper: true, cloudAllowed: true })).toEqual(["gemini", "whisper"]);
    expect(mainEngines({ business: "homestory", seconds: 400, cloudProvider: "elevenlabs", gemini: true, whisper: true, cloudAllowed: true })).toEqual(["gemini", "whisper"]);
  });
  it("stored words first (nothing runs); else the engines; nothing usable → [] and the build goes on by frames", async () => {
    const pcm = new Float32Array(16_000 * 4);
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(i / 7) * (i > 8000 && i < 56000 ? 0.4 : 0.001);
    const run = vi.fn(async () => ({ words: [{ text: "Labdien", start: 0.6, end: 1.2 }, { text: "visiem!", start: 1.3, end: 2 }], name: "whisper.cpp" }));
    const deps = (stored: MainSpeechDeps["stored"]): MainSpeechDeps => ({ stored, save: vi.fn(async () => undefined), whisper: async () => true, cloudProvider: async () => null, gemini: async () => false, run });
    const a = await recogniseMainOnServer({ pcm, assetId: "a1", materialId: "m1" }, { business: "polar", language: "lv", userId: null }, deps(async () => [{ text: "Sveiki", start: 0.6, end: 1 }]));
    expect(a.via).toBe("stored");
    expect(run).not.toHaveBeenCalled();
    const b = await recogniseMainOnServer({ pcm, assetId: "a1", materialId: "m1" }, { business: "polar", language: "lv", userId: null }, deps(async () => null));
    expect(b.via).toBe("server");
    expect(b.words.map((w) => w.text)).toEqual(["Labdien", "visiem!"]);
    expect((run.mock.calls[0] as unknown[])[0]).toBe("whisper");
    const none = await recogniseMainOnServer({ pcm, assetId: null, materialId: "m1" }, { business: "polar", language: "lv", userId: null }, { ...deps(async () => null), whisper: async () => false });
    expect(none).toEqual({ words: [], via: "none" });
  });
  it("a running build is found again after a reload (`?open=1`)", () => {
    expect(openFromMaterialsJob("nobody")).toBeNull();
  });
});

describe("the browser model is not shown as «loading» for every window", () => {
  it("the vendor's replayed «ready» is the recognition phase, not model-load", () => {
    // WP-2's asr.ts (taken wholesale at integration) carries the same rule as the pure modelLoadEvent()
    const asr = readFileSync("src/lib/video-editor/client/asr.ts", "utf8");
    expect(asr).toContain("if (v.status === 'ready') return { phase: 'transcribe', progress: transcribed };");
    expect(asr).toContain("onModelLoadProgress: v => onProgress(modelLoadEvent(v, done)),");
  });
});

describe("controller fixes 09.12", () => {
  const fm = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
  const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
  it("owner 10.12: frames with people ARE shown to the montage AI (Polar and HomeStory, aiAllowed override); data hard stops stay", () => {
    expect(fm).toContain("const g = montageClipGate(r.m, { describePeopleless, assetClass: r.a.dataClass });");
    expect(fm).toContain("if (framesOk.has(r.m.id)) {");
    expect(fm).toContain("frames: allFramesOk");
    const base = { kind: "video", peopleState: "present", peopleSource: "human", aiAllowed: false, sensitive: false, minorsPossible: false, state: "ready", deletedAt: null } as never as Parameters<typeof montageClipGate>[0] & object;
    const off = { describePeopleless: false, assetClass: "C1" };
    for (const people of [{ peopleState: "present" }, { peopleState: "unknown", peopleSource: null }, { peopleState: "none", peopleSource: null }]) {
      expect(montageClipGate({ ...base, ...people } as typeof base, off)).toEqual({ ok: true });
    }
    expect(montageClipGate({ ...base, minorsPossible: true }, off)).toEqual({ ok: false, reason: "minors" });
    expect(montageClipGate({ ...base, sensitive: true }, off)).toEqual({ ok: false, reason: "sensitive" });
    expect(montageClipGate(base, { describePeopleless: true, assetClass: "C3" })).toEqual({ ok: false, reason: "health_class" });
    expect(montageClipGate({ ...base, state: "hold" } as typeof base, off)).toEqual({ ok: false, reason: "on_hold" });
    expect(montageClipGate({ ...base, deletedAt: new Date() } as typeof base, off)).toEqual({ ok: false, reason: "deleted" });
  });
  it("one build at a time: only the same videos + main follow the running job; the screen asks ?open=1 before uploading", () => {
    expect(jobSig({ materialIds: ["a", "b"], mainId: "b" })).toBe(jobSig({ materialIds: ["b", "a"], mainId: "b" }));
    expect(jobSig({ materialIds: ["a", "b"], mainId: "a" })).not.toBe(jobSig({ materialIds: ["a", "b"], mainId: "b" }));
    expect(fm).toContain("Уже идёт сборка — дождитесь или откройте её.");
    expect(start.indexOf('"/api/video/from-materials?open=1").catch')).toBeLessThan(start.indexOf("uploadFile(f, business"));
  });
  it("disk: limits from the pool before download, b-roll fetched lazily and removed, stale dirs swept; main-speech failure is said", () => {
    expect(fm.indexOf("if (totalSec > FROM_MATERIALS.maxTotalSec)")).toBeLessThan(fm.indexOf("objectToFile(r.a.storageKey, dir)"));
    // 10.12: only the working copy leaves the disk — never the stored original (local storage gave the stored file itself)
    // (10.12 proxies: a cached proxy / the stored file is never dropped, only a download into the build's folder)
    expect(fm).toContain("if (broll) await dropIfCopy(c);");
    expect(fm).toContain("if (c.file && !c.proxied && (await dropWorkingCopy(c.file, dir))) c.file = \"\";");
    expect(fm).toContain("if (!c.file) c.file = await objectToFile(c.storageKey, dir);");
    expect(fm).toContain("await sweepStaleDirs()");
    expect(fm).toContain("Распознать речь не удалось — титров нет: откройте ролик и нажмите «Повторить» во вкладке «Титры».");
  });
  it("links: mode=captions|montage focus the button, speechLang/capLang set the pair; no size limit is said for «Только титры» (it runs on the server when big)", () => {
    expect(speechLangFromLink({ speechLang: "ru" })).toBe("ru");
    expect(speechLangFromLink({})).toBeUndefined();
    // one button «Сделать» gets the focus; «+ Создать → Только титры» starts the line as captions only
    expect(start).toContain("(fromLink.length ? montageBtn.current : input.current)");
    expect(start).toContain('pre?.mode === "captions" ? { whole: true, wholeAt: 0, plaques: false, broll: false } : {}');
    expect(start).not.toContain('data-testid="start-captions-why"');
    expect(start).toContain('if (where === "server") { await captionsOnServer(); return; }');
  });
});

describe("speech language of a post's project (WP-3 review F3)", () => {
  it("seeded from the brand, marked unconfirmed; the post language is the captions language", () => {
    const svc = readFileSync("src/lib/video-editor/service.ts", "utf8");
    const fn = svc.slice(svc.indexOf("export async function ensureProjectForPost"), svc.indexOf("export async function ensureProjectForPost") + 2500);
    expect(fn).toContain("const lang = await brandSpeechLanguage(post.business);");
    expect(fn).toContain("speechLanguageConfirmed: false");
    expect(fn).toContain("captionLanguage: capLang");
    expect(readFileSync("src/app/(app)/content/video/start.tsx", "utf8")).toContain("speechLanguageConfirmed: true");
  });
});
