/**
 * Owner 10.12 («мне нужны наконец-то хорошие готовые видео»), two live failures of «Новый ролик» → «Смонтировать»:
 *  A. Polar, ONE already edited video, «просто графику и титры»: the build cut it into «best pieces» and the reel had NO captions (0 words,
 *     nothing said). Fixed: «Видео уже смонтировано — не резать» (whole clip, no cuts anywhere, the editor's plan cuts dropped); a quiet voice
 *     is brought up before the VAD / whisper (the VAD's absolute gate dropped it, whisper never ran); zero words is always explained.
 *  B. Polar, main + 5 b-roll: the reel had no b-roll at all (v1 of the project: no inserts). Fixed: the director's b-roll pieces put among
 *     the cut become b-roll, and when b-roll videos were given but none reached the reel the build places them by rule; the editor's
 *     automatic montage keeps them.
 * The build runs for real (ffmpeg on generated clips, the database, the storage); the AI, the recogniser and the catalogue music are mocked.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { readFileSync as readSrc } from "node:fs";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { autoBroll, balanceBroll, motionOf, openWindows, placeBroll, normalizeSpeech, speechLevel, speechOutcome, strayBroll, wantsKeepWhole, withoutCuts, KEEP_WHOLE_NOTE } from "@/lib/video-editor/build-rules";
import { speechSpans, rmsWindows } from "@/lib/video-editor/audio";
import { docWithPlan } from "@/lib/video-editor/editor-ui";
import { assembleCut, brollOffFaces, cleanBroll, faceRangesOnOutput, keepWholeRule, pickSystem, protectFaces, wholeCut, wordsOnOutput, FACE, type ClipSeg } from "@/lib/video-editor/from-materials";
import { smoothBroll } from "@/lib/video-editor/broll";

useTestEnv();

// ---- mocks: the AI (director), the recogniser of the main video, the text fix, the catalogue music, the frame sheets
type Picks = { title: string; summary: string; genre: string; segments: Array<Record<string, unknown>>; broll: Array<Record<string, unknown>> };
const ai = { picks: null as Picks | null, calls: [] as Array<{ text: string }> };
vi.mock("@/lib/ai", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai")>()),
  aiReadyFor: vi.fn(async () => null),
  askJson: vi.fn(async (req: { messages: Array<{ content: Array<{ type: string; text?: string }> }> }) => {
    ai.calls.push({ text: req.messages[0].content.filter((b) => b.type === "text").map((b) => b.text).join("\n") });
    return { text: JSON.stringify(ai.picks), costCents: 1, stopReason: "end_turn", aiRunId: "00000000-0000-4000-8000-00000000a001" };
  }),
}));
const speech = { words: [] as Array<{ id: number; text: string; start: number; end: number }>, levels: [] as number[], calls: 0,
  /** whisper.cpp's percent reported by the recogniser: [value, ms to wait before it] */ progress: [] as Array<[number, number]> };
vi.mock("@/lib/video-editor/main-speech", () => ({
  recogniseMainOnServer: vi.fn(async (c: { pcm: Float32Array }, o?: { onProgress?: (p: number) => void }) => {
    speech.calls++;
    for (const [p, wait] of speech.progress) { await new Promise((ok) => setTimeout(ok, wait)); o?.onProgress?.(p); }
    // what the recogniser got: the level of the sound handed to whisper
    const size = 320; let best = -120;
    const dbs: number[] = [];
    for (let i = 0; i + size <= c.pcm.length; i += size) { let s = 0; for (let j = i; j < i + size; j++) s += c.pcm[j] ** 2; dbs.push(10 * Math.log10(s / size + 1e-12)); }
    dbs.sort((a, b) => a - b); best = dbs[Math.floor(0.95 * (dbs.length - 1))] ?? best;
    speech.levels.push(best);
    return { words: speech.words.map((w) => ({ ...w, raw: w.text })), via: speech.words.length ? "server" : "none", engine: "whisper.cpp" };
  }),
}));
vi.mock("@/lib/video-editor/speech-fix", async (orig) => ({
  ...(await orig<typeof import("@/lib/video-editor/speech-fix")>()),
  fixSpeechText: vi.fn(async (words: unknown) => ({ words, costCents: 0, outcome: "skipped" })),
}));
// pg-boss: the proxy prewarm jobs the build / the upload queue are only recorded
const queued = vi.hoisted(() => ({ calls: [] as Array<[string, Record<string, unknown>]> }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: vi.fn(async (name: string, data: Record<string, unknown>) => { queued.calls.push([name, data]); return "job"; }) }));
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
let video: typeof import("@/lib/video");
const D = () => dbm.db();
const S = () => dbm.schema;
const OWNER = "00000000-0000-4000-8000-0000000000c1";
const owner = (): Session => ({ userId: OWNER, role: "owner", name: "t", job: "owner" as Session["job"], businesses: ["polar", "homestory"],
  flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });

const DIR = "/tmp/good-video-test-src";
/** «Speech»: tone bursts of 2.6 s with 0.9 s pauses (as the remix test), at `amp`. */
const voice = (amp: number) => `aevalsrc='${amp}*sin(2*PI*180*t)*sin(2*PI*3*t)*lt(mod(t-0.5\\,3.5)\\,2.6)*gt(t\\,0.5)':s=48000`;
function clip(name: string, sec: number, pic: string, audio: string | null): Buffer {
  mkdirSync(DIR, { recursive: true });
  const out = `${DIR}/${name}.mp4`;
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", String(sec), "-i", `${pic}=s=360x640:r=25`,
    ...(audio ? ["-f", "lavfi", "-t", String(sec), "-i", audio] : []),
    "-map", "0:v", ...(audio ? ["-map", "1:a", "-c:a", "aac", "-shortest"] : []), "-c:v", "libx264", "-preset", "ultrafast", "-crf", "32", "-pix_fmt", "yuv420p", out]);
  return readFileSync(out);
}
let MAIN: Buffer, QUIET: Buffer, MUTE_MAIN: Buffer, B1: Buffer, B2: Buffer, B3: Buffer;

async function material(buf: Buffer, name: string) {
  const a = await assets.ingestBuffer({ buf, mime: "video/mp4", name, source: "web", userId: OWNER, business: "polar" });
  await D().update(S().materialItems).set({ state: "ready", title: name }).where(eq(S().materialItems.id, a.materialId));
  return a;
}
async function docOf(projectId: string) {
  const [v] = await D().select().from(S().videoVersions).where(and(eq(S().videoVersions.projectId, projectId), eq(S().videoVersions.version, 1)));
  return v;
}
const words = (n: number, from = 0.6) => Array.from({ length: n }, (_, i) => ({ id: i, text: i === n - 1 ? "beigas." : `vārds${i}`, start: +(from + i * 0.45).toFixed(2), end: +(from + i * 0.45 + 0.35).toFixed(2) }));

