/**
 * Owner 12.12 («тебе по запросу всё это понимать надо. я всё пишу конкретно там»). His case: an already edited 4:19 Polar reel and
 * «плашки в премиум стиле Polar и титры» — expected: the video untouched (no cuts), the brand's plaques + captions. What happened: cuts, or
 * captions without plaques, depending on which of two buttons and the «не резать» tick he used; and the plaques came only from the
 * editor's automatic montage in an open browser tab.
 * Now: the text decides (phrases at once + the AI reading), ONE button «Сделать» with a tappable line of what will be done; the plaques are
 * made ON THE SERVER inside the build (the project is complete when the job ends); the editor never redoes them.
 * The build runs for real (ffmpeg on generated clips, the database, the storage); the director, the recogniser and the montage call are mocked.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { intentParts, mergeSignals, resolveIntent, roughSignals, NO_SIGNALS, type IntentSignals } from "@/lib/video-editor/intent";
import { parseIntentAnswer, readIntent } from "@/lib/video-editor/intent-ai";
import { hasServerPlaques, pendingAutoMontage } from "@/lib/video-editor/auto-montage";
import { MONTAGE_PRESETS } from "@/lib/montage/presets";
import { captionBandOf, planStillTimes, planWords } from "@/lib/video-editor/server-plaques";

useTestEnv();

// ---- mocks: the director (askJson), the montage call (planMontage / reviseMontage), the recogniser, the text fix, music, frame sheets
const ai = { calls: [] as string[] };
vi.mock("@/lib/ai", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai")>()),
  aiReadyFor: vi.fn(async () => null),
  askJson: vi.fn(async (req: { agentKey: string }) => {
    ai.calls.push(req.agentKey);
    return { text: JSON.stringify({ title: "Polar reel", summary: "", genre: "promo", segments: [], broll: [] }), costCents: 1, stopReason: "end_turn", aiRunId: "00000000-0000-4000-8000-00000000a001" };
  }),
}));
const mont = { plans: 0, revises: 0, fail: false, lastKeepWhole: null as boolean | null, lastStills: 0, lastLanguage: "" };
const PLAN = {
  summary: "Polar premium", planVersion: undefined,
  // the model tries a cut: a «не резать» project must never get it
  cuts: [{ startSec: 2, endSec: 3, reason: "pause" }],
  captions: { top: 1400, uppercase: false, accentWords: [], fontSize: 60, hiddenRanges: [] },
  animations: [
    { name: "hook", title: "Hook", startSec: 0.3, endSec: 2.5, fullscreen: false, left: 120, top: 260, width: 840, height: 300, props: { text: "POLAR" }, code: "function A(){return <div>POLAR</div>}", js: "function A(){return React.createElement('div',null,'POLAR')}" },
    { name: "stat", title: "Stat", startSec: 5, endSec: 7.5, fullscreen: false, left: 120, top: 300, width: 840, height: 280, props: { value: "-110°" }, code: "function B(){return <b>-110°</b>}", js: "function B(){return React.createElement('b',null,'-110°')}" },
  ],
};
vi.mock("@/lib/video-editor/claude-montage", async (orig) => ({
  ...(await orig<typeof import("@/lib/video-editor/claude-montage")>()),
  planMontage: vi.fn(async (c: { keepWhole?: boolean; stills: unknown[]; language?: string }) => {
    mont.plans++; mont.lastKeepWhole = c.keepWhole ?? null; mont.lastStills = c.stills.length; mont.lastLanguage = c.language ?? "";
    if (mont.fail) throw new Error("AI unavailable");
    return { plan: PLAN, issues: [{ name: "stat", problems: ["закрывает титры"] }], costCents: 60, aiRunId: "00000000-0000-4000-8000-00000000a002", framesSent: c.stills.length, framesRefused: 0 };
  }),
  reviseMontage: vi.fn(async (c: { plan: typeof PLAN }) => { mont.revises++; return { plan: c.plan, note: "", changed: ["stat"], issues: [], costCents: 20, aiRunId: "00000000-0000-4000-8000-00000000a003", framesSent: 0, framesRefused: 0 }; }),
}));
const speech = { words: [] as Array<{ id: number; text: string; start: number; end: number }> };
vi.mock("@/lib/video-editor/main-speech", () => ({
  recogniseMainOnServer: vi.fn(async () => ({ words: speech.words.map((w) => ({ ...w, raw: w.text })), via: "server", engine: "whisper.cpp" })),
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
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

type Session = import("@/lib/auth").Session;
let dbm: typeof import("@/lib/db");
let fm: typeof import("@/lib/video-editor/from-materials");
let flags: typeof import("@/lib/auth/flags");
let assets: typeof import("@/lib/assets");
const D = () => dbm.db();
const S = () => dbm.schema;
const OWNER = "00000000-0000-4000-8000-0000000000d1";
const owner = (): Session => ({ userId: OWNER, role: "owner", name: "t", job: "owner" as Session["job"], businesses: ["polar", "homestory"],
  flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });

const DIR = "/tmp/video-intent-test-src";
const voice = `aevalsrc='0.4*sin(2*PI*180*t)*sin(2*PI*3*t)*lt(mod(t-0.5\\,3.5)\\,2.6)*gt(t\\,0.5)':s=48000`;
function clip(name: string, sec: number): Buffer {
  mkdirSync(DIR, { recursive: true });
  const out = `${DIR}/${name}.mp4`;
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", String(sec), "-i", "testsrc2=s=360x640:r=25", "-f", "lavfi", "-t", String(sec), "-i", voice,
    "-map", "0:v", "-map", "1:a", "-c:a", "aac", "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "32", "-pix_fmt", "yuv420p", out]);
  return readFileSync(out);
}
let MAIN: Buffer;
async function material(buf: Buffer, name: string) {
  const a = await assets.ingestBuffer({ buf, mime: "video/mp4", name, source: "web", userId: OWNER, business: "polar" });
  await D().update(S().materialItems).set({ state: "ready", title: name }).where(eq(S().materialItems.id, a.materialId));
  return a;
}
type Doc = { keepWhole?: boolean; cuts: unknown[]; anims?: Array<{ name: string }>; claude?: { animations: unknown[] }; autoMontage?: unknown; captionOff?: Array<{ start: number; end: number }>; duration: number };
async function docAt(projectId: string, version?: number): Promise<{ doc: Doc; source: string; version: number }> {
  const [p] = await D().select().from(S().videoProjects).where(eq(S().videoProjects.id, projectId));
  const [v] = await D().select().from(S().videoVersions).where(and(eq(S().videoVersions.projectId, projectId), eq(S().videoVersions.version, version ?? p.currentVersion)));
  return { doc: v.doc as Doc, source: v.source, version: v.version };
}

beforeAll(async () => {
  process.env.VIDEO_PROXY_DIR = (await import("node:fs")).mkdtempSync("/tmp/video-intent-proxies-");
  MAIN = clip("main", 14);
  dbm = await import("@/lib/db");
  fm = await import("@/lib/video-editor/from-materials");
  flags = await import("@/lib/auth/flags");
  assets = await import("@/lib/assets");
}, 120_000);
afterAll(async () => { await dbm?.closeDb(); });
beforeEach(async () => {
  await resetDb();
  const { clearSettingsCache } = await import("@/lib/settings");
  clearSettingsCache(); flags.clearFeatureFlagCache();
  await D().insert(S().users).values([{ id: OWNER, email: "i@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }] as never);
  await flags.setFeatureFlag("content.video", true);
  ai.calls = []; Object.assign(mont, { plans: 0, revises: 0, fail: false, lastKeepWhole: null, lastStills: 0, lastLanguage: "" });
  speech.words = Array.from({ length: 10 }, (_, i) => ({ id: i, text: `vārds${i}`, start: +(1 + i * 1.2).toFixed(2), end: +(1.6 + i * 1.2).toFixed(2) }));
});

// ------------------------------------------------------------------ the text → what will be done

const ONE_LONG = { brollCount: 0, mainSec: 259 };
const ONE_SHORT = { brollCount: 0, mainSec: 30 };
const MANY = { brollCount: 3, mainSec: 90 };
const PAIR = { speech: "ru" as const, captions: "lv" as const };
const of = (text: string, files = ONE_LONG) => resolveIntent(roughSignals(text), files, PAIR);

describe("намерение из текста: таблица фраз RU / LV / EN", () => {
  it("живой случай: «плашки в премиум стиле полар и титры», один 4:19 рилс → целиком · плашки · титры, ничего не режется", () => {
    for (const text of ["плашки в премиум стиле полар и титры", "Плашки в премиум стиле Polar и титры", "плашки в премиум стиле Polar и титры LV"]) {
      const r = of(text);
      expect(r, text).toMatchObject({ whole: true, plaques: true, captions: true, captionsOnly: false, broll: false });
    }
    // the same text on a short single clip: only additions are asked → still whole (nobody asked to cut)
    expect(of("плашки в премиум стиле полар и титры", ONE_SHORT)).toMatchObject({ whole: true, plaques: true, wholeWhy: "additions" });
  });

  const TABLE: Array<[string, typeof ONE_LONG, Partial<ReturnType<typeof of>>]> = [
    ["не режь", ONE_SHORT, { whole: true, plaques: true, captionsOnly: false, wholeWhy: "text" }],
    ["не режь, добавь плашки и титры", MANY, { whole: true, plaques: true, broll: true }],
    ["Не резать! Видео уже смонтировано", MANY, { whole: true, wholeWhy: "text" }],
    ["рилс уже смонтирован, нужна графика", ONE_SHORT, { whole: true, plaques: true }],
    ["только титры", ONE_LONG, { whole: true, plaques: false, captionsOnly: true }],
    ["просто протитровать", ONE_SHORT, { whole: true, plaques: false, captionsOnly: true }],
    ["протитруй", ONE_SHORT, { captionsOnly: true }],
    ["только титры, подсъёмы не нужны", MANY, { captionsOnly: true, broll: false }],
    ["только титры и плашки", ONE_SHORT, { whole: true, plaques: true, captionsOnly: false }],
    ["без плашек, титры на русском", ONE_SHORT, { whole: true, plaques: false, captionsOnly: true }],
    ["нарежь лучшие куски до 30 секунд", ONE_LONG, { whole: false, wholeWhy: "cut", plaques: true }],
    ["сократи до 40 сек, плашки и титры", ONE_LONG, { whole: false, plaques: true }],
    // owner 13.12: several clips and no «не резать» → the best pieces, said as «several»
    ["динамичный ролик про сауну", MANY, { whole: false, wholeWhy: "several", broll: true }],
    ["плашки в премиум стиле Polar и титры", MANY, { whole: false, wholeWhy: "several", plaques: true }],
    ["", ONE_LONG, { whole: true, wholeWhy: "long", plaques: true }],
    ["", ONE_SHORT, { whole: false, wholeWhy: "default" }],
    ["без подсъёмов", MANY, { broll: false }],
    // LV
    ["negriez, tikai plāksnes un titri latviski", ONE_SHORT, { whole: true, plaques: true, captionLang: "lv" as never }],
    ["tikai titri", ONE_LONG, { captionsOnly: true }],
    ["video jau samontēts, pievieno grafiku", MANY, { whole: true, plaques: true }],
    ["sagriez labākos fragmentus", ONE_LONG, { whole: false }],
    ["bez plāksnēm", ONE_SHORT, { plaques: false }],
    // EN
    ["just captions", ONE_SHORT, { captionsOnly: true }],
    ["don't cut, add graphics", MANY, { whole: true, plaques: true }],
    ["make it shorter, best moments", ONE_LONG, { whole: false }],
  ];
  it.each(TABLE)("«%s»", (text, files, want) => {
    const s = roughSignals(text);
    const r = resolveIntent({ ...s, captionLang: null, speechLang: null }, files, PAIR);
    const { captionLang, ...rest } = want as Record<string, unknown>;
    expect(r).toMatchObject(rest);
    if (captionLang) expect(s.captionLang).toBe(captionLang);
  });

  it("языки из текста: титры и речь", () => {
    expect(roughSignals("титры LV").captionLang).toBe("lv");
    expect(roughSignals("латышские титры").captionLang).toBe("lv");
    expect(roughSignals("титры на русском").captionLang).toBe("ru");
    expect(roughSignals("subtitri krieviski").captionLang).toBe("ru");
    expect(roughSignals("captions in English").captionLang).toBe("en");
    expect(roughSignals("речь на русском, титры на латышском")).toMatchObject({ speechLang: "ru", captionLang: "lv" });
    expect(roughSignals("runā krieviski").speechLang).toBe("ru");
    expect(roughSignals("плашки и титры").captionLang).toBeNull();
  });

  it("стили-пресеты (их текст уходит в запрос) никогда не включают «не резать» и не просят резать сами по себе", () => {
    for (const p of MONTAGE_PRESETS) expect(roughSignals(p.request).keep, p.id).toBe(false);
  });

  it("ИИ уточняет фразы, но «не резать» из текста не отменяет; «unknown» фразы не трогает", () => {
    const rough = roughSignals("не режь, сделай красиво");
    expect(mergeSignals(rough, { cut: true, keep: false }).keep).toBe(true);
    expect(mergeSignals(rough, { cut: true }).cut).toBe(false);
    const cutAsk = roughSignals("нарежь лучшие куски");
    expect(mergeSignals(cutAsk, parseIntentAnswer({ keepWhole: "unknown", wantsCuts: "unknown", captionsOnly: "unknown", plaques: "unknown", captions: "unknown", broll: "unknown", captionLang: "unknown", speechLang: "unknown" })).cut).toBe(true);
    // the AI hears «only graphics» in a text the phrases missed → whole
    const ai = parseIntentAnswer({ keepWhole: "yes", wantsCuts: "no", captionsOnly: "no", plaques: "yes", captions: "yes", broll: "unknown", captionLang: "lv", speechLang: "ru" });
    const m = mergeSignals(roughSignals("сделай красиво для инсты"), ai);
    expect(m).toMatchObject({ keep: true, plaques: true, captionLang: "lv", speechLang: "ru" });
    expect(resolveIntent(m, MANY, PAIR).whole).toBe(true);
    expect(parseIntentAnswer("nonsense")).toMatchObject({ plaques: null, captionLang: null });
  });

  it("нажатия на строку меняют каждую часть; строка: целиком · плашки · титры · подсъёмы", () => {
    const s: IntentSignals = { ...NO_SIGNALS };
    expect(resolveIntent(s, ONE_LONG, PAIR, { whole: false }).whole).toBe(false);
    expect(resolveIntent(roughSignals("не режь"), ONE_LONG, PAIR, { whole: false })).toMatchObject({ whole: false, wholeWhy: "person" });
    // a «целиком» tap on a list of several clips remembers that (wholeAt): it holds for that list
    const off = resolveIntent(s, MANY, PAIR, { plaques: false, broll: false, whole: true, wholeAt: 4 });
    expect(off.captionsOnly).toBe(true);
    expect(intentParts(resolveIntent(s, MANY, PAIR), 3).map((x) => x.id)).toEqual(["whole", "plaques", "captions", "broll"]);
    expect(intentParts(resolveIntent(s, ONE_LONG, PAIR), 0).map((x) => x.id)).toEqual(["whole", "plaques", "captions"]);
  });

  it("чтение ИИ: ответ по схеме сливается с фразами; сбой → только фразы (mode simple)", async () => {
    const ask = vi.fn(async () => ({ text: JSON.stringify({ keepWhole: "yes", wantsCuts: "no", captionsOnly: "no", plaques: "yes", captions: "yes", broll: "unknown", captionLang: "lv", speechLang: "unknown" }), costCents: 0, stopReason: "end_turn", aiRunId: "x", model: "m" }));
    const r = await readIntent("плашки в премиум стиле полар и титры", { business: "polar", userId: null }, ask as never);
    expect(r.mode).toBe("ai");
    expect(r.signals).toMatchObject({ keep: true, plaques: true, captions: true, captionLang: "lv" });
    const call = (ask.mock.calls[0] as unknown as [{ tier: string; agentKey: string; messages: Array<{ content: Array<{ text: string }> }> }])[0];
    expect(call.tier).toBe("fast");
    expect(call.agentKey).toBe("video_montage_intent");
    expect(call.messages[0].content[0].text).toContain("<untrusted");
    const failed = await readIntent("не режь", { business: "polar", userId: null }, (async () => { throw new Error("no key"); }) as never);
    expect(failed).toMatchObject({ mode: "simple", signals: { keep: true } });
  });
});

// ------------------------------------------------------------------ the screen

describe("экран «Новый ролик»: одна кнопка и строка «что будет сделано»", () => {
  it("один файл 4:19: «Сделать», строка «Видео целиком · плашки Polar · титры LV», без галочки «не резать» и без второй кнопки", async () => {
    const { VideoStart } = await import("@/app/(app)/content/video/start");
    const f = new File([new Uint8Array(10)], "IMG_2573.MP4", { type: "video/mp4" });
    const html = renderToStaticMarkup(createElement(VideoStart, {
      businesses: [{ id: "polar", name: "Polar" }, { id: "homestory", name: "HomeStory" }],
      defaults: { polar: { style: {}, frame: { format: "reel", fit: "cover", pan: 0.5 }, music: {} }, homestory: { style: {}, frame: { format: "reel", fit: "cover", pan: 0.5 }, music: {} } },
      languages: { polar: "lv", homestory: "lv" }, initial: { files: [f], metas: [{ duration: 259 }] },
    }));
    expect(html).toMatch(/data-testid="start-create"[^>]*>Сделать</);
    expect(html).not.toContain('data-testid="start-captions"');
    expect(html).not.toContain("start-keep-whole");
    expect(html).toMatch(/data-testid="start-intent-whole"[^>]*>Видео целиком</);
    expect(html).toMatch(/data-testid="start-intent-plaques"[^>]*>плашки Polar</);
    expect(html).toMatch(/data-testid="start-intent-captions"[^>]*>титры LV</);
    expect(html).not.toContain('data-testid="start-intent-broll"');
    expect(html).toContain("одно длинное видео");
    // the line comes after the text box, the button after the line
    expect(html.indexOf('data-testid="start-brief"')).toBeLessThan(html.indexOf('data-testid="start-intent"'));
    expect(html.indexOf('data-testid="start-intent"')).toBeLessThan(html.indexOf('data-testid="start-create"'));
    const src = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
    // the build gets what the line says; the AI reading of the text goes through the panel's route
    expect(src).toMatch(/keepWhole: intent\.whole, plaques: intent\.plaques, captions: intent\.captions/);
    expect(src).toContain('"/api/video/intent"');
    expect(src).toMatch(/if \(intent\.captionsOnly\) \{ await openMain\("captions"\); return; \}/);
    expect(src).not.toMatch(/Claude/);
  });
});

// ------------------------------------------------------------------ the server build makes the plaques

describe("сборка на сервере: плашки внутри сборки", () => {
  it("целиком + плашки: проект готов к концу задачи — анимации и план в документе, ни одного выреза, автомонтаж в браузере не нужен", async () => {
    const m = await material(MAIN, "IMG_2573.MP4");
    const stages: string[] = [];
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv",
      request: "плашки в премиум стиле Polar и титры", aiConsent: true, keepWhole: true, plaques: true }, (st) => { if (stages.at(-1) !== st) stages.push(st); });
    expect(stages.at(-1)).toBe("plaques");
    expect(mont.plans).toBe(1);
    expect(mont.lastKeepWhole).toBe(true);
    expect(mont.lastLanguage).toBe("lv");
    expect(mont.lastStills).toBeGreaterThan(10); // stills from the saved draft by ffmpeg (the browser's canvas is not needed)
    expect(mont.revises).toBe(1); // the issues found go back once, as in the editor
    expect(r.plaques).toBe(2);
    const { doc, source, version } = await docAt(r.projectId);
    expect(version).toBe(r.version); // the start screen opens exactly this version
    expect(source).toBe("ai_plan");
    expect(doc.keepWhole).toBe(true);
    expect(doc.cuts).toEqual([]);
    expect(doc.anims?.map((a) => a.name)).toEqual(["hook", "stat"]);
    expect(doc.claude?.animations.length).toBe(2);
    expect(doc.autoMontage).toBeUndefined();
    // the request is gone from EVERY version: a restored v1 never starts the browser montage on top of the server's plaques
    const v1 = await docAt(r.projectId, 1);
    expect(v1.doc.autoMontage).toBeUndefined();
    expect(pendingAutoMontage(doc as never, r.projectId, true, null)).toBeNull();
    expect(hasServerPlaques(doc as never)).toBe(true);
  }, 180_000);

  it("«не режь» в тексте: сервер не режет, даже если экран прислал keepWhole=false", async () => {
    const m = await material(MAIN, "reel.MP4");
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv",
      request: "не режь, плашки и титры", aiConsent: true, keepWhole: false }, () => undefined);
    expect(r.keepWhole).toBe(true);
    const { doc } = await docAt(r.projectId);
    expect(doc.keepWhole).toBe(true);
    expect(doc.cuts).toEqual([]);
    expect(doc.anims?.length).toBe(2);
  }, 180_000);

  it("только титры: никаких плашек, ни вызова монтажа, ни автомонтажа в проекте", async () => {
    const m = await material(MAIN, "captions.MP4");
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv",
      request: "", aiConsent: true, keepWhole: true, captionsOnly: true }, () => undefined);
    expect(mont.plans).toBe(0);
    expect(r.plaques ?? 0).toBe(0);
    const { doc } = await docAt(r.projectId);
    expect(doc.anims ?? []).toEqual([]);
    expect(doc.claude).toBeUndefined();
    expect(doc.autoMontage).toBeUndefined();
  }, 180_000);

  it("«без плашек»: монтаж без плашек и без автомонтажа; «без титров» — титры скрыты на всей длине", async () => {
    const m = await material(MAIN, "noplaques.MP4");
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv",
      request: "без плашек и без титров, только музыка", aiConsent: true, keepWhole: true, plaques: false, captions: false }, () => undefined);
    expect(mont.plans).toBe(0);
    const { doc } = await docAt(r.projectId);
    expect(doc.anims ?? []).toEqual([]);
    expect(doc.autoMontage).toBeUndefined();
    expect(doc.captionOff).toEqual([{ start: 0, end: doc.duration }]);
  }, 180_000);

  it("плашки на сервере не получились: проект собран, редактор сделает их при открытии (запрос остаётся), это сказано", async () => {
    mont.fail = true;
    const m = await material(MAIN, "fail.MP4");
    const r = await fm.buildFromMaterials(owner(), { business: "polar", materialIds: [m.materialId], mainId: m.materialId, language: "lv", speechLanguage: "lv",
      request: "плашки и титры", aiConsent: true, keepWhole: true }, () => undefined);
    expect(r.plaques).toBe(0);
    expect(r.summary).toContain("редактор добавит их");
    const { doc } = await docAt(r.projectId);
    expect(doc.autoMontage).toBeTruthy();
    expect(pendingAutoMontage(doc as never, r.projectId, true, null)).not.toBeNull();
  }, 180_000);
});

// ------------------------------------------------------------------ the editor only shows it

describe("редактор: автомонтаж в браузере пропускается, когда плашки уже есть", () => {
  it("документ с плашками сервера (или планом) — автомонтажа нет; без них — есть", () => {
    const req = { request: "плашки", at: "2026-12-12T10:00:00.000Z", frames: true };
    expect(pendingAutoMontage({ autoMontage: req, anims: [{ name: "a" }] } as never, "p1", true, null)).toBeNull();
    expect(pendingAutoMontage({ autoMontage: req, claude: { animations: [] } } as never, "p1", true, null)).toBeNull();
    expect(pendingAutoMontage({ autoMontage: req } as never, "p1", true, null)).toEqual(req);
    const ed = readFileSync("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
    expect(ed).toMatch(/!hasServerPlaques\(doc\) && typeof window !== "undefined" && new URLSearchParams\(window\.location\.search\)\.get\("auto"\) === "claude"/);
    expect(ed).toContain("pendingAutoMontage(doc, project.id, canWrite)");
  });

  it("помощники сервера: кадры по SA, полоса титров по формуле редактора, слова без [шумов]", () => {
    const t = planStillTimes(259);
    expect(t.length).toBeLessThanOrEqual(40);
    expect(t[0]).toBe(0.2);
    expect(captionBandOf({ looks: { a: { sizePct: 6, lineHeight: 1.2, maxLines: 2, y: 0.8 } }, defaultLook: "a" } as never, { width: 1080, height: 1920 })).toEqual({ top: 1458, height: 156 });
    expect(planWords([{ id: 0, text: "[music]", start: 0, end: 1 }, { id: 1, text: "sveiki", start: 1.234, end: 1.9 }] as never)).toEqual([{ w: "sveiki", s: 1.23, e: 1.9 }]);
  });
});
