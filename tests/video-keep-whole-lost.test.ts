/**
 * Owner 12.12, two dead-simple things that failed on the live site:
 *  1. «Видео уже смонтировано — не резать» refused an edited 4:19 reel («длиннее 3 мин … Снимите «не резать»»). Now an edited video up to
 *     10 min goes whole: the build (whole draft re-encoded with a capped bitrate and progress), the project, «Только титры», the speech of a
 *     long recording (Gemini in pieces / whisper.cpp), the browser export (bitrate capped under the upload limit). B-roll keeps off the hook
 *     (first 2 s) and the CTA (last 2.5 s) through the one placeBroll of the cut path.
 *  2. Five pool originals were lost (old dropWorkingCopy bug) and a montage died on «ffprobe exited 1: … No such file or directory». Now
 *     every chosen file is checked before work: a lost b-roll is left out with a human note, a lost main video is a human 410 before any
 *     work; a missing original is fetched again by its Telegram file_id (bytes = stored SHA-256) or marked lost — the pickers show
 *     «Файл потерян — пришлите заново» and never add it; sending the same file again puts its bytes back; a build leaves every original.
 * The build runs for real (ffmpeg on generated clips, the database, the local storage); the AI, the recogniser and the music are mocked.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { fitsEditor } from "@/lib/video-editor/new-video";
import { exportBitrateCap } from "@/lib/video-editor/client/export-mp4";
import { enginePlan, engineTimeoutMs } from "@/lib/video-editor/speech-engines";
import { splitForCloud, transcribeSegmentsLong } from "@/lib/video-editor/montage-asr";

useTestEnv();

type Picks = { title: string; summary: string; genre: string; segments: Array<Record<string, unknown>>; broll: Array<Record<string, unknown>> };
const ai = { picks: null as Picks | null, calls: 0 };
vi.mock("@/lib/ai", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai")>()),
  aiReadyFor: vi.fn(async () => null),
  askJson: vi.fn(async () => { ai.calls++; return { text: JSON.stringify(ai.picks), costCents: 1, stopReason: "end_turn", aiRunId: "00000000-0000-4000-8000-00000000a001" }; }),
}));
const speech = { words: [] as Array<{ id: number; text: string; start: number; end: number }>, calls: 0 };
vi.mock("@/lib/video-editor/main-speech", () => ({
  recogniseMainOnServer: vi.fn(async () => { speech.calls++; return { words: speech.words.map((w) => ({ ...w, raw: w.text })), via: "server", engine: "whisper.cpp" }; }),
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
let orig: typeof import("@/lib/pool/originals");
const D = () => dbm.db();
const S = () => dbm.schema;
const STORE = "/tmp/polar-test-storage";
const OWNER = "00000000-0000-4000-8000-0000000000c1";
const owner = (): Session => ({ userId: OWNER, role: "owner", name: "t", job: "owner" as Session["job"], businesses: ["polar", "homestory"],
  flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });

const DIR = "/tmp/keep-whole-test-src";
const voice = `aevalsrc='0.4*sin(2*PI*180*t)*sin(2*PI*3*t)*lt(mod(t-0.5\\,3.5)\\,2.6)*gt(t\\,0.5)':s=16000`;
function clip(name: string, sec: number, pic: string, audio: string | null): Buffer {
  mkdirSync(DIR, { recursive: true });
  const out = `${DIR}/${name}.mp4`;
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", String(sec), "-i", `${pic}${pic.includes("=") ? ":" : "="}s=180x320:r=10`,
    ...(audio ? ["-f", "lavfi", "-t", String(sec), "-i", audio] : []),
    "-map", "0:v", ...(audio ? ["-map", "1:a", "-c:a", "aac", "-b:a", "32k", "-shortest"] : []), "-c:v", "libx264", "-preset", "ultrafast", "-crf", "36", "-pix_fmt", "yuv420p", out]);
  return readFileSync(out);
}
let LONG: Buffer, MID: Buffer, B1: Buffer, B2: Buffer, B3: Buffer;

async function material(buf: Buffer, name: string) {
  const a = await assets.ingestBuffer({ buf, mime: "video/mp4", name, source: "web", userId: OWNER, business: "polar" });
  await D().update(S().materialItems).set({ state: "ready", title: name }).where(eq(S().materialItems.id, a.materialId));
  const [row] = await D().select().from(S().assets).where(eq(S().assets.id, a.id));
  return { ...a, key: row.storageKey, sha: createHash("sha256").update(buf).digest("hex") };
}
const fileOf = (key: string) => `${STORE}/${key}`;
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const picks = (segments: Picks["segments"], broll: Picks["broll"] = []): Picks => ({ title: "Gatavs video", summary: "Тест", genre: "talking_head", segments, broll });
/** words over the whole 4:19 — the last ones after the old 3-min clamp */
const wordsOver = (sec: number) => Array.from({ length: Math.floor((sec - 2) / 2) }, (_, i) => ({ id: i, text: `vārds${i}`, start: +(1 + i * 2).toFixed(2), end: +(1.6 + i * 2).toFixed(2) }));