beforeAll(async () => {
  // proxies of this run in their own folder (never the shared cache)
  process.env.VIDEO_PROXY_DIR = (await import("node:fs")).mkdtempSync("/tmp/good-video-proxies-");
  MAIN = clip("main", 20, "testsrc2", voice(0.4));
  QUIET = clip("quiet", 12, "testsrc2", voice(0.01));
  MUTE_MAIN = clip("mute", 10, "testsrc2", "anullsrc=r=48000:cl=mono");
  B1 = clip("b1", 8, "mandelbrot", null);
  B2 = clip("b2", 8, "testsrc", null);
  B3 = clip("b3", 8, "smptebars", null);
  dbm = await import("@/lib/db");
  fm = await import("@/lib/video-editor/from-materials");
  flags = await import("@/lib/auth/flags");
  assets = await import("@/lib/assets");
  video = await import("@/lib/video");
}, 120_000);
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  const { clearSettingsCache } = await import("@/lib/settings");
  clearSettingsCache(); flags.clearFeatureFlagCache();
  await D().insert(S().users).values([{ id: OWNER, email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }] as never);
  await flags.setFeatureFlag("content.video", true);
  ai.picks = null; ai.calls = []; speech.words = []; speech.levels = []; speech.calls = 0;
});

// ------------------------------------------------------------------ pure rules

