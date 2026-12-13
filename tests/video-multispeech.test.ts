/**
 * Owner 13.12 (7 Polar clips; a dialogue in the lobby «кто мы и что придём ещё», «как ты?» on the stones — only ONE clip was «Основное ·
 * речь»): «это всё должно быть автоматизировано и само пониматься». Every selected clip is listened to; the ones with meaningful speech
 * talk (the director takes pieces from ANY of them, captions from each piece's own words, each piece with its own sound), silent / noise
 * clips are b-roll; one tap turns a clip over; stored words are reused (no second recognition); «не резать» keeps EVERY talking clip whole, one after another (owner 13.12 live).
 * The build runs for real (ffmpeg on generated clips, the database, the local storage); the AI and the recogniser are mocked.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { judgeSpeech, listenPlan, resolveRoles, speakersRule, speakingSegments, meaningfulWords, LISTEN, hearingLine } from "@/lib/video-editor/listen";
import { itemRole, flipRole, pickMain, rolesForBuild, type NewItem } from "@/lib/video-editor/new-video";
import { cutArgs, PIECE_LOUDNORM } from "@/lib/video-editor/proxy";
import { strayBroll } from "@/lib/video-editor/build-rules";
import { t } from "@/i18n";

useTestEnv();

type Picks = { title: string; summary: string; genre: string; segments: Array<Record<string, unknown>>; broll: Array<Record<string, unknown>> };
/** `queue`: answers of the next director calls, in order (then `picks`) — the short-plan re-ask */
const ai = { picks: null as Picks | null, queue: [] as Picks[], calls: 0, prompts: [] as string[] };
vi.mock("@/lib/ai", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai")>()),
  aiReadyFor: vi.fn(async () => null),
  askJson: vi.fn(async (req: { messages: Array<{ content: Array<{ type: string; text?: string }> }> }) => {
    ai.calls++;
    ai.prompts.push(req.messages.flatMap((m) => m.content).filter((b) => b.type === "text").map((b) => b.text).join("\n"));
    return { text: JSON.stringify(ai.queue.length ? ai.queue.shift() : ai.picks), costCents: 1, stopReason: "end_turn", aiRunId: "00000000-0000-4000-8000-00000000a001" };
  }),
}));
type W = { text: string; start: number; end: number };
/** words the recogniser «hears» per material id (whisper) and what the cloud engine gives (`cloud`); every call is counted with its mode */
const speech = { byMaterial: new Map<string, W[]>(), cloud: new Map<string, W[]>(), calls: [] as string[], modes: [] as string[] };
vi.mock("@/lib/video-editor/main-speech", () => ({
  recogniseMainOnServer: vi.fn(async (c: { materialId: string }, o: { mode?: string }) => {
    speech.calls.push(c.materialId);
    speech.modes.push(`${c.materialId}:${o.mode ?? "full"}`);
    const asWords = (ws: W[]) => ws.map((w, i) => ({ id: i, ...w, raw: w.text }));
    if (o.mode === "cloudOnly") {
      const cw = speech.cloud.get(c.materialId);
      return cw ? { words: asWords(cw), via: "server", engine: "elevenlabs" } : { words: [], via: "none", noCloud: true };
    }
    return { words: asWords(speech.byMaterial.get(c.materialId) ?? []), via: "server", engine: "whisper.cpp" };
  }),
}));
vi.mock("@/lib/video-editor/speech-fix", async (orig) => ({
  ...(await orig<typeof import("@/lib/video-editor/speech-fix")>()),
  fixSpeechText: vi.fn(async (words: unknown) => ({ words, costCents: 0, outcome: "skipped" })),
}));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: vi.fn(async () => "job") }));
vi.mock("@/lib/video-editor/openverse", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/openverse")>()), autoTrack: vi.fn(async () => null) }));
vi.mock("@/lib/video-editor/frames", async (orig) => ({
  ...(await orig<typeof import("@/lib/video-editor/frames")>()),
  storeSheets: vi.fn(async () => ({ assetIds: [], allowed: [], refused: 0, times: [] })),
  dropSheets: vi.fn(async () => undefined),
}));

type Session = import("@/lib/auth").Session;
let dbm: typeof import("@/lib/db");
let fm: typeof import("@/lib/video-editor/from-materials");
let flags: typeof import("@/lib/auth/flags");
let assets: typeof import("@/lib/assets");
const D = () => dbm.db();
const S = () => dbm.schema;
const OWNER = "00000000-0000-4000-8000-0000000000c1";
const owner = (): Session => ({ userId: OWNER, role: "owner", name: "t", job: "owner" as Session["job"], businesses: ["polar", "homestory"],
  flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });

const DIR = "/tmp/multispeech-test-src";
/** a voice-like tone: on 0.5–3.1 s, 4.0–6.6 s, 7.5–10.1 s */
const voice = `aevalsrc='0.4*sin(2*PI*180*t)*sin(2*PI*3*t)*lt(mod(t-0.5\\,3.5)\\,2.6)*gt(t\\,0.5)':s=16000`;
function clip(name: string, sec: number, pic: string, audio: string | null): Buffer {
  mkdirSync(DIR, { recursive: true });
  const out = `${DIR}/${name}.mp4`;
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", String(sec), "-i", `${pic}${pic.includes("=") ? ":" : "="}s=180x320:r=10`,
    ...(audio ? ["-f", "lavfi", "-t", String(sec), "-i", audio] : []),
    "-map", "0:v", ...(audio ? ["-map", "1:a", "-c:a", "aac", "-b:a", "32k", "-shortest"] : []), "-c:v", "libx264", "-preset", "ultrafast", "-crf", "36", "-pix_fmt", "yuv420p", out]);
  return readFileSync(out);
}
let TALK1: Buffer, SILENT: Buffer, TALK2: Buffer, NOISE: Buffer;
async function material(buf: Buffer, name: string) {
  const a = await assets.ingestBuffer({ buf, mime: "video/mp4", name, source: "web", userId: OWNER, business: "polar" });
  await D().update(S().materialItems).set({ state: "ready", title: name }).where(eq(S().materialItems.id, a.materialId));
  return a;
}