beforeAll(async () => {
  process.env.VIDEO_PROXY_DIR = (await import("node:fs")).mkdtempSync("/tmp/keep-whole-proxies-");
  LONG = clip("long", 259, "color=c=blue", voice);
  MID = clip("mid", 200, "color=c=orange", voice);
  B1 = clip("b1", 8, "testsrc", null);
  B2 = clip("b2", 8, "smptebars", null);
  B3 = clip("b3", 8, "mandelbrot", null);
  dbm = await import("@/lib/db");
  fm = await import("@/lib/video-editor/from-materials");
  flags = await import("@/lib/auth/flags");
  assets = await import("@/lib/assets");
  orig = await import("@/lib/pool/originals");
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
  await D().insert(S().users).values([{ id: OWNER, email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }] as never);
  await flags.setFeatureFlag("content.video", true);
  ai.picks = null; ai.calls = 0; speech.words = []; speech.calls = 0;
});

// ------------------------------------------------------------------ 1. «не резать» for a long edited video

describe("«не резать»: хук и призыв без подсъёмов — тем же placeBroll, что и нарезка", () => {
  it("4:19: подсъёмы режиссёра в первых 2 с и последних 2,5 с сдвигаются внутрь, лицо на хуке и призыве открыто", () => {
    const c = fm.wholeCut(0, [259, 8, 8], [{ clip: 1, start: 0, end: 3, at: 0.2 }, { clip: 2, start: 1, end: 4, at: 257.5 }, { clip: 1, start: 4, end: 7, at: 100 }]);
    expect(c.segments).toEqual([{ clip: 0, start: 0, end: 259 }]);
    expect(c.faces).toEqual(expect.arrayContaining([{ start: 0, end: 2 }, { start: 256.5, end: 259 }]));
    expect(c.broll.length).toBe(3);
    for (const b of c.broll) {
      expect(b.at).toBeGreaterThanOrEqual(2);
      expect(b.at + (b.end - b.start)).toBeLessThanOrEqual(256.5 + 1e-6);
    }
    expect(c.faceNotes.join(" ")).toMatch(/hook/u);
  });
  it("правило режиссёру называет и хук, и призыв", () => {
    expect(fm.keepWholeRule(2)).toMatch(/не в первые 2 с и не в последние 2,5 с/u);
  });
});