describe("«не резать»: по тексту запроса", () => {
  it("RU / LV / EN просьбы о готовом видео включают режим", () => {
    for (const t of ["просто графику и титры", "Видео уже смонтировано, добавь плашки", "не резать!", "Готовое видео — только титры", "без нарезки пожалуйста",
      "tikai grafiku un titrus", "video jau samontēts", "negriezt", "just captions and graphics", "already edited, don't cut"]) expect(wantsKeepWhole(t), t).toBe(true);
  });
  it("обычные просьбы о монтаже — нет", () => {
    for (const t of ["", "Сделай нарезку лучших моментов", "динамичный ролик про сауну", "Smuks video par pirti", "make a fast cut reel", "подсъёмы и плашки"]) expect(wantsKeepWhole(t), t).toBe(false);
  });
  it("целый кусок: одно видео от 0 до конца, подсъёмы только из других видео", () => {
    const c = wholeCut(0, [35.9, 8], [{ clip: 0, start: 1, end: 3, at: 5 }, { clip: 1, start: 1, end: 3.5, at: 6 }]);
    expect(c.segments).toEqual([{ clip: 0, start: 0, end: 35.9 }]);
    expect(c.seconds).toBe(35.9);
    expect(c.broll.map((b) => b.clip)).toEqual([1]);
    expect(wholeCut(0, [20], [{ clip: 0, start: 1, end: 3, at: 5 }]).broll).toEqual([]);
    expect(keepWholeRule(1)).toMatch(/broll верни пустым/u);
  });
  it("план автомонтажа для «не резать»: вырезы выброшены, подсъёмы сборки остаются", async () => {
    expect(withoutCuts({ cuts: [{ startSec: 1, endSec: 2 }] } as never)).toEqual({ cuts: [] });
    const { toProject } = await import("@/lib/video-editor/doc");
    const { projectFromClaude } = await import("@/lib/montage/claude/plan");
    const { keepFonts } = await import("@/lib/video-editor/plaques");
    const ins = [{ id: "broll-0", assetId: "00000000-0000-4000-8000-00000000b001", kind: "video" as const, name: "b", start: 3, end: 5.4, fade: true }];
    const base = { duration: 20, words: words(6), cards: [], overlays: [], zooms: [], captionOff: [], cuts: [], style: { group: "phrase" }, frame: {}, inserts: ins };
    const plan = { summary: "", cuts: [{ startSec: 2, endSec: 4 }], captions: { top: 0.7, uppercase: false, accentWords: [], fontSize: 60, hiddenRanges: [] }, animations: [] } as never;
    const cut = docWithPlan(base as never, plan, { toProject, projectFromClaude, keepFonts });
    expect(cut.cuts?.length).toBe(1);
    expect(cut.inserts).toEqual(ins);
    const whole = docWithPlan({ ...base, keepWhole: true } as never, plan, { toProject, projectFromClaude, keepFonts });
    expect(whole.cuts).toEqual([]);
    expect(whole.inserts).toEqual(ins);
    // the editor applies plans only through docWithPlan; the server's plan and revision get the constraint and drop cuts
    expect(readSrc("src/app/(app)/content/video/[id]/editor.tsx", "utf8")).toMatch(/return docWithPlan\(d, plan,/);
    const srv = readSrc("src/lib/video-editor/claude-montage.ts", "utf8");
    expect(srv.match(/c\.keepWhole \? KEEP_WHOLE_NOTE/gu)?.length).toBe(3);
    expect(srv.match(/withoutCuts\(/gu)?.length).toBe(4);
    expect(KEEP_WHOLE_NOTE).toMatch(/cuts пустой/u);
    expect(readSrc("src/app/api/video/projects/[id]/claude/route.ts", "utf8")).toMatch(/storedKeepWhole\(project\.id, project\.currentVersion\)/);
  });
});

describe("тихая речь: усиление перед VAD и whisper", () => {
  const tone = (amp: number, sec = 6) => {
    const a = new Float32Array(16_000 * sec);
    for (let i = 0; i < a.length; i++) { const t = i / 16_000; a[i] = (t % 2 < 1.4 ? 1 : 0) * amp * Math.sin(2 * Math.PI * 180 * t); }
    return a;
  };
  it("голос на −43 dB: VAD его не видел; после усиления — видит", () => {
    const quiet = tone(0.01);
    expect(speechLevel(quiet).p95Db).toBeLessThan(-40);
    expect(speechSpans(rmsWindows(quiet, 16_000))).toEqual([]);
    const n = normalizeSpeech(quiet);
    expect(n.gainDb).toBeGreaterThan(15);
    expect(speechLevel(n.pcm).p95Db).toBeGreaterThan(-24);
    expect(speechLevel(n.pcm).peakDb).toBeLessThanOrEqual(-0.9);
    expect(speechSpans(rmsWindows(n.pcm, 16_000)).length).toBeGreaterThan(0);
  });
  it("нормальный голос и тишина не трогаются", () => {
    expect(normalizeSpeech(tone(0.4)).gainDb).toBe(0);
    expect(normalizeSpeech(new Float32Array(16_000 * 3)).gainDb).toBe(0);
  });
  it("пустые титры всегда объяснены", () => {
    expect(speechOutcome({ words: 3, hasAudio: true, voiced: true })).toBe("ok");
    expect(speechOutcome({ words: 0, hasAudio: true, voiced: true })).toBe("failed");
    expect(speechOutcome({ words: 0, hasAudio: true, voiced: false })).toBe("no_speech");
    expect(speechOutcome({ words: 0, hasAudio: false, voiced: false })).toBe("no_speech");
  });
});

describe("подсъёмы: не теряются", () => {
  it("куски подсъёмов в segments режиссёра → подсъёмы на его шкале", () => {
    expect(strayBroll([{ clip: 0, start: 0, end: 4 }, { clip: 2, start: 1, end: 3 }, { clip: 0, start: 6, end: 10 }, { clip: 1, start: 0, end: 9 }], 0))
      .toEqual([expect.objectContaining({ clip: 2, start: 1, end: 3, at: 4 }), expect.objectContaining({ clip: 1, start: 0, end: 5, at: 8 })]);
  });
  it("по правилу: после хука, до призыва, каждые ~4 с, по очереди из клипов, живые места, не на лице", () => {
    const motion = [{ t: 1, score: 2 }, { t: 5, score: 40 }, { t: 7, score: 10 }];
    const out = autoBroll({ outSec: 20, clips: [{ clip: 1, duration: 8, motion }, { clip: 2, duration: 8 }], faces: [{ start: 10, end: 13 }] });
    expect(out.length).toBeGreaterThanOrEqual(3);
    for (const b of out) {
      expect(b.at).toBeGreaterThanOrEqual(2);
      expect(b.at + b.end - b.start).toBeLessThanOrEqual(20 - 2.5 + 1e-6);
      expect(b.end - b.start).toBeGreaterThanOrEqual(1.5);
      expect(b.end - b.start).toBeLessThanOrEqual(3);
      expect(b.at + (b.end - b.start) <= 10 || b.at >= 13).toBe(true);
    }
    expect(new Set(out.map((b) => b.clip))).toEqual(new Set([1, 2]));
    // clip 1's first piece is around its liveliest moment (t = 5)
    const first1 = out.find((b) => b.clip === 1)!;
    expect(first1.start).toBeLessThan(5); expect(first1.end).toBeGreaterThan(5);
    expect(autoBroll({ outSec: 4, clips: [{ clip: 1, duration: 8 }] })).toEqual([]);
  });
  it("рабочая копия удаляется только из папки сборки, никогда — оригинал из хранилища", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { existsSync } = await import("node:fs");
    const dir = await mkdtemp("/tmp/gv-dir-"), other = await mkdtemp("/tmp/gv-store-");
    await writeFile(`${dir}/copy.mp4`, "x"); await writeFile(`${other}/orig.mp4`, "x");
    expect(await fm.dropWorkingCopy(`${dir}/copy.mp4`, dir)).toBe(true);
    expect(existsSync(`${dir}/copy.mp4`)).toBe(false);
    expect(await fm.dropWorkingCopy(`${other}/orig.mp4`, dir)).toBe(false);
    expect(await fm.dropWorkingCopy(`${dir}/../${other.split("/").pop()}/orig.mp4`, dir)).toBe(false);
    expect(existsSync(`${other}/orig.mp4`)).toBe(true);
    expect(await fm.dropWorkingCopy("", dir)).toBe(false);
  });
  it("движение кадров считается по разнице соседних стоп-кадров", () => {
    const a = new Uint8Array(16).fill(10), b = new Uint8Array(16).fill(10), c = new Uint8Array(16).fill(200);
    expect(motionOf([{ t: 2, grey: b }, { t: 0, grey: a }, { t: 4, grey: c }])).toEqual([{ t: 1, score: 0 }, { t: 3, score: 190 }]);
  });
});

describe("подсъёмы: разнообразие и плотность (10.12: 13 с ролика, 2 подсъёма, c5 потерялся молча)", () => {
  const clips = [1, 2, 3, 4, 5].map((clip) => ({ clip, duration: [0, 8, 30, 12, 20, 15][clip], motion: [{ t: 3, score: 20 }, { t: 6, score: 5 }] }));
  it("наложение: предыдущий подсъём уступает место (обрезается), а не выбрасывается следующий; каждая потеря — с причиной", () => {
    const drops: string[] = [];
    // the live case: c3@1.8 for 3.2 s ran over c5@4.8 — c5 was dropped without a word
    const r = cleanBroll([{ clip: 2, start: 4, end: 7.2, at: 1.8 }, { clip: 4, start: 2, end: 5, at: 4.8 }, { clip: 2, start: 10, end: 12.5, at: 7.2 }], [19, 8, 30, 12, 20, 15], 13.26, (b, why) => drops.push(`c${b.clip + 1}@${b.at}: ${why}`));
    expect(r.map((b) => `c${b.clip + 1}@${b.at}`)).toEqual(["c3@1.8", "c5@4.8", "c3@7.2"]);
    expect(r[0].end - r[0].start).toBeCloseTo(2.7, 3);
    expect(drops).toEqual([]);
    // an insert that runs into one that cannot give way enough: the earlier one gives way down to 1.5 s, the later one MOVES ON (not dropped)
    const shifts: string[] = [];
    const r2 = cleanBroll([{ clip: 1, start: 0, end: 3, at: 2 }, { clip: 2, start: 0, end: 3, at: 2.5 }], [19, 8, 30], 13, (b, why) => drops.push(`c${b.clip + 1}@${b.at}: ${why}`), (b, to) => shifts.push(`c${b.clip + 1}@${b.at} → ${to}`));
    expect(drops).toEqual([]);
    expect(r2.map((b) => [b.clip, b.at, +(b.end - b.start).toFixed(2)])).toEqual([[1, 2, 1.5], [2, 3.8, 3]]);
    expect(shifts).toEqual(["c3@2.5 → 3.8"]);
    // the live case (10.12 evening): «c5@3.4 left out: overlaps c3@1.95 and it cannot give way» — c5 now goes right after c3
    const live = cleanBroll([{ clip: 2, start: 4, end: 7, at: 1.95 }, { clip: 4, start: 2, end: 4.5, at: 3.4 }], [18.9, 8, 30, 12, 20, 15], 14, (b, why) => drops.push(why));
    expect(drops).toEqual([]);
    expect(live.map((b) => `c${b.clip + 1}@${b.at}`)).toEqual(["c3@1.95", "c5@3.75"]);
    expect(live[0].end - live[0].start).toBeCloseTo(1.5, 3);
    // no room at all before the end: dropped, with where it was moved
    cleanBroll([{ clip: 1, start: 0, end: 3, at: 10 }, { clip: 2, start: 0, end: 3, at: 10.5 }], [19, 8, 30], 12.5, (b, why) => drops.push(`c${b.clip + 1}@${b.at}: ${why}`));
    expect(drops).toEqual([expect.stringMatching(/^c3@10\.5: overlaps c2@10; moved to 11\.8 s there is no room before the end/u)]);
    const late: string[] = [];
    smoothBroll([{ clip: 1, start: 0, end: 3, at: 12.5 }], [], 13.26, [19, 8], [], (b, why) => late.push(why));
    expect(late[0]).toMatch(/left on screen/u);
  });
  it("плотность: 13 с ролика → 3 подсъёма после хука из ≥ 2 разных клипов, не два одинаковых подряд", () => {
    const r = balanceBroll({ pieces: [{ clip: 2, start: 4, end: 6.4, at: 2.4 }], outSec: 13.26, clips });
    expect(r.want).toBe(3);
    expect(r.pieces).toHaveLength(3);
    for (const p of r.pieces) { expect(p.at).toBeGreaterThanOrEqual(2); expect(p.end - p.start).toBeGreaterThanOrEqual(1.8 - 1e-6); expect(p.at + p.end - p.start).toBeLessThanOrEqual(13.26 - 0.5 + 1e-6); }
    expect(new Set(r.pieces.map((p) => p.clip)).size).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < r.pieces.length; i++) {
      expect(r.pieces[i].clip).not.toBe(r.pieces[i - 1].clip);
      expect(r.pieces[i].at).toBeGreaterThanOrEqual(r.pieces[i - 1].at + (r.pieces[i - 1].end - r.pieces[i - 1].start) + 2 - 1e-6);
    }
    expect(r.notes.filter((n) => /^added/u.test(n))).toHaveLength(2);
    // a director's insert that leaves less room: still 2–3, never fewer than 2
    expect(balanceBroll({ pieces: [{ clip: 2, start: 4, end: 7, at: 5 }], outSec: 13.26, clips }).pieces.length).toBeGreaterThanOrEqual(2);
    // nothing from the director: still 3, round-robin over the given clips
    const none = balanceBroll({ pieces: [], outSec: 13.26, clips });
    expect(none.pieces.map((p) => p.clip)).toEqual(expect.arrayContaining([expect.any(Number)]));
    expect(new Set(none.pieces.map((p) => p.clip)).size).toBe(3);
    // 30 s → about one per 4 s
    expect(balanceBroll({ pieces: [], outSec: 30, clips }).pieces.length).toBeGreaterThanOrEqual(6);
  });
  it("тот же клип два раза подряд → второй берёт другой, наименее использованный клип (та же длина, живая часть)", () => {
    const r = balanceBroll({ pieces: [{ clip: 2, start: 4, end: 6.4, at: 2.5 }, { clip: 2, start: 10, end: 12.4, at: 6.5 }, { clip: 3, start: 1, end: 3, at: 10.4 }], outSec: 13.26, clips });
    expect(r.pieces.map((p) => p.clip)).toEqual([2, 1, 3]);
    expect(r.pieces[1].end - r.pieces[1].start).toBeCloseTo(2.4, 3);
    expect(r.notes[0]).toMatch(/same clip as the insert before → c2/u);
  });
  it("нет свободного места для третьего (живой случай «density: 2 of 3»): вставки раздвигаются, третья встаёт между ними", () => {
    // two director inserts in the middle of a 14 s reel leave no 1.8 s stretch with 2 s of main picture around it
    const r = balanceBroll({ pieces: [{ clip: 2, start: 4, end: 6.4, at: 4.2 }, { clip: 4, start: 2, end: 4.4, at: 8.6 }], outSec: 14, clips });
    expect(r.want).toBe(3);
    expect(r.notes.join("\n")).not.toMatch(/no free stretch/u);
    expect(r.pieces).toHaveLength(3);
    expect(new Set(r.pieces.map((p) => p.clip)).size).toBe(3);
    for (let i = 1; i < r.pieces.length; i++) expect(r.pieces[i].at).toBeGreaterThanOrEqual(r.pieces[i - 1].at + (r.pieces[i - 1].end - r.pieces[i - 1].start) + 2 - 1e-6);
    for (const p of r.pieces) { expect(p.at).toBeGreaterThanOrEqual(2); expect(p.end - p.start).toBeGreaterThanOrEqual(1.8 - 1e-6); expect(p.at + p.end - p.start).toBeLessThanOrEqual(14 - 0.5 + 1e-6); }
    expect(r.notes.some((n) => /moved to/u.test(n))).toBe(true);
    // the smoothing after it keeps all three (none overlaps, none dropped)
    const drops: string[] = [];
    expect(smoothBroll(r.pieces, [], 14, [18.9, 8, 30, 12, 20, 15], [], (_b, why) => drops.push(why))).toHaveLength(3);
    expect(drops).toEqual([]);
  });
  it("сглаживание: наложившийся подсъём сдвигается дальше, сохраняя длину (а не укорачивается до выброса)", () => {
    const out = smoothBroll([{ clip: 1, start: 0, end: 2.5, at: 3 }, { clip: 2, start: 1, end: 3.5, at: 4.5 }], [], 14, [19, 8, 30]);
    expect(out.map((b) => [b.at, +(b.end - b.start).toFixed(2)])).toEqual([[3, 2.5], [5.5, 2.5]]);
    // near the end: the earlier one gives way down to 1.8 s so the later still fits
    const end = smoothBroll([{ clip: 1, start: 0, end: 3, at: 8 }, { clip: 2, start: 1, end: 3, at: 9 }], [], 12.9, [19, 8, 30]);
    expect(end).toHaveLength(2);
    expect(end[0].end - end[0].start).toBeGreaterThanOrEqual(1.8 - 1e-6);
    expect(end[1].at + end[1].end - end[1].start).toBeLessThanOrEqual(12.6 + 1e-6);
  });
  it("лицо говорящего (keepFace) и один клип подсъёма: правила соблюдены", () => {
    const r = balanceBroll({ pieces: [], outSec: 13.26, clips: [clips[0]], faces: [{ start: 2, end: 8 }] });
    for (const p of r.pieces) expect(p.at >= 8 || p.at + (p.end - p.start) <= 2).toBe(true);
    expect(r.pieces.length).toBeGreaterThanOrEqual(1);
    expect(balanceBroll({ pieces: [], outSec: 13, clips: [] }).pieces).toEqual([]);
  });
});

