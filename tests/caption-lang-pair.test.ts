/**
 * Owner 08.12 (angry that basics fail): «открываю монтаж, видео загружено, ДО титров выбираю язык ОРИГИНАЛА (мой 71 с HomeStory — русский)
 * и язык ТИТРОВ (латышский) — речь распознаётся на своём языке, а титры сразу переводятся». Root cause: HomeStory's default speech language
 * is LV, so a Russian video was recognised as Latvian (garbage, «ka varu» ×100). Checked here:
 *  1. the pair: per-business memory, defaults (captions = speech), the editor's pick, the API form (old callers without captionLanguage work);
 *  2. the server job recognises in «Язык видео» (every engine gets it) and translates iff «Язык титров» differs — in the same job, saved as a
 *     version (original words in `raw`, captionLanguage = the captions), a failed translation keeps the recognised captions and says so;
 *  3. Polar rules unchanged: never a cloud engine without MONTAGE_CLOUD_ASR_POLAR=1;
 *  4. the screens: two switches right before «Сделать титры» on the start screen and in the editor's «Титры».
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ZodError } from "zod";
import { encodeWav } from "@/lib/montage/cloud-asr";
import { autoStartsCaptions, defaultPair, editorPair, needsTranslation } from "@/lib/video-editor/caption-langs";
import { parseSpeechForm, translationTarget } from "@/lib/video-editor/speech-engines";
import { captionsOnlyHref, obtainSpeechWords } from "@/lib/video-editor/speech-source";
import { resetDb, useTestEnv } from "./setup-db";

const m = vi.hoisted(() => ({ whisper: vi.fn(), available: vi.fn(), segments: vi.fn(), ask: vi.fn() }));
vi.mock("@/lib/video-editor/whisper-local", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/whisper-local")>()), whisperAvailable: () => m.available(), whisperWordsRaw: m.whisper, withWhisperSlot: (_p: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/video-editor/montage-asr", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/montage-asr")>()), transcribeSegments: (...a: unknown[]) => m.segments(...a) }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: vi.fn(async () => "job") }));
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), askJson: (...a: unknown[]) => m.ask(...a) }));

const RATE = 16_000;
function clip(seconds = 20, spans = [[1, 9], [10, 17]]): Float32Array {
  const w = new Float32Array(seconds * RATE);
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  for (let i = 0; i < w.length; i++) { const t = i / RATE; w[i] = spans.some(([a, b]) => t > a && t < b) ? rnd() * 0.5 : rnd() * 0.0005; }
  return w;
}
const RU = "Привет, сегодня я покажу, как мы шьём шторы на заказ. Каждую ткань мы выбираем вместе с клиентом и привозим сами.";
const RU2 = "Приходите в наш салон в Риге и посмотрите ткани сами. Консультация бесплатная, записывайтесь уже сегодня.";
const LV_LINE = "Šodien mēs šujam aizkarus pēc pasūtījuma un piegādājam tos paši.";
/** the AI translates every numbered line into Latvian */
const latvian = (c: { messages: { content: string }[] }) => {
  const n = (c.messages[0].content.match(/^\d+\. /gmu) ?? []).length;
  return { text: JSON.stringify({ lines: Array.from({ length: n }, () => LV_LINE) }), stopReason: "end_turn", costCents: 0, aiRunId: null, model: "m" };
};
const wavFile = () => new Blob([new Uint8Array(encodeWav(clip(1, [])))], { type: "audio/wav" });