describe("пределы: целое видео до 10 мин везде, где оно идёт целиком", () => {
  it("редактор и «Только титры» берут 4:19 (до 10 мин); больше — нет", () => {
    expect(VIDEO_LIMITS.maxWholeSeconds).toBe(600);
    expect(fitsEditor({ bytes: 150 * 1024 ** 2, duration: 259 })).toBe(true);
    expect(fitsEditor({ bytes: 150 * 1024 ** 2, duration: 601 })).toBe(false);
    expect(VIDEO_LIMITS.maxServerSpeechSeconds).toBeGreaterThanOrEqual(VIDEO_LIMITS.maxWholeSeconds);
  });
  it("экспорт в браузере: короткий — прежнее высокое качество, длинный — битрейт под лимит загрузки", () => {
    expect(exportBitrateCap(60)).toBeNull();
    for (const sec of [259, 600]) {
      const bps = exportBitrateCap(sec)!;
      expect(bps).toBeGreaterThan(1_000_000);
      expect(((bps + 192_000) * sec) / 8).toBeLessThan(VIDEO_LIMITS.maxExportBytes);
    }
  });
  it("речь длиннее 3 мин: облако одним запросом — нет, Gemini кусками и whisper.cpp — да", () => {
    expect(enginePlan({ business: "homestory", cloudAllowed: true, cloudProvider: "elevenlabs", whisper: true, gemini: true, seconds: 259 })).toEqual(["gemini", "whisper"]);
    expect(enginePlan({ business: "homestory", cloudAllowed: true, cloudProvider: "elevenlabs", whisper: true, gemini: true, seconds: 60 })).toEqual(["cloud", "gemini", "whisper"]);
    expect(engineTimeoutMs("gemini", 600)).toBeGreaterThan(engineTimeoutMs("gemini", 60));
  });
  it("запись 4:19 режется на куски ≤ 170 с в тишине, время кусков возвращается на всю запись", async () => {
    const rate = 16_000, pcm = new Float32Array(259 * rate);
    for (let i = 0; i < pcm.length; i++) { const t = i / rate; pcm[i] = (t % 3 < 2.4 ? 0.3 : 0) * Math.sin(2 * Math.PI * 200 * t); }
    const parts = splitForCloud(pcm, rate);
    expect(parts.length).toBe(2);
    expect(parts[0].start).toBe(0);
    expect(parts[1].end).toBeCloseTo(259, 1);
    expect(parts[0].end).toBeLessThanOrEqual(170);
    // the cut is in a pause (2.4–3.0 of every 3 s)
    expect(parts[0].end % 3).toBeGreaterThan(2.35);
    const seen: number[] = [];
    const ask = vi.fn(async (req: { seconds: number }) => { seen.push(req.seconds); return { text: JSON.stringify({ segments: [{ start: 1, end: 2, text: "labdien" }] }), costCents: 0 }; });
    const segs = await transcribeSegmentsLong({ business: "homestory", projectId: "00000000-0000-4000-8000-000000000001", userId: null, pcm, language: "lv" }, ask as never);
    expect(seen.every((s) => s <= 170.01)).toBe(true);
    expect(segs.map((s) => s.start)).toEqual([1, +(parts[1].start + 1).toFixed(3)]);
  });
});