// ------------------------------------------------------------------ keepFace protects only what matters (live 10.12)

/** The live run (Polar talking-head promo, IMG_2454 + 5 b-roll): one talk to camera, all three pieces marked keepFace by the director. */
const talk = (from: number, to: number, id0 = 0) => {
  const out: Array<{ id: number; text: string; start: number; end: number }> = [];
  for (let t = from, i = 0; t + 0.35 <= to; t += 0.45, i++) out.push({ id: id0 + i, text: `vārds${id0 + i}`, start: +t.toFixed(2), end: +(t + 0.35).toFixed(2) });
  out[out.length - 1].text += ".";
  return out;
};
const liveWords = [...talk(0.25, 8.1), ...talk(11.32, 15.42, 100), ...talk(15.46, 18.66, 200)];
const liveSegs: ClipSeg[] = [{ clip: 0, start: 0.22, end: 8.11, keepFace: true }, { clip: 0, start: 11.3, end: 15.44, keepFace: true }, { clip: 0, start: 15.44, end: 18.68, keepFace: true }];
const liveBroll = [{ clip: 3, start: 1, end: 3.5, at: 1.8 }, { clip: 2, start: 2, end: 4.5, at: 4.3 }, { clip: 2, start: 5, end: 7.5, at: 8.9 }];
const liveDur = [20, 8, 30, 12, 20, 15];
const liveBrollClips = [1, 2, 3, 4, 5].map((clip) => ({ clip, duration: liveDur[clip], motion: [{ t: 3, score: 20 }, { t: 6, score: 5 }] }));