/** the lobby: who we are and that we come again */
const LOBBY: W[] = [
  { text: "Labdien,", start: 0.7, end: 1.1 }, { text: "mēs", start: 1.2, end: 1.4 }, { text: "esam", start: 1.5, end: 1.8 }, { text: "Polar", start: 1.9, end: 2.3 }, { text: "komanda.", start: 2.4, end: 2.9 },
  { text: "Mēs", start: 4.2, end: 4.4 }, { text: "noteikti", start: 4.5, end: 5.0 }, { text: "atnāksim", start: 5.1, end: 5.7 }, { text: "atkal.", start: 5.8, end: 6.4 },
];
/** on the stones: «как ты?» and the answer */
const STONES: W[] = [
  { text: "Kā", start: 0.7, end: 0.9 }, { text: "tu?", start: 0.95, end: 1.3 },
  { text: "Labi,", start: 4.2, end: 4.5 }, { text: "paldies,", start: 4.6, end: 5.0 }, { text: "ļoti", start: 5.1, end: 5.4 }, { text: "labi.", start: 5.5, end: 5.9 },
];
const HUM: W[] = [{ text: "ааа", start: 1, end: 1.5 }, { text: "эээ", start: 4.5, end: 5 }];

beforeAll(async () => {
  process.env.VIDEO_PROXY_DIR = (await import("node:fs")).mkdtempSync("/tmp/multispeech-proxies-");
  TALK1 = clip("lobby", 10, "color=c=blue", voice);
  SILENT = clip("silent", 8, "testsrc", null);
  TALK2 = clip("stones", 10, "color=c=green", voice);
  NOISE = clip("noise", 8, "smptebars", voice);
  dbm = await import("@/lib/db");
  fm = await import("@/lib/video-editor/from-materials");
  flags = await import("@/lib/auth/flags");
  assets = await import("@/lib/assets");
}, 180_000);
afterAll(async () => {
  await dbm?.closeDb();
  rmSync(DIR, { recursive: true, force: true });
  rmSync(process.env.VIDEO_PROXY_DIR!, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetDb();
  const { clearSettingsCache } = await import("@/lib/settings");
  clearSettingsCache(); flags.clearFeatureFlagCache();
  (await import("@/lib/video-editor/speech-cache")).clearSpeechCache();
  await D().insert(S().users).values([{ id: OWNER, email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }] as never);
  await flags.setFeatureFlag("content.video", true);
  ai.picks = null; ai.queue = []; ai.calls = 0; ai.prompts = []; speech.byMaterial.clear(); speech.cloud.clear(); speech.calls = []; speech.modes = [];
});

// ------------------------------------------------------------------ pure rules

describe("слушаю каждый клип: кто говорит (чистые правила)", () => {
  it("осмысленная речь — говорят; «ааа», шум, выдумки распознавателя, пара слов в длинном клипе — нет", () => {
    expect(judgeSpeech({ words: STONES, duration: 10 }).speaking).toBe(true);
    // «Kā tu?» alone on the stones (2 words, 4 s clip) is a talk
    const kaTu = judgeSpeech({ words: STONES.slice(0, 2), duration: 4 });
    expect(kaTu).toMatchObject({ speaking: true, reason: "speech", words: 2, language: "lv", quote: "Kā tu?" });
    expect(judgeSpeech({ words: HUM, duration: 8, voiced: true })).toMatchObject({ speaking: false, reason: "noise", words: 0, allWords: 2 });
    expect(judgeSpeech({ words: [{ text: "Субтитры", start: 1, end: 2 }, { text: "сделал", start: 2, end: 3 }, { text: "DimaTorzok", start: 3, end: 4 }], duration: 8 }).reason).toBe("noise");
    expect(judgeSpeech({ words: [{ text: "да", start: 10, end: 10.2 }, { text: "нет", start: 40, end: 40.2 }], duration: 60 })).toMatchObject({ speaking: false, reason: "few_words" });
    expect(judgeSpeech({ words: [{ text: "да", start: 1, end: 1.3 }, { text: "да", start: 2, end: 2.3 }, { text: "да", start: 3, end: 3.2 }], duration: 5 }).speaking).toBe(false);
    expect(judgeSpeech({ words: [], duration: 8, hasAudio: false }).reason).toBe("no_audio");
    expect(judgeSpeech({ words: [], duration: 8, voiced: false }).reason).toBe("silent");
    expect(judgeSpeech({ words: STONES, duration: 1.2 }).reason).toBe("short");
    expect(meaningfulWords([{ text: "Эээ," }, { text: "mmm" }, { text: "Polar" }]).map((w) => w.text)).toEqual(["Polar"]);
  });
  it("журнал: одна строка на клип — язык, слова, цитата, роль", () => {
    const h = judgeSpeech({ words: STONES, duration: 10, language: "lv" });
    expect(hearingLine(2, h, "speaking", "stored", false)).toMatch(/^clip 3: speech lv 6 word\(s\) "Kā tu\? Labi, paldies, ļoti…", \d+ % of the clip \[stored\] → speaking$/u);
    expect(hearingLine(1, judgeSpeech({ words: [], duration: 8, hasAudio: false }), "broll", "", false)).toBe("clip 2: no sound track → b-roll");
  });
  it("предел звука за сборку (10 мин), короткие клипы не слушаются, уже распознанные бесплатны, нажатие человека решает", () => {
    const p = listenPlan([{ duration: 300, known: false }, { duration: 200, known: false }, { duration: 200, known: false }, { duration: 900, known: true }, { duration: 1, known: false }]);
    expect(p.listen).toEqual([true, true, false, true, false]);
    expect(p.skipped).toEqual([{ clip: 2, why: "limit" }, { clip: 4, why: "short" }]);
    expect(p.seconds).toBe(500);
    expect(LISTEN.maxAudioSec).toBe(600);
    const q = listenPlan([{ duration: 10, known: false }, { duration: 20, known: false, force: "broll" }, { duration: 700, known: false, force: "speaking" }]);
    expect(q.listen).toEqual([true, false, true]);
  });
  it("роли: слышно → говорят / подсъём; нажатие побеждает; никто не говорит — основное даёт куски, как раньше", () => {
    const talk = judgeSpeech({ words: LOBBY, duration: 10 }), none = judgeSpeech({ words: [], duration: 8, hasAudio: false });
    expect(resolveRoles([talk, none, talk], [])).toMatchObject({ roles: ["speaking", "broll", "speaking"], speakers: [0, 2], fallback: false });
    expect(resolveRoles([talk, none, talk], [undefined, "speaking", "broll"]).roles).toEqual(["speaking", "speaking", "broll"]);
    expect(resolveRoles([none, none], [])).toMatchObject({ roles: ["speaking", "broll"], fallback: true });
    // a failed recognition of the main clip is not «no speech»
    expect(resolveRoles([{ ...none, reason: "not_heard" }, talk], []).roles).toEqual(["speaking", "speaking"]);
  });
  it("режиссёру: куски из ЛЮБОГО говорящего клипа, одна история; подсъёмы — только картинка", () => {
    const r = speakersRule(["speaking", "broll", "speaking", "broll"]);
    expect(r).toMatch(/Говорят \(речь расшифрована\) клипы 1 \(clip=0\), 3 \(clip=2\)/u);
    expect(r).toMatch(/из ЛЮБОГО из них/u);
    expect(r).toMatch(/Клипы 2 \(clip=1\), 4 \(clip=3\) — подсъёмы без речи/u);
    expect(speakersRule(["broll", "speaking"])).toMatch(/Клип 2 \(clip=1\) — ОСНОВНОЕ видео/u);
    expect(speakingSegments([{ clip: 0 }, { clip: 1 }, { clip: 2 }], new Set([0, 2]))).toEqual([{ clip: 0 }, { clip: 2 }]);
    // a piece of a silent clip among the cut becomes b-roll; pieces of every talking clip stay
    expect(strayBroll([{ clip: 0, start: 0, end: 3 }, { clip: 2, start: 1, end: 4 }, { clip: 1, start: 0, end: 2 }], new Set([0, 2]))).toEqual([{ clip: 1, start: 0, end: 2, at: 6, why: "кусок подсъёма из выбора режиссёра" }]);
  });
  it("экран: метка клипа — нажатие человека, иначе услышанное; основное — тот, кто говорит больше всех; роли уходят на сервер по id материала", () => {
    expect(itemRole({ state: "speaking", words: 6 })).toEqual({ role: "speaking", words: 6, mine: false });
    expect(itemRole({ state: "listening", words: 0 })).toEqual({ role: null, words: 0, mine: false });
    expect(itemRole({ state: "speaking", words: 6 }, "broll")).toEqual({ role: "broll", words: 6, mine: true });
    expect(flipRole({ role: "speaking", words: 1, mine: false })).toBe("broll");
    expect(flipRole({ role: null, words: 0, mine: false })).toBe("speaking");
    const mat = (key: string, duration: number): NewItem => ({ key, kind: "material", materialId: `m-${key}`, assetId: `a-${key}`, name: key, bytes: 1, duration, business: "polar" });
    const xs = [mat("long-silent", 120), mat("lobby", 19), mat("stones", 12)];
    const heard: Record<string, { state: "speaking" | "broll"; words: number }> = { "long-silent": { state: "broll", words: 0 }, lobby: { state: "speaking", words: 9 }, stones: { state: "speaking", words: 6 } };
    expect(pickMain(xs)).toBe("long-silent");
    expect(pickMain(xs, (i) => itemRole(heard[i.key]))).toBe("lobby");
    expect(pickMain(xs, (i) => itemRole(heard[i.key], i.key === "stones" ? "speaking" : null))).toBe("stones");
    expect(rolesForBuild(xs, { stones: "broll", gone: "speaking" })).toEqual({ "m-stones": "broll" });
  });
  it("рендер: кусок может быть из другого клипа, звук кусков разных клипов — к одной громкости", () => {
    const a = cutArgs("a.mp4", true, [{ start: 1, end: 3, norm: true }, { start: 0.5, end: 2, file: "b.mp4", hasAudio: true, norm: true }, { start: 0, end: 1, file: "c.mp4", hasAudio: false }], "o.mp4").join(" ");
    expect(a).toMatch(/-ss 1\.000 -t 2\.000 -i a\.mp4 .*-ss 0\.500 -t 1\.500 -i b\.mp4 .*-ss 0\.000 -t 1\.000 -i c\.mp4/u);
    expect(a.split(PIECE_LOUDNORM).length - 1).toBe(2);
    expect(a).toMatch(/anullsrc=r=48000:cl=stereo,atrim=duration=1\.000\[a2\]/u);
    expect(cutArgs("a.mp4", true, [{ start: 1, end: 3 }], "o.mp4").join(" ")).not.toContain("loudnorm");
  });
});

// ------------------------------------------------------------------ the build

describe("сборка: два говорящих клипа, один немой, один с шумом", () => {
  async function four() {
    const lobby = await material(TALK1, "IMG_2454.MOV"), silent = await material(SILENT, "IMG_2450.MOV"), stones = await material(TALK2, "IMG_2446.MOV"), noise = await material(NOISE, "IMG_2447.MOV");
    speech.byMaterial.set(lobby.materialId, LOBBY);
    speech.byMaterial.set(stones.materialId, STONES);
    speech.byMaterial.set(noise.materialId, HUM);
    return { lobby, silent, stones, noise };
  }
  const picks = (segments: Picks["segments"], broll: Picks["broll"] = []): Picks => ({ title: "Polar vakars", summary: "Тест", genre: "talking_head", segments, broll });
  const input = (ids: string[], mainId: string, extra: Partial<import("@/lib/video-editor/from-materials").FromMaterialsInput> = {}) =>
    ({ business: "polar" as const, materialIds: ids, mainId, language: "lv" as const, speechLanguage: "lv" as const, request: "Ролик про вечер в Polar: знакомство и разговор на камнях", aiConsent: true, plaques: false, ...extra });

  it("роли сами: говорят 1 и 3, подсъёмы 2 и 4; режиссёр видит обе расшифровки; куски из обоих; титры каждого куска — его слова (облако, не сохранённый whisper); подсъёмы — из немых", async () => {
    const { lobby, silent, stones, noise } = await four();
    // the cloud engine hears the stones clip right (the stored whisper words below are «Kā tu?» too, but whisper's: they only decide)
    speech.cloud.set(stones.materialId, [
      { text: "Kā", start: 0.7, end: 0.9 }, { text: "tev", start: 0.95, end: 1.1 }, { text: "iet?", start: 1.12, end: 1.3 },
      { text: "Labi,", start: 4.2, end: 4.5 }, { text: "paldies,", start: 4.6, end: 5.0 }, { text: "ļoti", start: 5.1, end: 5.4 }, { text: "labi.", start: 5.5, end: 5.9 },
    ]);
    // the stones clip was recognised at upload (background queue): its words are stored
    const { WHISPER_ENGINE } = await import("@/lib/video-editor/speech-store");
    await D().insert(S().assetSpeech).values({ assetId: stones.id, language: "lv", engine: WHISPER_ENGINE, words: STONES });
    ai.picks = picks([
      { clip: 0, start: 0.6, end: 6.5, why: "кто мы", keepFace: true, interview: false, fragment: false },
      { clip: 2, start: 0.6, end: 6.0, why: "как ты?", keepFace: true, interview: true, fragment: false },
    ], [{ clip: 1, start: 0, end: 3, at: 3, why: "" }]);
    const stages: string[] = [];
    const r = await fm.buildFromMaterials(owner(), input([lobby.materialId, silent.materialId, stones.materialId, noise.materialId], lobby.materialId), (st, note) => stages.push(`${st}${note ? ` ${note}` : ""}`));
    // roles decided by listening
    expect(r.roles?.map((x) => [x.role, x.reason, x.overridden])).toEqual([["speaking", "speech", false], ["broll", "no_audio", false], ["speaking", "speech", false], ["broll", "noise", false]]);
    expect(r.roles?.[2].quote).toBe("Kā tu? Labi, paldies, ļoti…");
    // stored whisper words decided the stones clip talks (no full recognition); its captions then came from the cloud engine only
    // (cloudOnly); the silent one has no sound to recognise
    expect(speech.modes.sort()).toEqual([`${lobby.materialId}:full`, `${noise.materialId}:full`, `${stones.materialId}:cloudOnly`].sort());
    // «Слушаю видео n/m» (every listened clip counts, the silent one too)
    expect(stages.some((x) => /^speech \d\/4…$/u.test(x))).toBe(true);
    // the director got both transcripts and the rule «pieces from any talking clip»
    expect(ai.prompts.length).toBe(1);
    const prompt = ai.prompts[0];
    expect(prompt).toMatch(/Говорят \(речь расшифрована\) клипы 1 \(clip=0\), 3 \(clip=2\)/u);
    expect(prompt).toContain("Polar komanda.");
    // the director reads the captions engine's words (cloud), never the stored whisper ones
    expect(prompt).toContain("Kā tev iet?");
    expect(prompt).not.toContain("Kā tu?");
    expect(prompt).not.toContain("ааа");
    // pieces from both talking clips, in the director's order
    expect([...new Set(r.segments.map((x) => x.clip))]).toEqual([0, 2]);
    // b-roll only from the clips that do not talk
    expect(r.broll.length).toBeGreaterThan(0);
    expect(r.broll.every((b) => b.clip === 1 || b.clip === 3)).toBe(true);
    // captions: the lobby words first, then «Kā tu?» from the stones clip, on the output timeline
    const [v] = await D().select().from(S().videoVersions).where(and(eq(S().videoVersions.projectId, r.projectId), eq(S().videoVersions.version, r.version)));
    const doc = v.doc as { words: Array<{ text: string; start: number; end: number }>; buildLog?: string[]; inserts?: Array<{ start: number }> };
    const texts = doc.words.map((w) => w.text);
    expect(texts.slice(0, 5)).toEqual(["Labdien,", "mēs", "esam", "Polar", "komanda."]);
    const ka = texts.indexOf("Kā");
    expect(ka).toBeGreaterThan(texts.indexOf("atkal."));
    expect(texts.slice(ka)).toEqual(["Kā", "tev", "iet?", "Labi,", "paldies,", "ļoti", "labi."]);
    expect(texts).not.toContain("tu?");
    const firstLen = r.segments.filter((x) => x.clip === 0).reduce((n, x) => n + x.end - x.start, 0);
    expect(doc.words[ka].start).toBeGreaterThanOrEqual(firstLen - 0.05);
    for (let i = 1; i < doc.words.length; i++) expect(doc.words[i].start).toBeGreaterThanOrEqual(doc.words[i - 1].start);
    expect(r.speech).toBe("ok");
    // the journal says what every clip was
    const log = (doc.buildLog ?? []).join("\n");
    expect(log).toMatch(/clip 3: speech lv 6 word\(s\) "Kā tu\? Labi, paldies, ļoti…", \d+ % of the clip \[stored\] → speaking/u);
    expect(log).toMatch(/clip 4: no meaningful words \(2 heard: noise \/ fillers\).* → b-roll/u);
    expect(log).toMatch(/clip 2: no sound track → b-roll/u);
    expect(log).toMatch(/clip 3 captions from: elevenlabs/u);
    expect(log).toMatch(/clip 1 captions from: whisper\.cpp/u);
    expect(log).toMatch(/render: \d+ piece\(s\) in one pass from 2 clips \(sound brought to one loudness\)/u);
    // the draft has the sound of both talks
    const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", `/tmp/polar-test-storage/${(await D().select().from(S().assets).where(eq(S().assets.id, r.assetId)))[0].storageKey}`], { encoding: "utf8" });
    expect(out).toMatch(/audio/u);
    // the screen knows it now (the build told it): nothing is listened to again
    const { listenMaterials } = await import("@/lib/video-editor/listen");
    const screen = await listenMaterials(owner(), "polar", [lobby.materialId, silent.materialId, stones.materialId, noise.materialId], "lv");
    expect(Object.values(screen.clips).map((c) => c.state)).toEqual(["speaking", "broll", "speaking", "broll"]);
    expect(screen.done).toBe(4);
    expect(speech.calls.length).toBe(3);
  }, 300_000);

  it("нажатие человека: «только картинка» на говорящем, «говорят» на шумном — сервер так и собирает (и не тратит распознавание на «только картинку»)", async () => {
    const { lobby, silent, stones, noise } = await four();
    ai.picks = picks([
      { clip: 0, start: 0.6, end: 6.5, why: "", keepFace: true, interview: false, fragment: false },
      { clip: 2, start: 0.6, end: 6.0, why: "", keepFace: false, interview: false, fragment: false },
      { clip: 3, start: 0.5, end: 6.5, why: "", keepFace: true, interview: false, fragment: false },
    ]);
    const r = await fm.buildFromMaterials(owner(), input([lobby.materialId, silent.materialId, stones.materialId, noise.materialId], lobby.materialId, { roles: { [stones.materialId]: "broll", [noise.materialId]: "speaking" } }), () => undefined);
    expect(r.roles?.map((x) => [x.role, x.overridden])).toEqual([["speaking", false], ["broll", false], ["broll", true], ["speaking", true]]);
    expect(speech.calls).not.toContain(stones.materialId);
    expect(ai.prompts[0]).toMatch(/клипы 1 \(clip=0\), 4 \(clip=3\)/u);
    // the stones piece the director put into the cut became b-roll; the cut is from the lobby and the «noise» clip
    expect(r.segments.some((x) => x.clip === 2)).toBe(false);
    expect(r.segments.some((x) => x.clip === 0)).toBe(true);
  }, 300_000);

  it("owner 13.12: every clip's toggle goes to the build and is honoured exactly (Основное без речи — источник речи; Подсъём с речью — нет); the director gets the file table", async () => {
    const { lobby, silent, stones, noise } = await four();
    ai.picks = picks([{ clip: 0, start: 0.6, end: 6.5, why: "", keepFace: true, interview: false, fragment: false }, { clip: 1, start: 0.5, end: 6.5, why: "", keepFace: true, interview: false, fragment: false }]);
    const roles = { [lobby.materialId]: "speaking", [silent.materialId]: "speaking", [stones.materialId]: "broll", [noise.materialId]: "broll" } as const;
    const r = await fm.buildFromMaterials(owner(), input([lobby.materialId, silent.materialId, stones.materialId, noise.materialId], lobby.materialId, { roles, request: "за основу возьми IMG_2454, из остальных интересные моменты" }), () => undefined);
    expect(r.roles?.map((x) => x.role)).toEqual(["speaking", "speaking", "broll", "broll"]);
    expect(r.roles?.every((x) => x.overridden)).toBe(true);
    expect(ai.prompts[0]).toMatch(/IMG_2454\.MOV \| clip=0 \(клип 1\) \| ОСНОВА: речь/u);
    expect(ai.prompts[0]).toMatch(/IMG_2446\.MOV \| clip=2 \(клип 3\) \| ПОДСЪЁМ: только картинка/u);
    expect(ai.prompts[0]).toContain("за основу возьми IMG_2454, из остальных интересные моменты");
  }, 300_000);

  it("«не режь» с 3 клипами (2 говорят): оба говорящих целиком по порядку, титры обоих, ничего не вырезано; немой — подсъём", async () => {
    const { lobby, silent, stones } = await four();
    // the director tries to cut — «не резать» ignores its segments
    ai.picks = picks([{ clip: 0, start: 1, end: 4, why: "", keepFace: false, interview: false, fragment: false }], [{ clip: 1, start: 0, end: 3, at: 4 }]);
    const r = await fm.buildFromMaterials(owner(), input([lobby.materialId, silent.materialId, stones.materialId], lobby.materialId, { keepWhole: false, request: "не режь, просто титры и плашки" }), () => undefined);
    expect(r.keepWhole).toBe(true);
    expect(r.roles?.map((x) => x.role)).toEqual(["speaking", "broll", "speaking"]);
    // every talking clip whole, one after another, in the list's order; the silent one is never a piece of the cut
    expect(r.segments).toEqual([{ clip: 0, start: 0, end: expect.closeTo(10, 0) }, { clip: 2, start: 0, end: expect.closeTo(10, 0) }]);
    expect(r.seconds).toBeGreaterThan(19.5);
    expect(r.broll.every((b) => b.clip === 1)).toBe(true);
    // both talking clips were listened to (not «only the main one»)
    expect(speech.calls).toEqual(expect.arrayContaining([lobby.materialId, stones.materialId]));
    expect(ai.prompts[0]).toMatch(/ВИДЕО УЖЕ СМОНТИРОВАНЫ.*говорящие клипы 1 \(clip=0\), 3 \(clip=2\) идут каждый целиком/u);
    const [v] = await D().select().from(S().videoVersions).where(and(eq(S().videoVersions.projectId, r.projectId), eq(S().videoVersions.version, r.version)));
    const doc = v.doc as { keepWhole?: boolean; words: Array<{ text: string; start: number }>; buildLog?: string[] };
    expect(doc.keepWhole).toBe(true);
    const texts = doc.words.map((w) => w.text);
    // the lobby's words with no pause cut (their own times), then the stones' words shifted by the whole lobby clip
    expect(texts).toEqual([...LOBBY.map((w) => w.text), ...STONES.map((w) => w.text)]);
    expect(doc.words[0].start).toBeCloseTo(LOBBY[0].start, 1);
    expect(doc.words[texts.indexOf("Kā")].start).toBeGreaterThanOrEqual(9.9);
    expect((doc.buildLog ?? []).join("\n")).toMatch(/keep whole: 2 talking clip\(s\) whole one after another \(c1, c3\)/u);
  }, 300_000);

  it("«не резать» + нажатия: «только картинка» на говорящем — он подсъём; «говорят» на немом — целиком со своим звуком", async () => {
    const { lobby, silent, stones } = await four();
    ai.picks = picks([{ clip: 0, start: 0, end: 10, why: "", keepFace: false, interview: false, fragment: false }], [{ clip: 2, start: 0, end: 3, at: 4 }]);
    const r = await fm.buildFromMaterials(owner(), input([lobby.materialId, silent.materialId, stones.materialId], lobby.materialId,
      { keepWhole: true, request: "Видео уже смонтировано", roles: { [stones.materialId]: "broll", [silent.materialId]: "speaking" } }), () => undefined);
    expect(r.keepWhole).toBe(true);
    expect(r.roles?.map((x) => [x.role, x.overridden])).toEqual([["speaking", false], ["speaking", true], ["broll", true]]);
    expect(r.segments.map((x) => x.clip)).toEqual([0, 1]);
    expect(r.segments.every((x) => x.start === 0)).toBe(true);
    expect(r.broll.every((b) => b.clip === 2)).toBe(true);
    // «только картинка» is not recognised at all
    expect(speech.calls).not.toContain(stones.materialId);
  }, 300_000);
});

describe("облачные слова: хранятся по видео и языку, переживают перезапуск; экран не тратит облако", () => {
  const pcm = () => { const p = new Float32Array(16_000 * 4); for (let i = 0; i < p.length; i++) p[i] = Math.sin(i / 7) * (i > 8000 && i < 56000 ? 0.4 : 0.001); return p; };
  const CLOUD_WORDS = [{ text: "Labdien", start: 0.6, end: 1.2 }, { text: "visiem!", start: 1.3, end: 2 }];
  async function realSpeech() { return vi.importActual<typeof import("@/lib/video-editor/main-speech")>("@/lib/video-editor/main-speech"); }

  it("облако → asset_speech_cloud; следующий раз (после «перезапуска») — без нового распознавания; whisper их не перезаписывает и не подменяет", async () => {
    const ms = await realSpeech();
    const store = await import("@/lib/video-editor/speech-store");
    const cache = await import("@/lib/video-editor/speech-cache");
    const v = await material(TALK1, "IMG_2454.MOV");
    const run = vi.fn(async (e: string) => ({ words: CLOUD_WORDS, name: e === "cloud" ? "elevenlabs" : "whisper.cpp" }));
    const deps = { ...ms.serverSpeechDeps, whisper: async () => true, cloudProvider: async () => "elevenlabs", gemini: async () => false, run } as import("@/lib/video-editor/main-speech").MainSpeechDeps;
    const a = await ms.recogniseMainOnServer({ pcm: pcm(), assetId: v.id, materialId: v.materialId }, { business: "homestory", language: "lv", userId: null }, deps);
    expect(a).toMatchObject({ via: "server", engine: "elevenlabs" });
    expect(run.mock.calls.map((c) => c[0])).toEqual(["cloud"]);
    const [row] = await D().select().from(S().assetSpeechCloud).where(eq(S().assetSpeechCloud.assetId, v.id));
    expect(row).toMatchObject({ language: "lv", engine: "cloud:elevenlabs" });
    // a whisper row of the same asset never replaces the cloud one
    await store.saveSpeech(v.id, "lv", [{ text: "Opinga", start: 0.6, end: 1.2 }]);
    expect((await store.storedCloudSpeech([v.id], "lv")).get(v.id)?.words.map((w) => w.text)).toEqual(["Labdien", "visiem!"]);
    // a restart: the memory is empty — the stored cloud words come back, nothing runs; the whisper words are not used
    cache.clearSpeechCache();
    const b = await ms.recogniseMainOnServer({ pcm: pcm(), assetId: v.id, materialId: v.materialId }, { business: "homestory", language: "lv", userId: null }, deps);
    expect(b).toMatchObject({ via: "stored", engine: "cloud:elevenlabs" });
    expect(b.words.map((w) => w.text)).toEqual(["Labdien", "visiem!"]);
    expect(run).toHaveBeenCalledTimes(1);
    // the build's «captions from the cloud» pass takes them too
    cache.clearSpeechCache();
    const c = await ms.recogniseMainOnServer({ pcm: pcm(), assetId: v.id, materialId: v.materialId }, { business: "homestory", language: "lv", userId: null, mode: "cloudOnly" }, deps);
    expect(c.engine).toBe("cloud:elevenlabs");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("«decide» (экран): только сохранённые слова или whisper.cpp на сервере, облако — никогда; «cloudOnly» без облака — ничего не запускает", async () => {
    const ms = await realSpeech();
    const run = vi.fn(async (e: string) => ({ words: CLOUD_WORDS, name: e === "cloud" ? "elevenlabs" : "whisper.cpp" }));
    const base = { ...ms.serverSpeechDeps, stored: async () => null, storedCloud: async () => null, save: async () => undefined, saveCloud: async () => undefined, whisper: async () => true, gemini: async () => true, run } as import("@/lib/video-editor/main-speech").MainSpeechDeps;
    const d = await ms.recogniseMainOnServer({ pcm: pcm(), assetId: null, materialId: "m" }, { business: "homestory", language: "lv", userId: null, mode: "decide" }, { ...base, cloudProvider: async () => "elevenlabs" });
    expect(d.engine).toBe("whisper.cpp");
    expect(run.mock.calls.map((c) => c[0])).toEqual(["whisper"]);
    run.mockClear();
    const n = await ms.recogniseMainOnServer({ pcm: pcm(), assetId: null, materialId: "m" }, { business: "homestory", language: "lv", userId: null, mode: "cloudOnly" }, { ...base, cloudProvider: async () => null, gemini: async () => false });
    expect(n).toMatchObject({ words: [], noCloud: true });
    expect(run).not.toHaveBeenCalled();
  });

  it("/api/video/listen: клип без сохранённых слов слушается в фоне в режиме «decide» (без облака), потом экран знает роль", async () => {
    const v = await material(TALK2, "IMG_2446.MOV");
    speech.byMaterial.set(v.materialId, STONES);
    const { listenMaterials } = await import("@/lib/video-editor/listen");
    const first = await listenMaterials(owner(), "polar", [v.materialId], "lv");
    expect(first.clips[v.materialId].state).toBe("listening");
    let now = first;
    for (let i = 0; i < 100 && now.clips[v.materialId].state === "listening"; i++) { await new Promise((r) => setTimeout(r, 100)); now = await listenMaterials(owner(), "polar", [v.materialId], "lv"); }
    expect(now.clips[v.materialId]).toMatchObject({ state: "speaking", quote: "Kā tu? Labi, paldies, ļoti…" });
    expect(speech.modes).toEqual([`${v.materialId}:decide`]);
    const route = readFileSync("src/lib/video-editor/listen.ts", "utf8");
    expect(route).toMatch(/mode: "decide"/u);
  });
});

// ------------------------------------------------------------------ live 13.12: a short plan and a forced wrong language

describe("короткий план — никогда не ошибка; язык речи — услышанный, если «Язык видео» не трогали (живой баг 13.12)", () => {
  type Seg = Picks["segments"][number];
  const seg = (clip: number, start: number, end: number): Seg => ({ clip, start, end, why: "", keepFace: false, interview: false, fragment: false });
  const picks = (segments: Picks["segments"]): Picks => ({ title: "Just 180 sec", summary: "Тест", genre: "talking_head", segments, broll: [] });
  const input = (ids: string[], mainId: string, extra: Partial<import("@/lib/video-editor/from-materials").FromMaterialsInput> = {}) =>
    ({ business: "polar" as const, materialIds: ids, mainId, language: "lv" as const, speechLanguage: "lv" as const, request: "Just 180 sec: mans pirmais mēģinājums", aiConsent: true, plaques: false, ...extra });
  const RU: W[] = [
    { text: "Привет,", start: 0.7, end: 1.1 }, { text: "мы", start: 1.2, end: 1.4 }, { text: "команда", start: 1.5, end: 2.3 }, { text: "Polar.", start: 2.4, end: 2.9 },
    { text: "Мы", start: 4.2, end: 4.4 }, { text: "обязательно", start: 4.5, end: 5.0 }, { text: "придём", start: 5.1, end: 5.7 }, { text: "снова.", start: 5.8, end: 6.4 },
  ];
  async function two(words: W[] = LOBBY) {
    const talk = await material(TALK1, "IMG_2573.MP4"), broll = await material(SILENT, "IMG_2448.MOV");
    speech.byMaterial.set(talk.materialId, words);
    return { talk, broll };
  }
  const journal = async (projectId: string, version: number) => {
    const [v] = await D().select().from(S().videoVersions).where(and(eq(S().videoVersions.projectId, projectId), eq(S().videoVersions.version, version)));
    return v.doc as { buildLog?: string[]; speechLanguage?: string; speechLanguageConfirmed?: boolean };
  };

  it("план короче цели → режиссёра спрашивают ещё раз («добавь куски до ~N с») по расшифровкам; второй ответ длиннее — собирается он, без ошибки", async () => {
    const { talk, broll } = await two();
    ai.queue = [picks([seg(0, 0.6, 3.0)]), picks([seg(0, 0.6, 6.5)])];
    const r = await fm.buildFromMaterials(owner(), input([talk.materialId, broll.materialId], talk.materialId), () => undefined);
    expect(ai.calls).toBe(2);
    expect(ai.prompts[1]).toMatch(/примерно \d+ с/u);
    expect(ai.prompts[1]).toContain("Labdien, mēs esam Polar komanda.");
    const chosen = r.segments.reduce((n, x) => n + x.end - x.start, 0);
    expect(chosen).toBeGreaterThanOrEqual(4.5);
    expect(r.summary).not.toMatch(/ИИ/u);
    const log = ((await journal(r.projectId, r.version)).buildLog ?? []).join("\n");
    expect(log).toMatch(/under \d+(\.\d+)? s — asked once more to add pieces up to ~\d+ s/u);
    expect(log).toMatch(/director \(second ask\): 1 segment\(s\)/u);
  }, 300_000);

  it("< 5 с и после второго вопроса → самый плотный по речи отрывок (без ИИ): черновик есть всегда", async () => {
    const { talk, broll } = await two();
    ai.queue = [picks([seg(0, 0.6, 1.2)]), picks([])];
    const r = await fm.buildFromMaterials(owner(), input([talk.materialId, broll.materialId], talk.materialId), () => undefined);
    expect(ai.calls).toBe(2);
    expect(r.segments.length).toBeGreaterThan(0);
    expect(r.segments.every((x) => x.clip === 0)).toBe(true);
    expect(r.segments.reduce((n, x) => n + x.end - x.start, 0)).toBeGreaterThanOrEqual(5);
    expect(r.summary).toContain(t("montage.build.fallbackNote", { sec: Math.round(r.seconds) }));
    const log = ((await journal(r.projectId, r.version)).buildLog ?? []).join("\n");
    expect(log).toMatch(/fallback \(no AI\): the densest talking stretch c1 /u);
  }, 300_000);

  it("«Язык видео» не трогали (LV по умолчанию бренда), говорят по-русски → распознаётся без навязанного языка, язык речи — ru; нажатие человека — побеждает", async () => {
    const { talk, broll } = await two(RU);
    ai.picks = picks([seg(0, 0.6, 6.5)]);
    const ms = await import("@/lib/video-editor/main-speech");
    const sf = await import("@/lib/video-editor/speech-fix");
    vi.mocked(ms.recogniseMainOnServer).mockClear(); vi.mocked(sf.fixSpeechText).mockClear();
    const r = await fm.buildFromMaterials(owner(), input([talk.materialId, broll.materialId], talk.materialId, { speechLanguageAuto: true }), () => undefined);
    const full = vi.mocked(ms.recogniseMainOnServer).mock.calls.filter((c) => (c[1] as { mode?: string }).mode !== "cloudOnly");
    expect(full.length).toBeGreaterThan(0);
    expect(full.every((c) => (c[1] as { language?: string }).language === undefined)).toBe(true);
    expect(vi.mocked(sf.fixSpeechText).mock.calls.every((c) => (c[1] as { speechLanguage?: string }).speechLanguage === "ru")).toBe(true);
    const doc = await journal(r.projectId, r.version);
    expect((doc.buildLog ?? []).join("\n")).toMatch(/speech language: ru — detected in the talking clips \(«Язык видео» untouched, brand default lv\)/u);
    expect(doc.speechLanguageConfirmed).toBeUndefined();

    // the screen already heard it (listening without a forced language): the build recognises in that language at once
    (await import("@/lib/video-editor/speech-cache")).clearSpeechCache();
    const { rememberHearing, judgeSpeech } = await import("@/lib/video-editor/listen");
    rememberHearing(talk.id, null, judgeSpeech({ words: RU, duration: 10, voiced: true, language: null }));
    vi.mocked(ms.recogniseMainOnServer).mockClear();
    const r2 = await fm.buildFromMaterials(owner(), input([talk.materialId, broll.materialId], talk.materialId, { speechLanguageAuto: true }), () => undefined);
    expect(vi.mocked(ms.recogniseMainOnServer).mock.calls.some((c) => (c[1] as { language?: string }).language === "ru")).toBe(true);
    expect(((await journal(r2.projectId, r2.version)).buildLog ?? []).join("\n")).toMatch(/speech language: ru — heard on the screen/u);

    // the person's own «LV»: never overridden
    vi.mocked(ms.recogniseMainOnServer).mockClear();
    const r3 = await fm.buildFromMaterials(owner(), input([talk.materialId, broll.materialId], talk.materialId), () => undefined);
    expect(vi.mocked(ms.recogniseMainOnServer).mock.calls.every((c) => (c[1] as { language?: string }).language === "lv")).toBe(true);
    expect((await journal(r3.projectId, r3.version)).speechLanguageConfirmed).toBe(true);
  }, 300_000);

  it("в сборке больше нет «ИИ выбрал слишком мало»", () => {
    const src = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(src).not.toMatch(/слишком мало/u);
    expect(src).not.toMatch(/ИИ выбрал/u);
  });
});