describe("сборка «не резать» 4:19 с титрами и подсъёмами (живой случай 12.12)", () => {
  it("видео целиком, все титры до конца (не обрезаны на 3 мин), подсъёмы не на хуке и не на призыве, оригиналы на месте", async () => {
    const m = await material(LONG, "video.mp4"), b1 = await material(B1, "IMG_b1.MOV"), b2 = await material(B2, "IMG_b2.MOV");
    speech.words = wordsOver(259);
    ai.picks = picks([{ clip: 0, start: 0, end: 259, why: "", keepFace: false, fragment: false }], [{ clip: 1, start: 0, end: 3, at: 0.5 }, { clip: 2, start: 1, end: 4, at: 257 }]);
    const stages: string[] = [];
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId, b1.materialId, b2.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "Видео уже смонтировано", aiConsent: true, keepWhole: true },
      (st, note) => stages.push(`${st}${note ? ` ${note}` : ""}`));
    expect(r.keepWhole).toBe(true);
    expect(r.segments).toEqual([{ clip: 0, start: 0, end: expect.closeTo(259, 0) }]);
    expect(r.seconds).toBeGreaterThan(258);
    // the render showed how far it is
    expect(stages.some((x) => /^render видео целиком \d+\/259 с$/u.test(x))).toBe(true);
    const [v] = await D().select().from(S().videoVersions).where(and(eq(S().videoVersions.projectId, r.projectId), eq(S().videoVersions.version, 1)));
    const doc = v.doc as { duration: number; keepWhole?: boolean; cuts: unknown[]; words: Array<{ end: number }>; inserts?: Array<{ start: number; end: number }> };
    expect(doc.duration).toBeGreaterThan(258);
    expect(doc.keepWhole).toBe(true);
    expect(doc.cuts).toEqual([]);
    expect(doc.words.length).toBe(speech.words.length);
    expect(Math.max(...doc.words.map((w) => w.end))).toBeGreaterThan(250);
    expect(doc.inserts?.length ?? 0).toBeGreaterThanOrEqual(2);
    for (const x of doc.inserts ?? []) { expect(x.start).toBeGreaterThanOrEqual(2); expect(x.end).toBeLessThanOrEqual(doc.duration - 2.5 + 0.01); }
    // no original was touched by the build (local storage: objectToFile gives the stored file itself)
    for (const x of [m, b1, b2]) { expect(existsSync(fileOf(x.key))).toBe(true); expect(sha(fileOf(x.key))).toBe(x.sha); }
  }, 600_000);

  it("длиннее 10 мин — человеческий ответ, путь целиком (разделить), никогда «снимите не резать»", async () => {
    const m = await material(B1, "long.mp4");
    await D().update(S().assets).set({ durationSec: 700 }).where(eq(S().assets.id, m.id));
    const e = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", request: "не резать", aiConsent: true, keepWhole: true }, () => undefined).catch((x) => x);
    expect(e.status).toBe(413);
    expect(e.message).toMatch(/Разделите ролик на части до 10 мин/u);
    expect(e.message).not.toMatch(/Снимите/u);
  });
});

describe("«Только титры» для видео длиннее 3 мин", () => {
  it("проект из видео 3:20 создаётся целиком (длина не обрезана), сохраняется следующая версия", async () => {
    const svc = await import("@/lib/video-editor/service");
    const m = await material(MID, "IMG_2573.MP4");
    const r = await svc.createCaptionsProjectFromAsset(owner(), { business: "polar", assetId: m.id, language: "lv" });
    const p = await svc.getProject(owner(), r.id);
    expect(p.durationSec).toBeGreaterThan(199);
    const { doc } = await svc.getVersion(owner(), r.id, 1);
    expect(doc.duration).toBeGreaterThan(199);
    const words = Array.from({ length: 50 }, (_, i) => ({ id: i, text: `w${i}`, start: i * 4, end: i * 4 + 0.5 }));
    await expect(svc.saveVersion(owner(), r.id, { doc: { ...doc, words }, baseVersion: 1, source: "transcript" })).resolves.toMatchObject({ version: 2 });
  });
});

// ------------------------------------------------------------------ 2. lost originals