describe("keepFace защищает только нужное: хук, призыв, интервью, края монолога (живой случай 10.12)", () => {
  it("монолог в камеру одним куском: защищены хук, призыв и края; середина открыта под подсъёмы", () => {
    const p = protectFaces([{ start: 0, end: 7.7 }, { start: 7.7, end: 11.8 }, { start: 11.8, end: 14.8 }], 14.8, { speaker: true, brollGiven: true });
    expect(p.ranges.map((r) => [r.start, r.end, r.why])).toEqual([[0, 2, "hook"], [0, 1.2, "speaker in"], [12.3, 14.8, "CTA"], [14, 14.8, "speaker out"]]);
    expect(p.notes[0]).toMatch(/^face protected: .*hook.*CTA.*; voice-over allowed over 1\.2–14\.0; open for b-roll after the hook 10\.3 of 12\.8 s \(80 %\)/u);
  });
  it("интервью (вопрос → ответ) остаётся целиком; если под подсъёмы остаётся < 35 %, оно уступает до краёв", () => {
    const iv = protectFaces([{ start: 3, end: 7, whole: true }], 20, { speaker: true, brollGiven: true });
    expect(iv.ranges.some((r) => r.why === "interview" && r.start === 3 && r.end === 7)).toBe(true);
    const long = protectFaces([{ start: 2.5, end: 15, whole: true }], 18, { speaker: true, brollGiven: true });
    expect(long.ranges.some((r) => r.why === "interview")).toBe(false);
    expect(long.notes.join("\n")).toMatch(/interview kept only at its edges/u);
    const open = 16 - long.ranges.reduce((n, r) => n + Math.max(0, Math.min(18, r.end) - Math.max(2, r.start)), 0);
    expect(open / 16).toBeGreaterThanOrEqual(FACE.minFree);
    // without b-roll videos the interview stays whole (nothing to make room for)
    expect(protectFaces([{ start: 2.5, end: 15, whole: true }], 18, { speaker: true, brollGiven: false }).ranges.some((r) => r.why === "interview")).toBe(true);
  });
  it("короткий ролик: защита никогда не съедает больше 65 % после хука, когда даны подсъёмы", () => {
    for (const out of [6, 8, 10, 14.8, 30]) {
      const p = protectFaces([{ start: 0, end: out * 0.3 }, { start: out * 0.3 + 0.5, end: out * 0.6, whole: true }, { start: out * 0.6 + 0.5, end: out }], out, { speaker: true, brollGiven: true });
      const after = out - FACE.hook;
      const prot = p.ranges.filter((r) => r.end > FACE.hook).sort((a, b) => a.start - b.start).reduce<Array<{ s: number; e: number }>>((u, r) => {
        const s0 = Math.max(FACE.hook, r.start), l = u.at(-1);
        if (l && s0 <= l.e) l.e = Math.max(l.e, r.end); else u.push({ s: s0, e: r.end });
        return u;
      }, []).reduce((n, x) => n + x.e - x.s, 0);
      expect((after - prot) / after, `${out} s`).toBeGreaterThanOrEqual(FACE.minFree - 1e-6);
    }
  });
  it("подсъём, стартующий на защищённом лице, сдвигается за него, а не выбрасывается", () => {
    const shifts: string[] = [], drops: string[] = [];
    const out = brollOffFaces([{ clip: 3, start: 1, end: 3.5, at: 1.8 }, { clip: 2, start: 2, end: 4.5, at: 6 }], [{ start: 0, end: 2 }, { start: 12.3, end: 14.8 }], (b, why) => drops.push(why), (b, to, why) => shifts.push(`c${b.clip + 1}@${b.at}→${to} ${why}`));
    expect(drops).toEqual([]);
    expect(out.map((b) => b.at)).toEqual([2.05, 6]);
    expect(shifts[0]).toMatch(/c4@1\.8→2\.05 past the speaker's protected face/u);
    // smoothing does the same
    const sm = smoothBroll([{ clip: 3, start: 1, end: 3.5, at: 1.8 }], [], 14.8, liveDur, [{ start: 0, end: 2 }, { start: 12.3, end: 14.8 }]);
    expect(sm).toHaveLength(1);
    expect(sm[0].at).toBeGreaterThanOrEqual(2);
  });
  it("живой случай: 3 куска keepFace, 14,8 с, 5 клипов подсъёмов → ≥ 3 подсъёма из ≥ 2 клипов, хук и призыв чистые, не один клип подряд", () => {
    const drops: string[] = [];
    const cut = assembleCut({ segments: liveSegs, broll: liveBroll }, liveDur.map((d, i) => ({ duration: d, words: i === 0 ? liveWords : [], spans: [] })), (b, why) => drops.push(`c${b.clip + 1}@${b.at}: ${why}`), undefined, { speaker: true, brollGiven: true });
    expect(cut.seconds).toBeGreaterThan(13);
    expect(cut.seconds).toBeLessThan(16.5);
    // before the fix the faces were the whole reel; now only the hook, the CTA and the edges
    expect(faceRangesOnOutput(cut.chosen.filter((x) => x.keepFace), cut.segments).reduce((n, f) => n + f.end - f.start, 0)).toBeGreaterThan(cut.seconds - 0.5);
    expect(cut.faceNotes[0]).toMatch(/^face protected: .*hook.*CTA/u);
    expect(drops.filter((d) => /keepFace/u.test(d))).toEqual([]);
    expect(wordsOnOutput(cut.segments, [liveWords]).length).toBeGreaterThan(20);
    // the build's one placement step
    const placed = placeBroll({ pieces: cut.candidates, outSec: cut.seconds, faces: cut.faces, clips: liveBrollClips, clipDur: liveDur, fill: true, onDrop: (b, why) => drops.push(`place c${b.clip + 1}@${b.at}: ${why}`) });
    const plan = placed.pieces;
    expect(plan.length, JSON.stringify({ plan, drops, notes: placed.notes, faces: cut.faces, out: cut.seconds })).toBeGreaterThanOrEqual(3);
    expect(new Set(plan.map((b) => b.clip)).size).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < plan.length; i++) {
      expect(plan[i].clip).not.toBe(plan[i - 1].clip);
      expect(plan[i].at).toBeGreaterThanOrEqual(plan[i - 1].at + (plan[i - 1].end - plan[i - 1].start) - 1e-6);
    }
    for (const b of plan) {
      expect(b.at).toBeGreaterThanOrEqual(FACE.hook);
      expect(b.at + (b.end - b.start)).toBeLessThanOrEqual(cut.seconds - FACE.cta + 1e-6);
      expect(b.end - b.start).toBeGreaterThanOrEqual(1.5 - 1e-6);
    }
    expect(drops).toEqual([]);
    // ≥ 35 % of the reel after the hook is open for b-roll
    expect(cut.faceNotes[0]).toMatch(/\((\d+) %\)$/u);
    expect(Number(/\((\d+) %\)$/u.exec(cut.faceNotes[0])![1])).toBeGreaterThanOrEqual(35);
  });
  it("регрессия 6752e6a0: окна 2,0–4,3 и 8,4–12,4 → ≥ 3 подсъёма из ≥ 2 клипов внутри окон, ничего не выброшено", () => {
    // exactly the live journal: protected 0.0–2.0 hook, 0.0–1.2 speaker in, 4.3–5.1 speaker out, 7.2–8.4 speaker in, 12.4–14.9 CTA,
    // 14.1–14.9 speaker out; 14.91 s; the director's b-roll c3@2.2, c4@8.2, c5@10.2 (on the output: c3@2.6, c4@7.8, c5@9.8)
    const faces = [{ start: 0, end: 2 }, { start: 0, end: 1.2 }, { start: 4.3, end: 5.1 }, { start: 7.2, end: 8.4 }, { start: 12.4, end: 14.9 }, { start: 14.1, end: 14.9 }];
    const outSec = 14.91;
    expect(openWindows(outSec, faces)).toEqual([{ start: 2, end: 4.3 }, { start: 5.1, end: 7.2 }, { start: 8.4, end: 12.4 }]);
    const drops: string[] = [];
    const r = placeBroll({
      pieces: [{ clip: 2, start: 4, end: 6.5, at: 2.6 }, { clip: 3, start: 1, end: 3.5, at: 7.8 }, { clip: 4, start: 2, end: 4.5, at: 9.8 }],
      outSec, faces, clips: liveBrollClips, clipDur: liveDur, fill: true, onDrop: (b, why) => drops.push(`c${b.clip + 1}@${b.at}: ${why}`),
    });
    expect(drops).toEqual([]);
    expect(r.pieces.length, r.notes.join("\n")).toBeGreaterThanOrEqual(3);
    expect(new Set(r.pieces.map((p) => p.clip)).size).toBeGreaterThanOrEqual(2);
    // all three director clips are on screen
    for (const c of [2, 3, 4]) expect(r.pieces.some((p) => p.clip === c), `c${c + 1}`).toBe(true);
    for (const [i, p] of r.pieces.entries()) {
      const end = p.at + p.end - p.start;
      expect(r.windows.some((w) => p.at >= w.start - 1e-6 && end <= w.end + 1e-6), `${p.at}–${end}`).toBe(true);
      expect(p.end - p.start).toBeGreaterThanOrEqual(1.5 - 1e-6);
      expect(p.end).toBeLessThanOrEqual(liveDur[p.clip] + 1e-6);
      if (i) { expect(p.clip).not.toBe(r.pieces[i - 1].clip); expect(p.at).toBeGreaterThanOrEqual(r.pieces[i - 1].at + r.pieces[i - 1].end - r.pieces[i - 1].start - 1e-6); }
    }
    // each director insert in the window nearest to its moment, in the director's order: c3 → 2.0–4.3, c4 and c5 share 8.4–12.4
    // (the window is split in two), as the owner laid it out: 2.0–4.3, 8.4–10.4, 10.4–12.4
    expect(r.pieces.map((p) => r.windows.findIndex((w) => p.at >= w.start - 1e-6 && p.at < w.end))).toEqual([0, 2, 2]);
    expect(r.pieces.map((p) => p.clip)).toEqual([2, 3, 4]);
    expect(r.pieces.map((p) => p.at)).toEqual([2, 8.4, 10.4]);
    const more = placeBroll({ pieces: [], outSec, faces, clips: liveBrollClips, clipDur: liveDur, fill: true, every: 2.5 });
    expect(more.pieces.filter((p) => p.at >= 8.4 - 1e-6).length).toBeGreaterThanOrEqual(2);
    expect(r.notes[0]).toMatch(/^open windows: 2\.0–4\.3, 5\.1–7\.2, 8\.4–12\.4/u);
  });
  it("регрессия 6752e6a0 через assembleCut: время режиссёра переносится на итоговую ленту по источнику (c3@2.2 ≈ 2.2), кандидаты не выбрасываются до размещения", () => {
    const w = [...talk(0.25, 6.05), ...talk(6.32, 8.15, 100), ...talk(11.32, 18.66, 200)];
    const segs: ClipSeg[] = [{ clip: 0, start: 0.22, end: 6.1, keepFace: true }, { clip: 0, start: 6.3, end: 8.2 }, { clip: 0, start: 11.3, end: 18.68, keepFace: true }];
    const drops: string[] = [];
    const cut = assembleCut({ segments: segs, broll: [{ clip: 2, start: 4, end: 6.5, at: 2.2 }, { clip: 3, start: 1, end: 3.5, at: 8.2 }, { clip: 4, start: 2, end: 4.5, at: 10.2 }] },
      liveDur.map((d, i) => ({ duration: d, words: i === 0 ? w : [], spans: [] })), (b, why) => drops.push(why), undefined, { speaker: true, brollGiven: true });
    expect(cut.candidates).toHaveLength(3);
    expect(Math.abs(cut.candidates[0].at - 2.2)).toBeLessThan(0.35);
    const r = placeBroll({ pieces: cut.candidates, outSec: cut.seconds, faces: cut.faces, clips: liveBrollClips, clipDur: liveDur, fill: true, onDrop: (b, why) => drops.push(why) });
    expect(drops).toEqual([]);
    expect(r.pieces.length, r.notes.join("\n")).toBeGreaterThanOrEqual(3);
    expect(new Set(r.pieces.map((p) => p.clip)).size).toBeGreaterThanOrEqual(2);
    for (const p of r.pieces) { expect(p.at).toBeGreaterThanOrEqual(FACE.hook - 1e-6); expect(p.at + p.end - p.start).toBeLessThanOrEqual(cut.seconds - FACE.cta + 1e-6); }
  });
  it("промпт режиссёра: keepFace только для хука, призыва и интервью; середина монолога — под подсъёмы", () => {
    const sys = pickSystem("lv");
    expect(sys).toMatch(/keepFace у куска = true только там, где зритель обязан видеть лицо/u);
    expect(sys).toMatch(/interview у куска = true/u);
    expect(sys).toMatch(/середину длинного монолога в камеру он закрывает подсъёмами как закадровый голос/u);
    expect(sys).not.toMatch(/Поверх таких кусков подсъёмы не ставятся/u);
  });
});

