/**
 * Owner 12.12 (live): on «Новый ролик» the 4:19 Polar reel IMG_2573.MP4 (1.1 GB, 4K) picked from «Материалы» had «Только титры» DISABLED
 * with «до 300 МБ … нажмите «Смонтировать» с галочкой «не резать»». Rule: one obvious action — «захотел только протитровать — только
 * протитровал». Now «Только титры» works for any video up to 10 min: too big for the browser → the SAME button runs on the server
 * (from-materials, captions only: no AI director, no frames, no b-roll, no cuts, no catalogue music, no automatic montage; the draft is the
 * 1080×1920 proxy, copied when it can be), with the montage's progress, and the editor opens on «Титры» with the words.
 * Also: the whole render of a kept-whole reel (5.5 min for 4:19 on prod) reads the proxy, never the 4K original, and copies it when it can.
 * The build runs for real (ffmpeg on generated clips, the database, the local storage); the AI and the recogniser are mocked.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { captionsRoute, openWhenFinished, serverPercent } from "@/lib/video-editor/new-video";
import { canCopyWhole, copyWholeArgs, cutArgs, PROXY, proxyKey } from "@/lib/video-editor/proxy";
import { captionsOnlyHref } from "@/lib/video-editor/speech-source";

useTestEnv();

const ai = { calls: 0, ready: 0 };
vi.mock("@/lib/ai", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai")>()),
  aiReadyFor: vi.fn(async () => { ai.ready++; return null; }),
  askJson: vi.fn(async () => { ai.calls++; throw new Error("the director must not be asked on «Только титры»"); }),
}));
const speech = { words: [] as Array<{ id: number; text: string; start: number; end: number }>, calls: 0 };
vi.mock("@/lib/video-editor/main-speech", () => ({
  recogniseMainOnServer: vi.fn(async () => { speech.calls++; return { words: speech.words.map((w) => ({ ...w, raw: w.text })), via: "server", engine: "whisper.cpp" }; }),
}));
const fix = { strict: [] as boolean[] };
vi.mock("@/lib/video-editor/speech-fix", async (orig) => ({
  ...(await orig<typeof import("@/lib/video-editor/speech-fix")>()),
  fixSpeechText: vi.fn(async (words: unknown, o: { throwOnNoCredit?: boolean }) => { fix.strict.push(!!o.throwOnNoCredit); return { words, costCents: 0, outcome: "skipped" }; }),
}));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: vi.fn(async () => "job") }));
const music = { calls: 0 };
vi.mock("@/lib/video-editor/openverse", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/openverse")>()), autoTrack: vi.fn(async () => { music.calls++; return null; }) }));
const frames = { calls: 0 };
vi.mock("@/lib/video-editor/frames", async (orig) => ({
  ...(await orig<typeof import("@/lib/video-editor/frames")>()),
  storeSheets: vi.fn(async () => { frames.calls++; return { assetIds: [], allowed: [], refused: 0, times: [] }; }),
  dropSheets: vi.fn(async () => undefined),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => {
  const a = await orig<typeof import("@/lib/auth")>();
  if (!box.s) throw new a.HttpError(401, "Нужно войти");
  return box.s;
} }));

type Session = import("@/lib/auth").Session;
let dbm: typeof import("@/lib/db");
let fm: typeof import("@/lib/video-editor/from-materials");
let flags: typeof import("@/lib/auth/flags");
let assets: typeof import("@/lib/assets");
const D = () => dbm.db();
const S = () => dbm.schema;
const OWNER = "00000000-0000-4000-8000-0000000000c7";
const owner = (): Session => ({ userId: OWNER, role: "owner", name: "t", job: "owner" as Session["job"], businesses: ["polar", "homestory"],
  flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });

const DIR = "/tmp/captions-big-test-src";
const voice = `aevalsrc='0.4*sin(2*PI*180*t)*sin(2*PI*3*t)*lt(mod(t-0.5\\,3.5)\\,2.6)*gt(t\\,0.5)':s=16000`;
function clip(name: string, sec: number, pic: string, size: string, audio: string | null): string {
  mkdirSync(DIR, { recursive: true });
  const out = `${DIR}/${name}.mp4`;
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", String(sec), "-i", `${pic}=s=${size}:r=10`,
    ...(audio ? ["-f", "lavfi", "-t", String(sec), "-i", audio] : []),
    "-map", "0:v", ...(audio ? ["-map", "1:a", "-c:a", "aac", "-b:a", "32k", "-ar", "48000", "-ac", "2", "-shortest"] : []), "-c:v", "libx264", "-preset", "ultrafast", "-crf", "36", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out]);
  return out;
}
let MAIN = "", PROXY_FILE = "", BROLL = "";
const BIG = Math.round(1.1 * 1024 ** 3);

async function material(file: string, name: string, o: { bytes?: number; source?: "web" | "system" } = {}) {
  const buf = readFileSync(file);
  const a = await assets.ingestBuffer({ buf, mime: "video/mp4", name, source: "web", userId: OWNER, business: "polar" });
  await D().update(S().materialItems).set({ state: "ready", title: name }).where(eq(S().materialItems.id, a.materialId));
  // the live case: a 1.1 GB original (the stored test file is small; the size the build and the screen see is the stored one)
  if (o.bytes || o.source) await D().update(S().assets).set({ ...(o.bytes ? { bytes: o.bytes } : {}), ...(o.source ? { source: o.source } : {}) }).where(eq(S().assets.id, a.id));
  const [row] = await D().select().from(S().assets).where(eq(S().assets.id, a.id));
  return { ...a, bytes: row.bytes };
}
/** a ready proxy (as proxy-prewarm leaves it at upload): 1080×1920 H.264 + its meta, keyed by the asset id and size */
async function prewarmed(assetId: string, bytes: number | null) {
  const { probe } = await import("@/lib/video");
  const dir = process.env.VIDEO_PROXY_DIR!;
  const key = proxyKey(assetId, bytes);
  writeFileSync(path.join(dir, `${key}.mp4`), readFileSync(PROXY_FILE));
  const pp = await probe(PROXY_FILE);
  writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ source: { ...pp, width: 2160, height: 3840 }, proxy: pp, at: new Date().toISOString(), ms: 1, via: "prewarm" }));
}
const wordsOver = (sec: number) => Array.from({ length: Math.floor((sec - 2) / 2) }, (_, i) => ({ id: i, text: `vārds${i}`, start: +(1 + i * 2).toFixed(2), end: +(1.6 + i * 2).toFixed(2) }));
type Doc = { duration: number; keepWhole?: boolean; cuts: unknown[]; words: unknown[]; inserts?: unknown[]; autoMontage?: unknown; music?: unknown; buildLog?: string[] };
async function docOf(projectId: string, version = 1): Promise<Doc> {
  const [v] = await D().select().from(S().videoVersions).where(and(eq(S().videoVersions.projectId, projectId), eq(S().videoVersions.version, version)));
  return v.doc as Doc;
}