describe("the pair of languages (pure)", () => {
  it("defaults: the last pair of the business, else the brand language for both (captions = speech)", () => {
    expect(defaultPair(null, "lv")).toEqual({ speech: "lv", captions: "lv" });
    expect(defaultPair({ speech: "ru" }, "lv")).toEqual({ speech: "ru", captions: "ru" });
    expect(defaultPair({ speech: "ru", captions: "lv" }, "lv")).toEqual({ speech: "ru", captions: "lv" });
    expect(defaultPair({ speech: "de" as never, captions: "xx" as never }, "en")).toEqual({ speech: "en", captions: "en" });
    expect(needsTranslation({ speech: "ru", captions: "lv" })).toBe(true);
    expect(needsTranslation({ speech: "ru", captions: "ru" })).toBe(false);
  });
  it("editor: the link's pair, else the PROJECT's speech language (a remembered pair never beats it), else the last pick", () => {
    // review 08.12: a project with speechLanguage RU and a remembered LV pair → RU (the remembered pair would repeat the bug)
    expect(editorPair({ stored: { speech: "lv", captions: "lv" }, docSpeech: "ru", hasWords: false })).toEqual({ speech: "ru", captions: "ru" });
    expect(editorPair({ stored: { speech: "ru", captions: "lv" }, docSpeech: "ru", hasWords: false })).toEqual({ speech: "ru", captions: "lv" });
    expect(editorPair({ stored: { speech: "lv", captions: "lv" }, urlSpeech: "ru", urlCaptions: "lv", docSpeech: "lv", hasWords: false })).toEqual({ speech: "ru", captions: "lv" });
    expect(editorPair({ stored: { speech: "ru", captions: "en" }, hasWords: false })).toEqual({ speech: "ru", captions: "en" });
    expect(editorPair({ stored: { speech: "lv", captions: "lv" }, docSpeech: "ru", docCaptions: "lv", hasWords: true })).toEqual({ speech: "ru", captions: "lv" });
    expect(editorPair({ stored: null, hasWords: false })).toEqual({ speech: "ru", captions: "ru" });
  });
  it("only a link with BOTH languages starts the recognition by itself (post page, pool card, «Ролик из видео» do not)", () => {
    expect(captionsOnlyHref("/content/video/x", { speech: "ru", captions: "lv" })).toBe("/content/video/x?captions=1&speechLang=ru&capLang=lv");
    expect(autoStartsCaptions("?captions=1&speechLang=ru&capLang=lv")).toBe(true);
    expect(autoStartsCaptions(new URL(`https://x${captionsOnlyHref("/content/video/x?source=a")}`).search)).toBe(false);
    expect(autoStartsCaptions("?captions=1&capLang=lv")).toBe(false);
    expect(autoStartsCaptions("?captions=1&speechLang=de&capLang=lv")).toBe(false);
  });
  it("the page stopped waiting while the server job runs: «running», never the browser path (no second writer)", async () => {
    const device = vi.fn(async () => ({ words: [{ text: "x", start: 0, end: 1 }] }));
    const out = await obtainSpeechWords({ server: async () => { throw new Error("SERVER_SPEECH_TIMEOUT"); }, device, deviceError: () => "d", serverError: () => "s" });
    expect(out).toEqual({ kind: "running" });
    expect(device).not.toHaveBeenCalled();
  });
  it("translation iff the languages differ", () => {
    expect(translationTarget("ru", "lv")).toBe("lv");
    expect(translationTarget("ru", "ru")).toBeNull();
    expect(translationTarget("ru")).toBeNull();
  });
  it("API form: language required, captionLanguage optional and validated, old callers without it still work", () => {
    const f = (o: Record<string, string>, audio = true) => { const fd = new FormData(); if (audio) fd.append("audio", wavFile(), "s.wav"); for (const [k, v] of Object.entries(o)) fd.append(k, v); return fd; };
    expect(parseSpeechForm(f({ language: "ru" }))).toMatchObject({ language: "ru", fresh: false, consent: false });
    expect(parseSpeechForm(f({ language: "ru" })).captionLanguage).toBeUndefined();
    expect(parseSpeechForm(f({ language: "ru", captionLanguage: "lv", fresh: "1", consent: "1" }))).toMatchObject({ language: "ru", captionLanguage: "lv", fresh: true, consent: true });
    expect(() => parseSpeechForm(f({ language: "ru", captionLanguage: "de" }))).toThrow(ZodError);
    expect(() => parseSpeechForm(f({ language: "xx" }))).toThrow(ZodError);
    expect(() => parseSpeechForm(f({ language: "ru" }, false))).toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe("the server job: recognise in «Язык видео», translate to «Язык титров» (DB)", () => {
  let dbm: typeof import("@/lib/db");
  let eng: typeof import("@/lib/video-editor/speech-engines");
  let svc: typeof import("@/lib/video-editor/service");
  type Session = import("@/lib/auth").Session;
  const owner = { userId: "00000000-0000-4000-8000-0000000000a1", role: "owner", name: "o", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} } as unknown as Session;
  beforeAll(async () => { useTestEnv(); dbm = await import("@/lib/db"); eng = await import("@/lib/video-editor/speech-engines"); svc = await import("@/lib/video-editor/service"); });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    m.available.mockResolvedValue(true);
    m.ask.mockImplementation(async (c: { messages: { content: string }[] }) => latvian(c));
    m.segments.mockResolvedValue([{ start: 0.8, end: 9.2, text: RU }, { start: 9.8, end: 17.2, text: RU2 }]);
    delete process.env.MONTAGE_CLOUD_ASR;
    delete process.env.MONTAGE_CLOUD_ASR_POLAR;
  });
  async function project(business: "polar" | "homestory", language: "lv" | "ru" = "lv") {
    const { db, schema } = dbm;
    const [a] = await db().insert(schema.assets).values({ kind: "video", storageKey: "pool/x/clip.mov", mime: "video/quicktime", originalName: "clip.mov", bytes: 20_000_000, durationSec: 20 } as never).returning();
    await db().insert(schema.materialItems).values({ kind: "video", assetId: a.id, business } as never);
    return (await svc.createCaptionsProjectFromAsset(owner, { business, assetId: a.id, language })).id;
  }
  const finished = async (projectId: string, job: string) => { await vi.waitFor(() => { expect("running" in eng.speechJobState(owner, projectId, job)).toBe(false); }, { timeout: 5000 }); return eng.speechJobState(owner, projectId, job) as Record<string, unknown>; };

  it("HomeStory, brand default LV, video RU → captions LV: Gemini hears RUSSIAN, then one translation; the version has LV on screen, RU in raw", async () => {
    const id = await project("homestory", "lv");
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru", { captionLanguage: "lv" });
    const st = await finished(id, job);
    expect(m.segments).toHaveBeenCalledTimes(1);
    expect(m.segments.mock.calls[0][0]).toMatchObject({ language: "ru" });
    expect(m.ask).toHaveBeenCalled();
    expect(st).toMatchObject({ translated: true, speechLanguage: "ru", captionLanguage: "lv", version: 3 });
    expect(st.translateError).toBeUndefined();
    const { doc } = await svc.getVersion(owner, id, 3);
    expect(doc.speechLanguage).toBe("ru");
    expect(doc.captionLanguage).toBe("lv");
    expect(doc.words.map((w) => w.text).join(" ")).not.toMatch(/[Ѐ-ӿ]/u);
    expect(doc.words.every((w) => /[Ѐ-ӿ]/u.test(w.raw ?? ""))).toBe(true);
    // the recognised Russian captions are a version of their own (version 2), the track RU is kept for switching back
    const v2 = (await svc.getVersion(owner, id, 2)).doc;
    expect(v2.captionLanguage).toBe("ru");
    expect(v2.words[0].text).toBe("Привет,");
    expect(doc.tracks?.ru?.words[0]).toBe("Привет,");
  });

  it("the same language for both: no translation call at all; captions in the speech language", async () => {
    const id = await project("homestory", "lv");
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru", { captionLanguage: "ru" });
    const st = await finished(id, job);
    expect(m.ask).not.toHaveBeenCalled();
    expect(st).toMatchObject({ version: 2, speechLanguage: "ru", captionLanguage: "ru" });
    expect(st.translated).toBeUndefined();
    expect((await svc.getVersion(owner, id, 2)).doc).toMatchObject({ speechLanguage: "ru", captionLanguage: "ru" });
  });

  it("an old caller without captionLanguage: recognition only, as before", async () => {
    const id = await project("homestory", "lv");
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru");
    const st = await finished(id, job);
    expect(m.ask).not.toHaveBeenCalled();
    expect(st).toMatchObject({ version: 2, speechLanguage: "ru", captionLanguage: "ru" });
  });

  it("the translation fails: the recognised captions stay saved, the job says why (the editor offers «Перевести ещё раз»)", async () => {
    const id = await project("homestory", "lv");
    m.ask.mockImplementation(async (c: { messages: { content: string }[] }) => ({ ...latvian(c), text: JSON.stringify({ lines: ["Привет"] }) }));
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru", { captionLanguage: "lv" });
    const st = await finished(id, job);
    expect(st).toMatchObject({ version: 2, translateError: expect.stringContaining("Перевод") });
    expect(st.translated).toBeUndefined();
    expect((st.words as unknown[]).length).toBeGreaterThan(5);
    const { doc } = await svc.getVersion(owner, id, 2);
    expect(doc.words[0].text).toBe("Привет,");
  });

  it("«Повторить» with a new pair (fresh): the old wrong-language words are not kept", async () => {
    const id = await project("homestory", "lv");
    m.segments.mockResolvedValueOnce([{ start: 0.8, end: 17.2, text: "ka varu ka varu ka varu ka varu" }]);
    const first = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "lv");
    await finished(id, first.job);
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru", { captionLanguage: "ru", fresh: true });
    const st = await finished(id, job);
    const { doc } = await svc.getVersion(owner, id, st.version as number);
    expect(doc.words[0].text).toBe("Привет,");
    expect(doc.speechLanguage).toBe("ru");
  });

  it("one recognition per project: a second start while one runs follows the same job (no second writer)", async () => {
    const id = await project("homestory", "lv");
    let release: () => void = () => undefined;
    m.segments.mockImplementationOnce(() => new Promise((ok) => { release = () => ok([{ start: 0.8, end: 9.2, text: RU }, { start: 9.8, end: 17.2, text: RU2 }]); }));
    const a = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru", { captionLanguage: "ru" });
    const b = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru", { captionLanguage: "lv" });
    expect(b.job).toBe(a.job);
    await vi.waitFor(() => expect(m.segments).toHaveBeenCalledTimes(1));
    release();
    await finished(id, a.job);
    expect(m.segments).toHaveBeenCalledTimes(1);
    const c = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru", { captionLanguage: "ru" });
    expect(c.job).not.toBe(a.job);
    await finished(id, c.job);
  });

  it("a plain re-time (no pair, not fresh) keeps the caption mark of translated captions", async () => {
    const id = await project("homestory", "lv");
    const first = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru", { captionLanguage: "lv" });
    const st1 = await finished(id, first.job);
    expect((await svc.getVersion(owner, id, st1.version as number)).doc.captionLanguage).toBe("lv");
    const again = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "ru");
    const st2 = await finished(id, again.job);
    expect((await svc.getVersion(owner, id, st2.version as number)).doc.captionLanguage).toBe("lv");
  });

  it("Polar: still never a cloud engine (whisper.cpp only, in the picked language); captions translated by the same rule as the buttons", async () => {
    const id = await project("polar", "lv");
    m.whisper.mockImplementation(async (_p: Float32Array, _r: number, lang: string) => ({ words: RU.split(" ").map((text, i) => ({ text, start: 1 + i * 0.4, end: 1.3 + i * 0.4 })), language: lang }));
    const { job, engines } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip(20, [[1, 9]]))), "ru", { captionLanguage: "lv", consent: true });
    expect(engines).toEqual(["whisper"]);
    const st = await finished(id, job);
    expect(m.segments).not.toHaveBeenCalled();
    expect(m.whisper.mock.calls[0][2]).toBe("ru");
    expect(st).toMatchObject({ translated: true, captionLanguage: "lv" });
  });
});

