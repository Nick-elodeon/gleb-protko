/**
 * «Только титры» (owner 08.12, furious): a video uploaded for captions only kept ending in «Не получилось смонтировать — Графика ИИ не
 * запущена: в ролике нет расшифровки речи…». Root fixes checked here:
 *  1. the start screen, the post page and a single pool video offer «Только титры»: a project WITHOUT doc.autoMontage, opened on
 *     «Титры» (`?captions=1`), the words come by themselves (stored server words → this browser → our server), no AI call;
 *  2. an automatic montage that opens without words gets them first, then runs; a silent video asks «Смонтировать без титров» /
 *     «Открыть редактор»; the 4-second «нет расшифровки» error is gone;
 *  3. «Сделать титры» is one click (no detour to «Текст и вырезы»).
 * Pure parts run without a DB; the server part (stored words, server recognition, the project from a pool video) uses the test DB with
 * whisper mocked.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { obtainSpeechWords, serverSpeech, speechPercent, captionsOnlyHref, serverSourceAsset, type DeviceResult } from "@/lib/video-editor/speech-source";
import { resetDb, useTestEnv } from "./setup-db";

const m = vi.hoisted(() => ({ whisper: vi.fn(), pcm: vi.fn(), available: vi.fn() }));
vi.mock("@/lib/video-editor/whisper-local", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/whisper-local")>()), whisperAvailable: () => m.available(), whisperWordsRaw: m.whisper }));
vi.mock("@/lib/video", async (orig) => ({ ...(await orig<typeof import("@/lib/video")>()), speechPcmFromFile: m.pcm }));
vi.mock("@/lib/storage", async (orig) => ({ ...(await orig<typeof import("@/lib/storage")>()), objectToFile: async () => "/tmp/none.mov" }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: vi.fn(async () => "job") }));

const W = [{ text: "Sveiki", start: 0.2, end: 0.6 }, { text: "visiem", start: 0.6, end: 1.1 }];
const texts = { device: (e: unknown) => `device:${(e as Error).message}`, server: (e: unknown) => `server:${(e as Error).message}` };

describe("where the words come from (one order for every entry point)", () => {
  it("stored server words first: the browser never recognises", async () => {
    const device = vi.fn(async (): Promise<DeviceResult> => ({ words: [] }));
    const out = await obtainSpeechWords({ stored: async () => ({ words: W }), device, server: async () => ({ words: null }), deviceError: texts.device, serverError: texts.server });
    expect(out).toEqual({ kind: "words", words: W, via: "stored" });
    expect(device).not.toHaveBeenCalled();
  });
  it("none stored and no server step → this browser; its words are used", async () => {
    const out = await obtainSpeechWords({ stored: async () => ({ words: null }), device: async () => ({ words: W }), deviceError: texts.device, serverError: texts.server });
    expect(out).toMatchObject({ kind: "words", via: "device" });
  });
  it("no stored words → our server (by quality); the browser is not asked (08.12: the server's engines are better than the browser's)", async () => {
    const steps: string[] = [];
    const device = vi.fn(async (): Promise<DeviceResult> => ({ error: new Error("WEBGPU_REQUIRED: none") }));
    const out = await obtainSpeechWords({ stored: async () => null, device, server: async () => ({ words: W }), deviceError: texts.device, serverError: texts.server, onStep: (s) => steps.push(s) });
    expect(out).toMatchObject({ kind: "words", via: "server" });
    expect(steps).toEqual(["stored", "server"]);
    expect(device).not.toHaveBeenCalled();
  });
  it("a recording without speech is «silent» (plain words for the person), never a montage error", async () => {
    expect(await obtainSpeechWords({ noAudio: true, device: async () => ({ words: W }), deviceError: texts.device, serverError: texts.server })).toEqual({ kind: "silent" });
    expect(await obtainSpeechWords({ device: async () => ({ words: [] }), deviceError: texts.device, serverError: texts.server })).toEqual({ kind: "silent" });
    expect(await obtainSpeechWords({ stored: async () => ({ silent: true }), device: async () => ({ words: W }), deviceError: texts.device, serverError: texts.server })).toEqual({ kind: "silent" });
    expect(await obtainSpeechWords({ device: async () => ({ error: new Error("x") }), server: async () => ({ silent: true }), deviceError: texts.device, serverError: texts.server })).toEqual({ kind: "silent" });
  });
  it("nothing could recognise: a concrete next step; a stop is not an error", async () => {
    expect(await obtainSpeechWords({ device: async () => ({ error: new Error("model") }), deviceError: texts.device, serverError: texts.server })).toEqual({ kind: "failed", message: "device:model" });
    expect(await obtainSpeechWords({ device: async () => ({ error: new Error("model") }), server: async () => { throw new Error("503"); }, deviceError: texts.device, serverError: texts.server })).toEqual({ kind: "failed", message: "device:model server:503" });
    expect(await obtainSpeechWords({ device: async () => ({ error: new Error("x"), aborted: true }), server: async () => { throw new Error("503"); }, deviceError: texts.device, serverError: texts.server })).toEqual({ kind: "stopped" });
  });
  it("the server step starts the recognition and asks until the words are there; a reported failure throws", async () => {
    const states = [{ words: null, running: true }, { words: W }];
    const out = await serverSpeech({ start: async () => ({ words: null, running: true }), state: async () => states.shift()!, sleep: async () => undefined });
    expect(out).toEqual({ words: W });
    await expect(serverSpeech({ start: async () => ({ words: null, running: true }), state: async () => ({ words: null, error: "Сервер не смог" }), sleep: async () => undefined })).rejects.toThrow("Сервер не смог");
    let t = 0;
    await expect(serverSpeech({ start: async () => ({ words: null, running: true }), state: async () => ({ words: null, running: true }), sleep: async () => { t += 60_000; }, now: () => t, maxMs: 120_000 })).rejects.toThrow("SERVER_SPEECH_TIMEOUT");
  });
  it("«Распознаю речь… N%»: one percent from 1 to 99 across download, loading and the recognition", () => {
    const seq = [
      speechPercent({ step: "device", phase: "decode", elapsedSec: 0, durationSec: 30 }),
      speechPercent({ step: "device", phase: "download", progress: 0.5, elapsedSec: 3, durationSec: 30 }),
      speechPercent({ step: "device", phase: "model-load", progress: 0.5, elapsedSec: 1, durationSec: 30 }),
      speechPercent({ step: "device", phase: "transcribe", elapsedSec: 5, durationSec: 30 }),
      speechPercent({ step: "device", phase: "transcribe", elapsedSec: 500, durationSec: 30 }),
    ];
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);
    expect(Math.max(...seq)).toBeLessThan(100);
    expect(speechPercent({ step: "server", elapsedSec: 10_000, durationSec: 30 })).toBeLessThan(100);
  });
  it("the address of «Только титры» and the server copy of the source", () => {
    expect(captionsOnlyHref("/content/video/x")).toBe("/content/video/x?captions=1");
    expect(captionsOnlyHref("/content/video/x?source=y")).toBe("/content/video/x?source=y&captions=1");
    const id = "00000000-0000-4000-8000-0000000000aa";
    expect(serverSourceAsset(`/api/pool/${id}/original`, null)).toBe(id);
    expect(serverSourceAsset(null, id)).toBe(id);
    expect(serverSourceAsset("/api/files/x.mp4", undefined)).toBeNull();
  });
});

describe("the screens: «Только титры» everywhere a single video enters; no montage error without words", () => {
  const DIR = "src/app/(app)/content/video/[id]";
  const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
  const editor = readFileSync(`${DIR}/editor.tsx`, "utf8");
  const cm = readFileSync(`${DIR}/claude-montage.tsx`, "utf8");
  const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
  it("start screen: a captions-only request («только титры» / taps) goes to «Только титры»; the main video's project gets NO autoMontage and opens with ?captions=1", () => {
    // owner 12.12: ONE button «Сделать»; the text decides (lib/video-editor/intent.ts)
    expect(start).toContain('data-testid="start-create"');
    expect(start).toContain('if (intent.captionsOnly) { await openMain("captions"); return; }');
    const fn = start.slice(start.indexOf("async function openMain"), start.indexOf("const running ="));
    expect(fn).not.toContain("autoMontage");
    expect(fn).toContain('mode === "captions" ? captionsOnlyHref(');
    // a video from Материалы keeps the picked pair too (P0-4: it used to lose «Язык титров»)
    expect(fn).toContain("captionsOnlyHref(r.url, pair)");
    expect(ru["montage.intent.make"]).toBe("Сделать");
    expect(ru["montage.intent.why.captionsOnly"]).toContain("Только титры");
  });
  it("the editor: ?captions=1 opens «Титры», gets the words by itself and builds captions — no AI call, no autoMontage", () => {
    expect(editor).toMatch(/captionsOnly \? "captions"/);
    expect(editor).toMatch(/const \[captionsOnly\] = useState\(\(\) => !autoClaude &&/);
    const fn = editor.slice(editor.indexOf("const startCaptionsOnly"), editor.indexOf("useEffect(", editor.indexOf("const startCaptionsOnly")));
    // owner 08.12: the speech in «Язык видео», the captions in «Язык титров» (translated right after when they differ)
    expect(fn).toContain("getWords(pair.speech, { fresh: opts.fresh, captions: pair.captions })");
    expect(fn).not.toMatch(/claude|\/plan|\/edl|broll|zoom/iu);
    expect(ru["montage.capOnly.ready"]).toBe("Титры готовы");
    expect(ru["montage.speech.running"]).toBe("Распознаю речь… {pct}%");
  });
  it("auto-montage without words: the words come first, the 4-second «нет расшифровки» error is gone; silent → «Смонтировать без титров»", () => {
    expect(cm).not.toContain("montage.auto.noWords");
    expect(cm).not.toMatch(/setTimeout\([^)]*4000/);
    expect(cm).not.toContain("Сначала нужна расшифровка речи");
    expect(cm).toMatch(/wordsAsked\.current = "asking";\s*void needWords\(\)/);
    expect(cm).toContain('data-testid="no-speech-run"');
    expect(readFileSync(`${DIR}/auto-run.tsx`, "utf8")).toContain('data-testid="auto-no-speech-run"');
    expect(ru["montage.auto.noWords"]).toBeUndefined();
    expect(ru["montage.speech.runWithout"]).toBe("Смонтировать без титров");
  });
  it("«Сделать титры» is one click everywhere; no copy sends people to «Текст и вырезы» for the words", () => {
    expect(editor).toContain("onMake={() => void startCaptionsOnly()}");
    // 09.12: one «Сделать титры» per screen — the duplicate under «Комплекты монтажа» is a pointer now
    expect(readFileSync(`${DIR}/panel-captions.tsx`, "utf8")).not.toContain("onClick={ed.makeCaptions}");
    expect(readFileSync(`${DIR}/panel-edl.tsx`, "utf8")).toContain("onClick={ed.makeCaptions}");
    for (const f of [`${DIR}/panel-captions.tsx`, `${DIR}/claude-montage.tsx`]) expect(readFileSync(f, "utf8"), f).not.toMatch(/расшифровк[аи][^"]*Текст и вырезы|когда будет текст ролика \(вкладка/u);
    const content = JSON.parse(readFileSync("src/messages/ru/content.json", "utf8")) as Record<string, string>;
    expect(content["content.panelEdl.knopkaZarabotaetKogdaBudet"]).not.toContain("Текст и вырезы");
  });
  it("other entry points: the post page and a single pool video offer «Только титры» beside the AI montage", () => {
    expect(readFileSync("src/app/(app)/content/posts/[id]/editor.tsx", "utf8")).toContain("router.push(captionsOnlyHref(String(j.url)))");
    // a video from Материалы: the same «Новый ролик» flow (start.tsx), «Только титры» for its main video
    expect(start).toContain("fromAsset: mainItem.assetId, language: pair.speech, captionsOnly: true");
  });
});

describe("server: stored words, whisper.cpp on our server, a captions project from a pool video (DB)", () => {
  let dbm: typeof import("@/lib/db");
  let sp: typeof import("@/lib/video-editor/project-speech");
  let svc: typeof import("@/lib/video-editor/service");
  type Session = import("@/lib/auth").Session;
  const owner = { userId: "00000000-0000-4000-8000-0000000000a1", role: "owner", name: "o", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} } as unknown as Session;
  const hsOnly = { ...owner, role: "manager", job: "manager", businesses: ["homestory"], userId: "00000000-0000-4000-8000-0000000000a4" } as unknown as Session;
  beforeAll(async () => {
    useTestEnv();
    dbm = await import("@/lib/db");
    sp = await import("@/lib/video-editor/project-speech");
    svc = await import("@/lib/video-editor/service");
  });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    m.available.mockResolvedValue(true);
    m.pcm.mockResolvedValue(new Float32Array(32_000));
    m.whisper.mockResolvedValue({ words: W, language: "lv" });
  });
  async function poolVideo(business: "polar" | "homestory" | null = "polar", o: { bytes?: number; durationSec?: number } = {}) {
    const { db, schema } = dbm;
    // the stored file exists (a captions-only project checks it: a lost original is a 410, owner 12.12)
    const fs = await import("node:fs");
    fs.mkdirSync("/tmp/polar-test-storage/pool/x", { recursive: true }); fs.writeFileSync("/tmp/polar-test-storage/pool/x/clip.mov", Buffer.alloc(1024, 1));
    const [a] = await db().insert(schema.assets).values({ kind: "video", storageKey: "pool/x/clip.mov", mime: "video/quicktime", originalName: "clip.mov", bytes: o.bytes ?? 20_000_000, durationSec: o.durationSec ?? 24 } as never).returning();
    await db().insert(schema.materialItems).values({ kind: "video", assetId: a.id, business } as never);
    return a.id as string;
  }
  it("a single pool video → a captions project: no autoMontage, no AI plan, the source kept; the editor link opens it", async () => {
    const asset = await poolVideo("polar");
    const r = await svc.createCaptionsProjectFromAsset(owner, { business: "polar", assetId: asset, language: "lv" });
    expect(r.url).toBe(`/content/video/${r.id}?source=${asset}`);
    const v = await svc.getVersion(owner, r.id, 1);
    const d = v.doc as Record<string, unknown>;
    expect(d.autoMontage).toBeUndefined();
    expect(d.claude).toBeUndefined();
    expect(d.words).toEqual([]);
    expect(d.sourceAssetId).toBe(asset);
    expect(d.speechLanguage).toBe("lv");
  });
  it("«Титры» on a pool card sends no language: the brand's first language is used; a 71 s clip fits (limit 180 s)", async () => {
    const asset = await poolVideo("homestory", { durationSec: 71 });
    const r = await svc.createCaptionsProjectFromAsset(owner, { business: "homestory", assetId: asset });
    const d = (await svc.getVersion(owner, r.id, 1)).doc as Record<string, unknown>;
    const { getBrand } = await import("@/lib/posts");
    const first = (await getBrand("homestory")).defaultLanguages[0];
    expect(d.speechLanguage).toBe(first === "lv" || first === "en" ? first : "ru");
    expect(d.autoMontage).toBeUndefined();
  });
  it("lead 09.12: the project takes the business of its video, never the screen's default; «Общее» takes the one asked for", async () => {
    const hs = await poolVideo("homestory");
    const r = await svc.createCaptionsProjectFromAsset(owner, { business: "polar", assetId: hs, language: "lv" });
    const [row] = await dbm.db().select().from(dbm.schema.videoProjects).where(eq(dbm.schema.videoProjects.id, r.id));
    expect(row.business).toBe("homestory");
    const common = await poolVideo(null);
    const c = await svc.createCaptionsProjectFromAsset(owner, { business: "polar", assetId: common, language: "lv" });
    const [crow] = await dbm.db().select().from(dbm.schema.videoProjects).where(eq(dbm.schema.videoProjects.id, c.id));
    expect(crow.business).toBe("polar");
  });
  it("a video of a business the person has no access to, or one too long for the editor, is refused", async () => {
    const asset = await poolVideo("polar");
    await expect(svc.createCaptionsProjectFromAsset(hsOnly, { business: "homestory", assetId: asset, language: "lv" })).rejects.toMatchObject({ status: 404 });
    // owner 12.12: an edited reel opens whole up to 10 min; past it — refused
    const long = await poolVideo("polar", { durationSec: 601 });
    await expect(svc.createCaptionsProjectFromAsset(owner, { business: "polar", assetId: long, language: "lv" })).rejects.toMatchObject({ status: 413 });
  });
  it("stored words of the source come at once; none → the server recognises (Polar too: the sound stays on our server) and stores them", async () => {
    const asset = await poolVideo("polar");
    const p = await svc.createCaptionsProjectFromAsset(owner, { business: "polar", assetId: asset, language: "lv" });
    expect(await sp.storedProjectSpeech(owner, p.id, asset, "lv")).toEqual({ words: null });
    expect(await sp.recogniseProjectSpeech(owner, p.id, asset, "lv")).toEqual({ words: null, running: true });
    await vi.waitFor(async () => expect(await sp.storedProjectSpeech(owner, p.id, asset, "lv")).toEqual({ words: W }));
    expect(m.whisper).toHaveBeenCalledTimes(1);
    // the second time: stored, no second recognition
    expect(await sp.recogniseProjectSpeech(owner, p.id, asset, "lv")).toEqual({ words: W });
    expect(m.whisper).toHaveBeenCalledTimes(1);
    const rows = await dbm.db().select().from(dbm.schema.assetSpeech).where(eq(dbm.schema.assetSpeech.assetId, asset));
    expect(rows).toHaveLength(1);
  });
  it("a video without sound is «silent»; whisper missing on the server is a clear 503", async () => {
    const asset = await poolVideo("polar");
    const p = await svc.createCaptionsProjectFromAsset(owner, { business: "polar", assetId: asset, language: "ru" });
    m.pcm.mockResolvedValue(null);
    await sp.recogniseProjectSpeech(owner, p.id, asset, "ru");
    await vi.waitFor(async () => expect(await sp.storedProjectSpeech(owner, p.id, asset, "ru")).toEqual({ silent: true }));
    m.available.mockResolvedValue(false);
    await expect(sp.recogniseProjectSpeech(owner, p.id, asset, "lv")).rejects.toMatchObject({ status: 503 });
  });
  it("a person of another business cannot read or start it", async () => {
    const asset = await poolVideo("polar");
    const p = await svc.createCaptionsProjectFromAsset(owner, { business: "polar", assetId: asset, language: "lv" });
    await expect(sp.storedProjectSpeech(hsOnly, p.id, asset, "lv")).rejects.toMatchObject({ status: 404 });
    await expect(sp.recogniseProjectSpeech(hsOnly, p.id, asset, "lv")).rejects.toMatchObject({ status: 404 });
  });
});