beforeAll(async () => {
  process.env.VIDEO_PROXY_DIR = mkdtempSync("/tmp/captions-big-proxies-");
  MAIN = clip("main", 12, "testsrc2", "180x320", voice);
  PROXY_FILE = clip("proxy", 12, "testsrc2", "1080x1920", voice);
  BROLL = clip("broll", 6, "smptebars", "180x320", null);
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
  await D().insert(S().users).values([{ id: OWNER, email: "c@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }] as never);
  await flags.setFeatureFlag("content.video", true);
  ai.calls = 0; ai.ready = 0; speech.words = []; speech.calls = 0; fix.strict = []; music.calls = 0; frames.calls = 0;
  box.s = owner();
});

describe("«Только титры»: одна кнопка для любого размера до 10 мин", () => {
  it("1.1 GB 4:19 → сервер; влезает в браузер → браузер (быстрее: без загрузки и рендера); > 10 мин → словами", () => {
    expect(captionsRoute({ bytes: BIG, duration: 259 })).toBe("server");
    expect(captionsRoute({ bytes: 150 * 1024 ** 2, duration: 259 })).toBe("browser");
    expect(captionsRoute({ bytes: VIDEO_LIMITS.maxBytes + 1, duration: 30 })).toBe("server");
    expect(captionsRoute({ bytes: 50 * 1024 ** 2, duration: 601 })).toBe("too_long");
    expect(captionsRoute({ bytes: BIG, duration: 700 })).toBe("too_long");
  });
  it("прогресс «Только титры»: без шага ИИ — речь занимает большую часть, процент не прыгает через пустой шаг", () => {
    expect(serverPercent("speech", null, 0, 0.5, true)).toBe(40);
    expect(serverPercent("render", "видео целиком 1/259 с", 0, null, true)).toBe(70);
    expect(serverPercent("save", null, 0, null, true)).toBe(94);
    // the montage keeps its ranges
    expect(serverPercent("speech", null, 0, 0.5)).toBe(25);
  });
  it("стартовый экран: кнопка не выключается по размеру, большой файл идёт на сервер тем же «Только титры», редактор — на «Титрах»", () => {
    const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
    expect(start).not.toContain("captionsFit");
    expect(start).not.toContain("captionsTooBig");
    // owner 12.12 (evening): ONE button «Сделать»; a captions-only request (text / taps) takes this same captions path, never disabled by size
    expect(start).toContain('if (intent.captionsOnly) { await openMain("captions"); return; }');
    expect(start).toContain("keepWhole: true, captionsOnly: true");
    expect(start).toContain("const url = ready && (capOnly || st.result.captionsOnly) ? captionsOnlyHref(ready) : ready;");
    // the editor with words already there opens «Титры» without the gate and without recognising again (no pair in the link)
    const ed = readFileSync("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
    expect(ed).toContain('captionsOnly && !doc.words.length && canWrite ? "gate" : ""');
    expect(captionsOnlyHref("/content/video/p1?source=a1")).toBe("/content/video/p1?source=a1&captions=1");
  });
});

describe("рендер видео целиком: из прокси 1080×1920, не из 4K", () => {
  it("готовый прокси 1080×1920 копируется как есть (без кодирования); слишком большой или другой кадр — кодируется", () => {
    expect(canCopyWhole({ proxied: true, width: 1080, height: 1920, rotation: 0, bytes: 250e6 }, VIDEO_LIMITS.maxBytes * 0.95)).toBe(true);
    expect(canCopyWhole({ proxied: true, width: 1920, height: 1080, rotation: 90, bytes: 250e6 }, VIDEO_LIMITS.maxBytes * 0.95)).toBe(true);
    expect(canCopyWhole({ proxied: true, width: 1080, height: 1920, bytes: VIDEO_LIMITS.maxBytes }, VIDEO_LIMITS.maxBytes * 0.95)).toBe(false);
    expect(canCopyWhole({ proxied: false, width: 1080, height: 1920, bytes: 10e6 }, VIDEO_LIMITS.maxBytes)).toBe(false);
    expect(canCopyWhole({ proxied: true, width: 1440, height: 2560, bytes: 10e6 }, VIDEO_LIMITS.maxBytes)).toBe(false);
    const a = copyWholeArgs("/p.mp4", true, 259, "/o.mp4");
    expect(a.join(" ")).toContain("-c copy");
    expect(a).not.toContain("libx264");
    expect(copyWholeArgs("/p.mp4", false, 259, "/o.mp4").join(" ")).toContain("-c:v copy");
  });
  it("перекодирование: veryfast, ограниченный битрейт, без вшитых титров (титры — слой редактора)", () => {
    const a = cutArgs("/p.mp4", true, [{ start: 0, end: 259 }], "/o.mp4", 23, false, 8584).join(" ");
    expect(a).toContain("-preset veryfast");
    expect(a).toContain("-maxrate 8584k");
    expect(a).not.toMatch(/subtitles=|ass=|drawtext=/u);
    expect(PROXY.outW).toBe(1080);
    const src = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(src).toContain("canCopyWhole({ proxied: true, width: pp.width, height: pp.height, rotation: pp.rotation, bytes }, VIDEO_LIMITS.maxBytes * 0.95)");
  });
});

describe("«Только титры» на сервере: маршрут → задача → проект с титрами", () => {
  it("1.1 GB 4K из «Материалов» (+ лишний подсъём): POST без задачи → задача; ни режиссёра, ни кадров, ни подсъёмов, ни каталожной музыки; прокси скопирован; титры в проекте", async () => {
    const m = await material(MAIN, "IMG_2573.MP4", { bytes: BIG });
    const b = await material(BROLL, "IMG_b.MOV");
    await prewarmed(m.id, m.bytes);
    speech.words = wordsOver(12);
    const { POST, GET } = await import("@/app/api/video/from-materials/route");
    const res = await POST(new Request("http://x/api/video/from-materials", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ business: "polar", materialIds: [m.materialId, b.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", keepWhole: true, captionsOnly: true }) }));
    expect(res.status).toBe(200);
    const { jobId } = await res.json() as { jobId: string };
    let st: { status: string; captionsOnly?: boolean; result?: { projectId: string; url: string; version: number; words: number; inserts: number; captionsOnly?: boolean; keepWhole: boolean; speech: string }; message?: string } = { status: "running" };
    let sawCaptions = false;
    for (let i = 0; i < 600 && st.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      st = await (await GET(new Request(`http://x/api/video/from-materials?job=${jobId}`))).json();
      if (st.status === "running" && st.captionsOnly) sawCaptions = true;
    }
    expect(st.message).toBeUndefined();
    expect(st.status).toBe("done");
    expect(sawCaptions).toBe(true);
    const r = st.result!;
    expect(r.captionsOnly).toBe(true);
    expect(r.keepWhole).toBe(true);
    expect(r.speech).toBe("ok");
    expect(r.words).toBe(speech.words.length);
    expect(r.inserts).toBe(0);
    // no director, no AI readiness gate, no frames, no catalogue music; the text fix ran soft (no credit never fails the captions)
    expect(ai.calls).toBe(0);
    expect(ai.ready).toBe(0);
    expect(frames.calls).toBe(0);
    expect(music.calls).toBe(0);
    expect(fix.strict).toEqual([false]);
    const doc = await docOf(r.projectId);
    expect(doc.keepWhole).toBe(true);
    expect(doc.cuts).toEqual([]);
    expect(doc.words.length).toBe(speech.words.length);
    expect(doc.inserts ?? []).toEqual([]);
    expect(doc.autoMontage).toBeUndefined();
    expect(doc.duration).toBeGreaterThan(11.5);
    expect((doc.buildLog ?? []).join("\n")).toMatch(/CAPTIONS ONLY/u);
    expect((doc.buildLog ?? []).join("\n")).toMatch(/director: not asked/u);
    expect((doc.buildLog ?? []).join("\n")).toMatch(/render: the whole proxy copied \(no encode\)/u);
    // the draft is the 1080×1920 proxy (never the 4K original, never the 180×320 stored test file)
    const [p] = await D().select().from(S().videoProjects).where(eq(S().videoProjects.id, r.projectId));
    const draftId = new URL(`http://x${r.url}`).searchParams.get("source")!;
    const [draft] = await D().select().from(S().assets).where(eq(S().assets.id, draftId));
    const { probe } = await import("@/lib/video");
    const { objectToFile } = await import("@/lib/storage");
    const dp = await probe(await objectToFile(draft.storageKey, DIR));
    expect([dp.width, dp.height]).toEqual([1080, 1920]);
    expect(p.business).toBe("polar");
    // the start screen opens the editor on «Титры» with these words
    expect(openWhenFinished(st as never, r.version)).toBe(r.url);
    expect(captionsOnlyHref(r.url)).toMatch(/\?source=[0-9a-f-]+&captions=1$/u);
  }, 180_000);

  it("без готового прокси, без согласия на кадры, на уже смонтированном ролике: всё равно титры (кодирование целиком)", async () => {
    const m = await material(MAIN, "reel.mp4", { source: "system" });
    speech.words = wordsOver(12);
    const stages: string[] = [];
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv", request: "", aiConsent: false, captionsOnly: true },
      (s, note) => stages.push(`${s}${note ? ` ${note}` : ""}`));
    expect(r.captionsOnly).toBe(true);
    expect(r.words).toBe(speech.words.length);
    expect(stages.some((x) => x.startsWith("choose"))).toBe(false);
    expect(stages.some((x) => /^render видео целиком/u.test(x))).toBe(true);
    expect(ai.calls).toBe(0);
    const doc = await docOf(r.projectId);
    expect((doc.buildLog ?? []).join("\n")).toMatch(/render: 1 piece\(s\) in one pass/u);
  }, 180_000);

  it("монтаж по-прежнему требует задачу; «Только титры» — нет", async () => {
    const m = await material(MAIN, "a.mp4");
    const { POST } = await import("@/app/api/video/from-materials/route");
    const res = await POST(new Request("http://x/api/video/from-materials", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", aiConsent: true }) }));
    expect(res.status).toBe(400);
    expect(fm.jobSig({ materialIds: ["a"], mainId: "a", captionsOnly: true })).not.toBe(fm.jobSig({ materialIds: ["a"], mainId: "a" }));
  });
});