describe("the screens: two switches right before «Сделать титры»", () => {
  const DIR = "src/app/(app)/content/video/[id]";
  const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
  const editor = readFileSync(`${DIR}/editor.tsx`, "utf8");
  const tools = readFileSync(`${DIR}/timeline-tools.tsx`, "utf8");
  const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
  it("start screen: «Язык видео» + «Язык титров» above the buttons; the pair is remembered and goes to the editor", () => {
    expect(start.indexOf("<LangPairPicker")).toBeGreaterThan(0);
    expect(start.indexOf("<LangPairPicker")).toBeLessThan(start.indexOf('data-testid="start-captions"'));
    expect(start).toContain("speechLanguage: pair.speech");
    expect(start).toContain("captionsOnlyHref(`/content/video/${r.id}`, pair)");
    // «Смонтировать» honours «Язык титров» too: the server build translates the captions into it
    expect(start).toContain("language: pair.captions, speechLanguage: pair.speech");
    expect(editor).toContain("const to = pending?.captionLanguage ?? gateCaptions.current;");
    expect(start).not.toContain("langFromBrand");
    expect(ru["montage.start.langFromBrand"]).toBeUndefined();
    expect(start).toContain("saveLangPair(business, pair)");
    expect(ru["montage.langs.video"]).toBe("Язык видео");
    expect(ru["montage.langs.captions"]).toBe("Язык титров");
  });
  it("editor «Титры»: the switches next to «Сделать титры» and «Сделать титры заново»; both runs use the pair", () => {
    expect(tools).toContain("<LangPairPicker value={ed.langPair}");
    expect(editor).toContain("getWords(pair.speech, { fresh: opts.fresh, captions: pair.captions })");
    expect(editor).toContain("void startCaptionsOnly({ fresh: true })");
    expect(editor).toContain('fd.append("captionLanguage", opts.captions)');
    expect(editor).toContain('data-testid="captions-translate-retry"');
    // auto start only from a link with both languages; a failed translation never says «Титры готовы»
    expect(editor).toContain("captionsOnly && autoStartsCaptions(window.location.search)");
    expect(editor).toContain("if (translated) say(tl(\"montage.capOnly.ready\"), \"ok\")");
    expect(editor).toContain('data-state="translate-failed"');
  });
  it("09.12 ONE language control in the editor: «Перевести готовые титры» is folded into the pair (a new «Язык титров» switches/translates the ready captions)", () => {
    const panel = readFileSync(`${DIR}/panel-captions.tsx`, "utf8");
    expect(panel).not.toContain('data-testid="speech-lang"');
    expect(panel).not.toContain("Язык речи");
    expect(panel).not.toContain("TranslateCaptions");
    expect(panel).not.toContain('data-testid="caption-language"');
    expect(panel).not.toContain('data-testid="captions-make-here"');
    expect(ru["montage.captions.translateReady"]).toBeUndefined();
    // the only LangPairPicker of the editor's tabs is the caption list; the gate card over the frame is the same pair (ed.langPair)
    expect(panel).not.toContain("LangPairPicker");
    expect(editor).toContain("if (p.captions !== prev.captions && p.speech === prev.speech) void switchCaptionsRef.current(p.captions);");
    expect(editor).toContain("const stored = switchTrack(d as never, to) as MontageDoc | null;");
    expect(editor).toContain("await translateRef.current(to, fix(d))");
    expect(tools).toContain("montage.editor.wp2.langs.speechChanged");
  });
  it("09.12 «Только титры» without languages in the link: one gate card (pair + one button); the list only points to it", () => {
    expect(editor).toContain('captionsOnly && !doc.words.length && canWrite ? "gate" : ""');
    expect(editor).toContain('data-testid="captions-gate"');
    expect(editor).toContain('data-testid="captions-gate-make"');
    expect(tools).toContain('const gateUp = ed.capOnly === "gate";');
    expect(tools).toContain("!proj.words.length && !gateUp && langs");
  });
  it("progress names the step: «Распознаю русскую речь…» → «Перевожу титры на латышский…» → «Титры готовы»", () => {
    expect(ru["montage.langs.recogniseRu"]).toBe("Распознаю русскую речь… {pct}%");
    expect(ru["montage.langs.translateLv"]).toBe("Перевожу титры на латышский…");
    expect(ru["montage.capOnly.ready"]).toBe("Титры готовы");
  });
});