// ------------------------------------------------------------------ the build end to end

const picks = (segments: Picks["segments"], broll: Picks["broll"] = []): Picks => ({ title: "Rīts pie ezera", summary: "Тест", genre: MONTAGE_GENRE, segments, broll });
const MONTAGE_GENRE = "talking_head";

describe("сборка: основное + подсъёмы (B)", () => {
  it("режиссёр не поставил подсъёмов → сборка ставит их сама из обоих видео, после хука; автомонтаж их сохраняет", async () => {
    const m = await material(MAIN, "IMG_2454.MOV"), b1 = await material(B1, "b1.MOV"), b2 = await material(B2, "b2.MOV");
    speech.words = words(30);
    ai.picks = picks([{ clip: 0, start: 0.5, end: 14, why: "", keepFace: false, fragment: false }], []);
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId, b1.materialId, b2.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "Rīta video", aiConsent: true }, () => undefined);
    expect(r.inserts).toBeGreaterThanOrEqual(2);
    expect(r.speech).toBe("ok");
    const v = await docOf(r.projectId);
    const doc = v.doc as { inserts?: Array<{ start: number; end: number; kind: string }>; buildLog?: string[]; keepWhole?: boolean; words: unknown[] };
    expect(doc.inserts?.length).toBe(r.inserts);
    for (const x of doc.inserts!) { expect(x.start).toBeGreaterThanOrEqual(1.5); expect(x.kind).toBe("video"); }
    // both b-roll videos are on screen
    expect(new Set(r.broll.map((b) => b.clip))).toEqual(new Set([1, 2]));
    expect(doc.buildLog?.some((l) => /^[\d.]+ s · b-roll: added c\d/u.test(l))).toBe(true);
    expect(doc.buildLog?.some((l) => /b-roll plan: \d insert\(s\) from 2 clip\(s\)/u.test(l))).toBe(true);
    expect(v.note).toMatch(/подсъёмов \d/u);
    expect(doc.keepWhole).toBeUndefined();
    expect(doc.words.length).toBeGreaterThan(0);
    // the b-roll originals in «Материалы» are untouched (local storage gave the stored file itself; the build deleted it)
    const { existsSync } = await import("node:fs");
    for (const a of [b1, b2]) {
      const [row] = await D().select().from(S().assets).where(eq(S().assets.id, a.id));
      expect(existsSync(`/tmp/polar-test-storage/${row.storageKey}`)).toBe(true);
    }
  }, 180_000);

  it("подсъём, который режиссёр сунул в segments, становится подсъёмом; свои подсъёмы режиссёра сохраняются", async () => {
    const m = await material(MAIN, "IMG_2454.MOV"), b1 = await material(B1, "b1.MOV");
    speech.words = words(30);
    ai.picks = picks([
      { clip: 0, start: 0.5, end: 7, why: "", keepFace: false, fragment: false },
      { clip: 1, start: 2, end: 4.5, why: "", keepFace: false, fragment: false },
      { clip: 0, start: 7, end: 14, why: "", keepFace: false, fragment: false },
    ], [{ clip: 1, start: 5, end: 7.5, at: 8.5, why: "деталь" }]);
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId, b1.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "Rīta video", aiConsent: true }, () => undefined);
    // the stray piece and the director's own insert both stay (the density rule may add one more of this only b-roll video)
    expect(r.broll.filter((b) => b.clip === 1).length).toBeGreaterThanOrEqual(2);
    expect(r.broll.some((b) => Math.abs(b.at - 8.5) < 0.6)).toBe(true);
    expect(r.segments.every((sg) => sg.clip === 0)).toBe(true);
    const doc = (await docOf(r.projectId)).doc as { buildLog?: string[] };
    expect(doc.buildLog?.some((l) => /put 1 b-roll piece/u.test(l))).toBe(true);
  }, 180_000);
});

