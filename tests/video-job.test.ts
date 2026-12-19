/**
 * «Видео»: one server task. Real ffmpeg + libass on a generated clip, real database and local storage; the speech engine is replaced by a
 * fixed transcript (whisper.cpp is not in the test environment) and the montage build (from-materials) by a stub.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
process.env.WHISPER_NO_DB_LOCK = "1";

const fm = { started: 0, polls: 0, busy: 0, fail: false, assetId: "a-1", projectId: "p-1", version: 1 };
vi.mock("@/lib/video-editor/from-materials", async () => { const { HttpError } = await import("@/lib/auth"); return {
  preflightMainOriginal: vi.fn(async () => undefined),
  startFromMaterials: vi.fn(() => {
    if (fm.busy-- > 0) throw new HttpError(409, "Уже идёт сборка");
    fm.started++; return "fm-1";
  }),
  fromMaterialsState: vi.fn(() => {
    fm.polls++;
    if (fm.fail) return { status: "error", startedAt: 0, message: "ИИ недоступен", elapsedSec: 1 };
    if (fm.polls < 2) return { status: "running", stage: "choose", progress: 0.5, startedAt: 0, elapsedSec: 1 };
    return { status: "done", startedAt: 0, elapsedSec: 3, result: { assetId: fm.assetId, projectId: fm.projectId, version: fm.version, url: "/content/video/p-1", seconds: 30, words: 40, summary: "ok" } };
  }),
}; });

type Session = import("@/lib/auth").Session;
let dbm: typeof import("@/lib/db");
let assets: typeof import("@/lib/assets");
let vj: typeof import("@/lib/video-editor/video-job");
let flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const S = () => dbm.schema;
const OWNER = "00000000-0000-4000-8000-0000000000d1";
const owner = (): Session => ({ userId: OWNER, role: "owner", name: "t", job: "owner" as Session["job"], businesses: ["polar", "homestory"],
  flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });
const viewer = (): Session => ({ ...owner(), userId: "00000000-0000-4000-8000-0000000000d2", role: "viewer", businesses: [] });

const DIR = "/tmp/video-job-test-src";
let SRC = "";
const WORDS = [
  { id: 0, text: "Sveiki", raw: "Sveiki", start: 0.5, end: 0.9 }, { id: 1, text: "visiem,", raw: "visiem,", start: 0.95, end: 1.5 },
  { id: 2, text: "šodien", raw: "šodien", start: 1.6, end: 2.0 }, { id: 3, text: "ledus", raw: "ledus", start: 2.05, end: 2.6 },
  { id: 4, text: "Привет", raw: "Привет", start: 3.4, end: 3.9 }, { id: 5, text: "мир.", raw: "мир.", start: 3.95, end: 4.4 },
];
const heard = { words: WORDS as unknown[], calls: 0, failed: undefined as string | undefined, wait: 0 };
const deps = () => ({ recognise: async (_c: unknown, o: { onProgress: (p: number) => void; signal: AbortSignal }) => {
  heard.calls++; o.onProgress(0.5);
  if (heard.wait) await new Promise((r) => setTimeout(r, heard.wait));
  return { words: heard.words as never, failed: heard.failed };
} });

async function material(business: "polar" | "homestory" = "polar") {
  const a = await assets.ingestBuffer({ buf: readFileSync(SRC), mime: "video/mp4", name: `clip-${Math.random()}.mp4`, source: "web", userId: OWNER, business });
  await D().update(S().materialItems).set({ state: "ready", title: "Клип" }).where(eq(S().materialItems.id, a.materialId));
  return a;
}
async function done(id: string, ms = 90_000) {
  const t0 = Date.now();
  for (;;) {
    const st = vj.videoJobState(id, OWNER)!;
    if (st.status === "done" || st.status === "failed") return st;
    if (Date.now() - t0 > ms) throw new Error(`job still ${st.status}/${st.stage}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
/** gray 8-bit pixels of one frame (scaled down) → share of bright pixels inside a horizontal band (fractions of the height) */
function bright(file: string, at: number, band: [number, number]): number {
  const W = 108, H = 192;
  const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", `scale=${W}:${H},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 24 });
  let n = 0, tot = 0;
  for (let y = Math.floor(band[0] * H); y < Math.floor(band[1] * H); y++) for (let x = 0; x < W; x++) { tot++; if (raw[y * W + x] > 170) n++; }
  return n / tot;
}