describe("потерянные оригиналы: сборка", () => {
  it("потерянный подсъём пропущен с понятной заметкой, ролик собран; запись помечена «потерян»", async () => {
    const m = await material(B1, "IMG_main.MOV"), b1 = await material(B2, "IMG_2446.MOV"), lost = await material(B3, "IMG_2450.MOV");
    // the 09.12 bug: the stored file of one b-roll is gone
    rmSync(fileOf(lost.key));
    speech.words = wordsOver(8);
    ai.picks = picks([{ clip: 0, start: 0, end: 8 }], [{ clip: 2, start: 0, end: 2, at: 3 }]);
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId, b1.materialId, lost.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "не резать", aiConsent: true, keepWhole: true }, () => undefined);
    expect(r.lost).toEqual(["IMG_2450.MOV: файл потерян на сервере — пришлите его боту заново. Дополнительные кадры пропущены."]);
    expect(r.summary).toMatch(/IMG_2450\.MOV: файл потерян на сервере — пришлите его боту заново/u);
    expect(r.summary).not.toMatch(/ffprobe|No such file/u);
    expect(r.broll.every((b) => b.clip === 1)).toBe(true);
    const [a] = await D().select().from(S().assets).where(eq(S().assets.id, lost.id));
    expect(a.originalMissingAt).toBeInstanceOf(Date);
  }, 300_000);

  it("потерянное основное видео — человеческий 410 ДО работы (маршрут и сама сборка), ничего не создано", async () => {
    const m = await material(B1, "IMG_2439.MOV"), b1 = await material(B2, "b.MOV");
    rmSync(fileOf(m.key));
    const input = { business: "polar" as const, materialIds: [m.materialId, b1.materialId], mainId: m.materialId, language: "lv" as const, request: "смонтируй", aiConsent: true, keepWhole: false };
    const pre = await fm.preflightMainOriginal(owner(), input).catch((x) => x);
    expect(pre.status).toBe(410);
    expect(pre.message).toBe("«IMG_2439.MOV»: файл основного видео потерян на сервере — пришлите его в бота заново и запустите монтаж ещё раз. Ничего не началось.");
    const e = await fm.buildFromMaterials(owner(), input, () => undefined).catch((x) => x);
    expect(e.status).toBe(410);
    expect(ai.calls).toBe(0);
    expect(speech.calls).toBe(0);
    expect((await D().select().from(S().videoProjects)).length).toBe(0);
  });

  it("«Только титры» из потерянного видео — 410 словами, проект не создаётся", async () => {
    const svc = await import("@/lib/video-editor/service");
    const m = await material(B1, "IMG_2444.MOV");
    rmSync(fileOf(m.key));
    const e = await svc.createCaptionsProjectFromAsset(owner(), { business: "polar", assetId: m.id, language: "lv" }).catch((x) => x);
    expect(e.status).toBe(410);
    expect(e.message).toMatch(/IMG_2444\.MOV.*пришлите его в бота заново/u);
  });

  it("оригинал отдаётся 410 со словами, а не 404", async () => {
    const { servePoolFile } = await import("@/lib/pool/serve");
    const m = await material(B1, "IMG_2447.MOV");
    rmSync(fileOf(m.key));
    const res = await servePoolFile(owner(), m.materialId, "original", new Request("http://x/"));
    expect(res.status).toBe(410);
    expect((await res.json()).error).toMatch(/файл потерян на сервере/u);
  });
});