describe("сборка: монолог в камеру, весь помечен keepFace (живой случай 10.12)", () => {
  it("≥ 3 подсъёма из ≥ 2 клипов, хук и призыв чистые, журнал объясняет защиту и расстановку", async () => {
    const m = await material(MAIN, "IMG_2454.MOV"), b1 = await material(B1, "b1.MOV"), b2 = await material(B2, "b2.MOV"), b3 = await material(B3, "b3.MOV");
    speech.words = liveWords;
    ai.picks = picks(liveSegs.map((x) => ({ ...x, why: "", keepFace: true, interview: false, fragment: false })), liveBroll.map((b) => ({ ...b, clip: Math.min(b.clip, 3), why: "" })));
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId, b1.materialId, b2.materialId, b3.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "Polar promo", aiConsent: true }, () => undefined);
    const doc = (await docOf(r.projectId)).doc as { duration: number; inserts?: Array<{ start: number; end: number }>; buildLog: string[] };
    const log = doc.buildLog.join("\n");
    expect(r.inserts, log).toBeGreaterThanOrEqual(3);
    expect(new Set(r.broll.map((b) => b.clip)).size).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < r.broll.length; i++) expect(r.broll[i].clip).not.toBe(r.broll[i - 1].clip);
    for (const x of doc.inserts!) {
      expect(x.start).toBeGreaterThanOrEqual(FACE.hook - 1e-6);
      expect(x.end).toBeLessThanOrEqual(doc.duration - FACE.cta + 0.05);
    }
    expect(log).not.toMatch(/left out: starts on the speaker's face/u);
    expect(log).not.toMatch(/no free stretch/u);
    expect(log).toMatch(/b-roll: face protected: 0\.0–[\d.]+ (speaker in|hook).*CTA.*voice-over allowed over .*open for b-roll after the hook [\d.]+ of [\d.]+ s \(\d+ %\)/u);
    expect(log).toMatch(/b-roll plan: [3-9] insert\(s\) from [2-9] clip\(s\)/u);
  }, 180_000);
});

describe("сборка: 4K без прокси читается только кусками; прокси делается при загрузке и берётся следующей сборкой", () => {
  it("первая сборка: ни одного полного перекодирования 4K; прокси ставится в очередь; после фонового прокси — «proxy: prewarmed»", async () => {
    const big = `${DIR}/big4k.mp4`;
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", "6", "-i", "testsrc2=s=2160x3840:r=10", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "35", "-g", "10", "-sc_threshold", "0", "-pix_fmt", "yuv420p", big]);
    queued.calls = [];
    const m = await material(MAIN, "IMG_2454.MOV"), b4k = await material(readFileSync(big), "IMG_2455.MOV");
    const go = async () => {
      speech.words = words(30);
      ai.picks = picks([{ clip: 0, start: 0.5, end: 14, why: "", keepFace: false, fragment: false }], [{ clip: 1, start: 1, end: 3.5, at: 4 }]);
      return fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId, b4k.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "Rīta video", aiConsent: true }, () => undefined);
    };
    const r1 = await go();
    const log1 = ((await docOf(r1.projectId)).doc as { buildLog: string[] }).buildLog.join("\n");
    expect(r1.inserts).toBeGreaterThanOrEqual(2);
    expect(log1).toMatch(/clip 2 \(b-roll\): 6\.0 s 2160×3840, proxy: none — read from the source \(pieces only\), frames \d+ key frames of the source/u);
    // never a whole-file transcode inside the build
    expect(log1).not.toMatch(/proxy 2160×3840 6\.0 s →/u);
    // where the time went: every step has its seconds
    expect(log1).toMatch(/main speech: 30 words via server \(whisper\.cpp\) in [\d.]+ s/u);
    expect(log1).toMatch(/director: [\d.]+ s/u);
    expect(log1).toMatch(/render: 1 piece\(s\) in one pass, [\d.]+ s/u);
    expect(log1).toMatch(/b-roll clips: \d of \d in [\d.]+ s/u);
    // the b-roll clips are 1080×1920, cut from the 4K original window only (1 s of spare picture each side)
    const doc1 = (await docOf(r1.projectId)).doc as { inserts: Array<{ assetId: string; start: number; end: number; from: number; srcDur: number }> };
    const [ins] = await D().select().from(S().assets).where(eq(S().assets.id, doc1.inserts[0].assetId));
    const p = await video.probe(`/tmp/polar-test-storage/${ins.storageKey}`);
    expect([p.width, p.height]).toEqual([1080, 1920]);
    expect(p.duration).toBeLessThanOrEqual(doc1.inserts[0].end - doc1.inserts[0].start + 2 + 0.2);
    // its proxy is queued (low priority) — at upload and again by the build that missed it
    expect(queued.calls.filter(([n, d]) => n === "proxy-asset" && d.assetId === b4k.id).length).toBeGreaterThanOrEqual(1);
    // the background job (as the worker runs it) makes the proxy …
    const { prewarmAssetProxy, LowPriorityRunner } = await import("@/lib/video-editor/proxy-prewarm");
    expect(await prewarmAssetProxy(b4k.id, { runner: new LowPriorityRunner(() => false, { pollMs: 10 }) })).toBe("made");
    // … and the next build reads it: no 4K decoded, the AI's frames kept with the proxy
    const r2 = await go();
    const log2 = ((await docOf(r2.projectId)).doc as { buildLog: string[] }).buildLog.join("\n");
    expect(log2).toMatch(/clip 2 \(b-roll\): 6\.0 s 2160×3840, proxy: prewarmed, frames \d+ kept with the proxy/u);
    expect(log2).not.toMatch(/proxy 2160×3840 6\.0 s →|read from the source/u);
  }, 240_000);
});