beforeAll(async () => {
  mkdirSync(DIR, { recursive: true });
  SRC = `${DIR}/src.mp4`;
  // 4:5 picture (not 9:16: the fit must crop), dark blue, with a tone: loudness normalisation has something to measure
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", "6", "-i", "color=c=0x101830:s=320x400:r=10", "-f", "lavfi", "-t", "6", "-i", "sine=f=220:r=16000",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-ac", "2", "-shortest", SRC]);
  dbm = await import("@/lib/db");
  assets = await import("@/lib/assets");
  vj = await import("@/lib/video-editor/video-job");
  flags = await import("@/lib/auth/flags");
}, 120_000);
afterAll(async () => { vj?.resetVideoJobs(); await dbm?.closeDb(); rmSync(DIR, { recursive: true, force: true }); });
beforeEach(async () => {
  await resetDb();
  vj.resetVideoJobs();
  await D().insert(S().users).values([{ id: OWNER, email: "j@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }] as never);
  await flags.setFeatureFlag("content.video", true);
  heard.words = WORDS; heard.calls = 0; heard.failed = undefined; heard.wait = 0;
  fm.started = 0; fm.polls = 0; fm.busy = 0; fm.fail = false; fm.assetId = "a-1"; fm.projectId = "p-1"; fm.version = 1;
});

describe("captions: готовый ролик 9:16 с вшитыми титрами → в пул", () => {
  it("работа до конца: 1080×1920, 30 к/с, звук, титры в нижней трети; новый материал в пуле того же бизнеса", async () => {
    const a = await material();
    const { jobId, reused } = await vj.startVideoJob(owner(), { mode: "captions", business: "polar", materialId: a.materialId }, deps());
    expect(reused).toBe(false);
    const first = vj.videoJobState(jobId, OWNER)!;
    expect(["queued", "working"]).toContain(first.status);
    const st = await done(jobId);
    expect(st.status, st.error).toBe("done");
    expect(st.percent).toBe(100);
    const r = st.result!;
    expect(r.words).toBe(WORDS.length);
    expect(r.cards).toBeGreaterThanOrEqual(2);
    const asset = (await assets.getAsset(r.assetId))!;
    expect(asset.kind).toBe("video");
    expect(asset.width).toBe(1080); expect(asset.height).toBe(1920);
    const { probe } = await import("@/lib/video");
    const { objectToFile } = await import("@/lib/storage");
    const file = await objectToFile(asset.storageKey, "/tmp");
    const p = await probe(file);
    expect(p.width).toBe(1080); expect(p.height).toBe(1920);
    expect(p.hasAudio).toBe(true);
    expect(Math.abs(p.duration - 6)).toBeLessThan(0.3);
    const fps = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0", file]).toString().trim();
    expect(fps).toBe("30/1");
    // captions: white pixels in the lower third while a card is shown (t = 1.2 "Sveiki visiem,"), none in the top part; none where no card is (t = 0.1)
    expect(bright(file, 1.2, [0.66, 0.8])).toBeGreaterThan(0.004);
    expect(bright(file, 1.2, [0, 0.13])).toBe(0);
    expect(bright(file, 1.2, [0.82, 1])).toBe(0); // the bottom bar of the app stays clear
    expect(bright(file, 0.1, [0.66, 0.8])).toBe(0);
    expect(bright(file, 3.7, [0.66, 0.8])).toBeGreaterThan(0.004); // Cyrillic is drawn too
    // the pool material
    const [m] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, r.materialId!));
    expect(m.business).toBe("polar"); expect(m.state).toBe("ready"); expect(m.kind).toBe("video"); expect(m.title).toMatch(/^Титры:/);
  }, 120_000);

  it("идемпотентность: тот же запрос — та же задача, один ролик в пуле; после ответа тоже", async () => {
    const a = await material();
    const input = { mode: "captions" as const, business: "polar" as const, materialId: a.materialId };
    const one = await vj.startVideoJob(owner(), input, deps());
    const two = await vj.startVideoJob(owner(), input, deps());
    expect(two).toEqual({ jobId: one.jobId, reused: true });
    await done(one.jobId);
    const three = await vj.startVideoJob(owner(), input, deps());
    expect(three.jobId).toBe(one.jobId);
    expect(heard.calls).toBe(1);
    const rows = await D().select().from(S().materialItems).where(eq(S().materialItems.title, "Титры: Клип"));
    expect(rows).toHaveLength(1);
  }, 120_000);

  it("одна работа за раз: вторая ждёт в очереди с номером, потом идёт сама", async () => {
    const a = await material(), b = await material();
    heard.wait = 400;
    const one = await vj.startVideoJob(owner(), { mode: "captions", business: "polar", materialId: a.materialId }, deps());
    const two = await vj.startVideoJob(owner(), { mode: "captions", business: "polar", materialId: b.materialId }, deps());
    const s2 = vj.videoJobState(two.jobId, OWNER)!;
    expect(s2.status).toBe("queued"); expect(s2.position).toBe(1); expect(s2.percent).toBe(0);
    expect(vj.openVideoJob(OWNER)).toBe(one.jobId); // the working one first
    expect((await done(one.jobId)).status).toBe("done");
    expect((await done(two.jobId)).status).toBe("done");
  }, 180_000);

  it("нет речи → failed со словами, ничего не добавлено в пул; тишина без звука — тоже", async () => {
    const a = await material();
    heard.words = [];
    const j = await vj.startVideoJob(owner(), { mode: "captions", business: "polar", materialId: a.materialId }, deps());
    const st = await done(j.jobId);
    expect(st.status).toBe("failed");
    expect(st.error).toMatch(/не нашлось речи/);
    expect((await D().select().from(S().materialItems).where(eq(S().materialItems.title, "Титры: Клип")))).toHaveLength(0);
    // a failed job can be started again (not reused)
    heard.words = WORDS;
    const again = await vj.startVideoJob(owner(), { mode: "captions", business: "polar", materialId: a.materialId }, deps());
    expect(again.jobId).not.toBe(j.jobId);
    expect((await done(again.jobId)).status).toBe("done");
  }, 180_000);

  it("права и проверки до очереди: чужой бизнес, не видео, нет материала, слишком длинное", async () => {
    const a = await material();
    await expect(vj.startVideoJob(viewer(), { mode: "captions", business: "polar", materialId: a.materialId }, deps())).rejects.toThrow(/Недостаточно прав/);
    await expect(vj.startVideoJob(owner(), { mode: "captions", business: "polar", materialId: "00000000-0000-4000-8000-000000000999" }, deps())).rejects.toThrow(/не найдено/);
    await D().update(S().assets).set({ durationSec: 700 }).where(eq(S().assets.id, a.id));
    await expect(vj.startVideoJob(owner(), { mode: "captions", business: "polar", materialId: a.materialId }, deps())).rejects.toThrow(/максимум 10 минут/);
  });

  it("чужую задачу не видно", async () => {
    const a = await material();
    const j = await vj.startVideoJob(owner(), { mode: "captions", business: "polar", materialId: a.materialId }, deps());
    expect(vj.videoJobState(j.jobId, "someone-else")).toBeNull();
    await done(j.jobId);
  }, 120_000);
});

describe("montage: существующая сборка за той же задачей", () => {
  const input = { mode: "montage" as const, business: "polar" as const, materialIds: ["00000000-0000-4000-8000-000000000001"], language: "lv" as const, request: "собери короткий ролик", aiConsent: true, speechConsent: true };
  it("статус идёт по этапам сборки, результат отдаётся в том же виде", async () => {
    const j = await vj.startVideoJob(owner(), input);
    const st = await done(j.jobId, 30_000);
    expect(st.status, st.error).toBe("done");
    // nothing to burn (no words in the project): the build's draft is handed over with a note, never failed
    expect(st.result).toMatchObject({ assetId: "a-1", projectId: "p-1", url: "/content/video/p-1", seconds: 30, words: 40, captioned: false });
    expect(st.result!.note).toMatch(/без титров/);
    expect(fm.started).toBe(1);
  }, 40_000);
  it("сервер занят другой сборкой: ждём и запускаем, не падаем", async () => {
    fm.busy = 1;
    const j = await vj.startVideoJob(owner(), { ...input, request: "другой запрос" });
    expect((await done(j.jobId, 40_000)).status).toBe("done");
    expect(fm.started).toBe(1);
  }, 50_000);
  it("сборка упала — failed с её человеческим текстом", async () => {
    fm.fail = true;
    const j = await vj.startVideoJob(owner(), { ...input, request: "ещё запрос" });
    const st = await done(j.jobId, 30_000);
    expect(st.status).toBe("failed");
    expect(st.error).toBe("ИИ недоступен");
  }, 40_000);
});

describe("montage: готовый MP4 с вшитыми титрами", () => {
  const input = { mode: "montage" as const, business: "polar" as const, materialIds: ["00000000-0000-4000-8000-000000000001"], language: "lv" as const, request: "собери ролик", aiConsent: true, speechConsent: true };
  const words = WORDS.map(({ text, start, end }) => ({ text, start, end }));
  async function draft() {
    const a = await material();
    await D().update(S().materialItems).set({ title: "Сборка: Лёд" }).where(eq(S().materialItems.id, a.materialId));
    fm.assetId = a.id;
    return a;
  }
  it("монтаж → титры (слова берутся из проекта, не распознаются заново) → новый материал «Монтаж: …»; проценты 70–100 на титрах", async () => {
    const a = await draft();
    const [p] = await D().insert(S().videoProjects).values({ business: "polar", title: "t", currentVersion: 1 } as never).returning();
    await D().insert(S().videoVersions).values({ projectId: p.id, version: 1, doc: { words: WORDS } } as never);
    fm.projectId = p.id;
    const seen: number[] = [];
    const j = await vj.startVideoJob(owner(), { ...input, request: "по словам из проекта" });
    for (;;) { const st = vj.videoJobState(j.jobId, OWNER)!; if (st.stage === "captions" && st.status === "working") seen.push(st.percent); if (st.status !== "queued" && st.status !== "working") break; await new Promise((r) => setTimeout(r, 20)); }
    const st = vj.videoJobState(j.jobId, OWNER)!;
    expect(st.status, st.error).toBe("done");
    expect(seen.every((x) => x >= 70 && x <= 99)).toBe(true);
    const r = st.result!;
    expect(r.captioned).toBe(true);
    expect(r.assetId).not.toBe(a.id);
    expect(r.words).toBe(WORDS.length);
    expect(heard.calls).toBe(0);
    const [m] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, r.materialId!));
    expect(m.title).toBe("Монтаж: Лёд"); expect(m.state).toBe("ready"); expect(m.business).toBe("polar");
    const asset = (await assets.getAsset(r.assetId))!;
    const { objectToFile } = await import("@/lib/storage");
    const file = await objectToFile(asset.storageKey, "/tmp");
    expect(asset.width).toBe(1080); expect(asset.height).toBe(1920);
    expect(bright(file, 1.2, [0.66, 0.8])).toBeGreaterThan(0.004);
    expect(bright(file, 0.1, [0.66, 0.8])).toBe(0);
    expect(m.id).not.toBe((await D().select().from(S().materialItems).where(eq(S().materialItems.assetId, a.id)))[0].id);
  }, 120_000);
  it("нет речи в монтаже → отдаём монтаж без титров, done + note, нового материала нет", async () => {
    const a = await draft();
    const j = await vj.startVideoJob(owner(), { ...input, request: "тишина" }, { montageWords: async () => [] });
    const st = await done(j.jobId, 30_000);
    expect(st.status).toBe("done");
    expect(st.result).toMatchObject({ assetId: a.id, captioned: false });
    expect(st.result!.note).toMatch(/без титров/);
    expect(await D().select().from(S().materialItems).where(eq(S().materialItems.title, "Монтаж: Лёд"))).toHaveLength(0);
  }, 40_000);
  it("«без титров» (captions:false) — не жжём; жжение упало — тоже done без титров", async () => {
    const a = await draft();
    const j = await vj.startVideoJob(owner(), { ...input, request: "без титров", captions: false }, { montageWords: async () => { throw new Error("must not be read"); } });
    expect((await done(j.jobId, 30_000)).result).toMatchObject({ assetId: a.id, captioned: false });
    fm.polls = 0;
    // a source file the burner cannot read → the montage is still handed over
    await D().update(S().assets).set({ storageKey: "pool/none/missing.mp4" }).where(eq(S().assets.id, a.id));
    const k = await vj.startVideoJob(owner(), { ...input, request: "битый файл" }, { montageWords: async () => words });
    const st = await done(k.jobId, 30_000);
    expect(st.status).toBe("done");
    expect(st.result).toMatchObject({ assetId: a.id, captioned: false });
  }, 80_000);
});