describe("потерянные оригиналы: восстановление и пометка", () => {
  async function withTelegram(m: { materialId: string }, fileId: string) {
    await D().insert(S().materialSourceFiles).values({ sourceKind: "telegram", externalId: `uq-${fileId}`, materialId: m.materialId, fileId, state: "live" });
  }
  const fakeFetch = (buf: Buffer) => async () => {
    const p = `/tmp/keep-whole-fetch-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    writeFileSync(p, buf);
    return { path: p, size: buf.length, sha256: createHash("sha256").update(buf).digest("hex"), cleanup: async () => rmSync(p, { force: true }), release: async () => true };
  };

  it("есть Telegram file_id → файл скачан заново в тот же ключ, проверен по SHA-256, пометка снята; идемпотентно", async () => {
    const m = await material(B2, "IMG_2450.MOV");
    await withTelegram(m, "AgAD-2450");
    rmSync(fileOf(m.key));
    const st = await orig.checkOriginals([{ id: m.id, storageKey: m.key, mime: "video/mp4", sha256: m.sha }], { fetchFile: fakeFetch(B2) });
    expect(st.get(m.id)).toBe("recovered");
    expect(sha(fileOf(m.key))).toBe(m.sha);
    const again = await orig.checkPoolOriginals({ fetchFile: async () => { throw new Error("must not download"); } });
    expect(again).toMatchObject({ checked: 1, ok: 1, recovered: 0, lost: [] });
  });

  it("байты не те (другой файл) или нет file_id → «потерян», в списках видно, добавить нельзя", async () => {
    const m = await material(B2, "IMG_2446.MOV"), n = await material(B1, "IMG_2447.MOV");
    await withTelegram(m, "AgAD-2446");
    rmSync(fileOf(m.key)); rmSync(fileOf(n.key));
    const r = await orig.checkPoolOriginals({ fetchFile: fakeFetch(B1) });
    expect(r.lost.map((x) => x.name).sort()).toEqual(["IMG_2446.MOV", "IMG_2447.MOV"]);
    // «Из Материалов»: marked from the DB (no storage probe per render)
    const list = await fm.recentVideoMaterials(owner(), 10);
    expect(list.filter((x) => x.lost).map((x) => x.name).sort()).toEqual(["IMG_2446.MOV", "IMG_2447.MOV"]);
    // Library
    const { listMaterials } = await import("@/lib/pool/query");
    const page = await listMaterials(owner(), {});
    expect(page.items.filter((c) => c.lost).length).toBe(2);
    // the screens: the badge, and a lost video cannot be added
    const picker = readFileSync("src/app/(app)/content/video/from-materials.tsx", "utf8");
    // owner 15.12: the row is [look] + [pick]; the pick button of a lost video is disabled (canAdd = not full and not lost)
    expect(picker).toMatch(/const canAdd = \(m: VideoMaterial\) => !full && !m\.lost;/u);
    expect(picker).toMatch(/disabled=\{disabled \|\| \(!on && !canAdd\)\}/u);
    expect(picker).toMatch(/t\("montage\.lost\.badge"\)/u);
    const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
    expect(start).toMatch(/else if \(!m\.lost && items\.length/u);
    const grid = readFileSync("src/app/(app)/content/pool/pool-grid.tsx", "utf8");
    expect(grid).toMatch(/data-testid="pool-lost"/u);
    expect(grid).toMatch(/!c\.lost;/u);
    const { t } = await import("@/i18n");
    expect(t("montage.lost.badge")).toBe("Файл потерян — пришлите заново");
  });

  it("тот же файл прислали заново → байты возвращаются в тот же материал, пометка снята (не «дубль» в никуда)", async () => {
    const m = await material(B2, "IMG_2439.MOV");
    rmSync(fileOf(m.key));
    await orig.checkPoolOriginals({ recover: false });
    const { ingestMaterial } = await import("@/lib/pool/ingest");
    const p = `${DIR}/resend.mov`;
    writeFileSync(p, B2);
    const r = await ingestMaterial({ filePath: p, sha256: m.sha, size: B2.length, mime: "video/mp4", name: "IMG_2439.MOV", source: "web", userId: OWNER, business: "polar" });
    expect(r).toMatchObject({ status: "duplicate", materialId: m.materialId });
    expect(sha(fileOf(m.key))).toBe(m.sha);
    const [a] = await D().select().from(S().assets).where(eq(S().assets.id, m.id));
    expect(a.originalMissingAt).toBeNull();
  });
});

describe("аудит: ничто не удаляет оригинал пула", () => {
  it("в монтаже, пуле, прокси и кэшах нет удаления ключей хранилища, кроме откатов собственной записи и стирания данных", () => {
    const out = execFileSync("grep", ["-rln", "deleteObject", "src/lib/video-editor", "src/lib/pool", "src/lib/remix"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
    // ingest.ts: only the keys this very call has just written, when its row could not be stored
    expect(out).toEqual(["src/lib/pool/ingest.ts"]);
    const dw = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(dw).toMatch(/if \(!file \|\| !rel \|\| rel\.startsWith\("\.\."\) \|\| path\.isAbsolute\(rel\)\) return false;/u);
  });
});