describe("сборка «не резать» и пустые титры (A)", () => {
  it("одно готовое видео: целиком, без вырезов, без подсъёмов поверх; тихий голос усилен перед распознаванием", async () => {
    const m = await material(QUIET, "Rits_pie_ezera.mp4");
    speech.words = words(20);
    ai.picks = picks([{ clip: 0, start: 2, end: 6, why: "", keepFace: false, fragment: false }], [{ clip: 0, start: 1, end: 3, at: 4, why: "" }]);
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "просто графику и титры", aiConsent: true, keepWhole: true }, () => undefined);
    expect(r.keepWhole).toBe(true);
    expect(r.segments).toEqual([{ clip: 0, start: 0, end: expect.closeTo(12, 0) }]);
    expect(r.inserts).toBe(0);
    const v = await docOf(r.projectId);
    const doc = v.doc as { duration: number; keepWhole?: boolean; cuts: unknown[]; words: unknown[]; inserts?: unknown[]; buildLog?: string[]; autoMontage?: { request: string } };
    expect(doc.duration).toBeGreaterThan(11.5);
    expect(doc.keepWhole).toBe(true);
    expect(doc.cuts).toEqual([]);
    expect(doc.inserts).toBeUndefined();
    expect(doc.words.length).toBe(20);
    // the person's text is kept as is (the constraint lives in keepWhole, never written into their text)
    expect(doc.autoMontage?.request).toBe("просто графику и титры");
    // the director was told; the recogniser got the voice at a normal level (it was ≈ −43 dB)
    expect(ai.calls[0].text).toMatch(/ВИДЕО УЖЕ СМОНТИРОВАНО/u);
    expect(speech.calls).toBe(1);
    expect(speech.levels[0]).toBeGreaterThan(-26);
    expect(doc.buildLog?.some((l) => /gain \+\d/u.test(l))).toBe(true);
    const [asset] = await D().select().from(S().assets).where(eq(S().assets.id, r.assetId));
    const out = await video.probe(`/tmp/polar-test-storage/${asset.storageKey}`);
    expect(out.duration).toBeGreaterThan(11.5);
  }, 180_000);

  it("голос есть, распознавание ничего не дало → «failed», не молчаливый пустой результат", async () => {
    const m = await material(QUIET, "Rits_pie_ezera.mp4");
    speech.words = [];
    ai.picks = picks([{ clip: 0, start: 0, end: 12, why: "", keepFace: false, fragment: false }]);
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "только титры", aiConsent: true, keepWhole: true }, () => undefined);
    expect(r.words).toBe(0);
    expect(r.speech).toBe("failed");
    expect(r.summary).toMatch(/Распознать речь не удалось/u);
    const v = await docOf(r.projectId);
    expect((v.doc as { buildSpeech?: string }).buildSpeech).toBe("failed");
    expect(v.note).toMatch(/речь не распозналась/u);
    // «не резать»: the draft IS the main video's sound — no second identical pass on it (12.12: it doubled a 4:19 reel's wait)
    expect(speech.calls).toBe(1);
  }, 180_000);

  it("12.12: the main speech's own percent reaches the job (stage «speech», progress and «N%» in the note) — never a frozen bar", async () => {
    const m = await material(MAIN, "polar_reel.mp4");
    speech.words = words(30);
    // one value while the files are still prepared, then two more during the speech step (1 s apart: the job is updated at most once a second)
    speech.progress = [[0.3, 0], [0.55, 1200], [0.8, 1200]];
    ai.picks = picks([{ clip: 0, start: 0, end: 20, why: "", keepFace: false, fragment: false }], []);
    const seen: Array<{ st: string; note?: string; p?: number }> = [];
    try {
      await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "tikai titri", aiConsent: true, keepWhole: true }, (st, note, p) => { seen.push({ st, note, p }); });
    } finally { speech.progress = []; }
    const sp = seen.filter((x) => x.st === "speech" && typeof x.p === "number");
    expect(sp.length).toBeGreaterThanOrEqual(2);
    expect(sp.map((x) => x.p)).toEqual([...sp.map((x) => x.p)].sort((a, b) => a! - b!));
    expect(sp[sp.length - 1].p).toBe(0.8);
    expect(sp[sp.length - 1].note).toMatch(/80%/u);
  }, 180_000);

  it("в видео тишина → «no_speech», распознавание не гоняется зря", async () => {
    const m = await material(MUTE_MAIN, "tishina.mp4");
    ai.picks = picks([{ clip: 0, start: 0, end: 10, why: "", keepFace: false, fragment: false }]);
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "только титры", aiConsent: true, keepWhole: true }, () => undefined);
    expect(r.speech).toBe("no_speech");
    expect(speech.calls).toBe(0);
    expect(((await docOf(r.projectId)).doc as { buildSpeech?: string }).buildSpeech).toBe("no_speech");
  }, 180_000);

  it("«не резать» с подсъёмами: основное целиком, подсъёмы из других видео есть", async () => {
    const m = await material(MAIN, "IMG_2454.MOV"), b1 = await material(B1, "b1.MOV");
    speech.words = words(30);
    ai.picks = picks([{ clip: 0, start: 0, end: 20, why: "", keepFace: false, fragment: false }], []);
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId, b1.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "uz gatavo video tikai grafiku", aiConsent: true, keepWhole: true }, () => undefined);
    expect(r.segments).toHaveLength(1);
    expect(r.seconds).toBeGreaterThan(19.5);
    expect(r.inserts).toBeGreaterThanOrEqual(2);
    expect(r.broll.every((b) => b.clip === 1 && b.at >= 2)).toBe(true);
  }, 180_000);
});

describe("экран «Новый ролик» и редактор (исходник)", () => {
  const start = readSrc("src/app/(app)/content/video/start.tsx", "utf8");
  it("«не резать» (owner 12.12: без галочки): строка «Видео целиком» по тексту, нажатие человека переживает перезагрузку и уходит на сервер", () => {
    expect(start).not.toMatch(/data-testid="start-keep-whole"/u);
    expect(start).toMatch(/data-testid=\{`start-intent-\$\{x\.id\}`\}/u);
    expect(start).toMatch(/intent: overrides, roles: mineRoles \}/u);
    expect(start).toMatch(/request, keepWhole: intent\.whole,/u);
  });
  it("готово без титров — экран говорит, почему, и не прыгает в редактор молча", () => {
    expect(start).toMatch(/sp === "no_speech" \|\| sp === "failed"/u);
    expect(start).toMatch(/data-testid="start-done"/u);
    const ed = readSrc("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
    expect(ed).toMatch(/data-testid="captions-build-speech"/u);
    expect(ed).toMatch(/buildSpeech: proj\.buildSpeech/u);
  });
});
