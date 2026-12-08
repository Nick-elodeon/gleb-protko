/**
 * Паритет монтажа с Social Assist (07.12): то, что перенесено копией, закреплено хэшем файла SA; поведение — на тех же данных.
 * - жанр ДО плана (SA MG2): правила в коде, дешёвая модель только при неуверенности, сбой = ответ правил;
 * - стоп-кадры как в SA: 24 (больше для «плотных» жанров), края ролика, не больше 40;
 * - распознавание речи — копия SA (браузер, small → base при сбое загрузки).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { computeSignals, detectByRules, rulesAreSure, stillCountForGenre } from "@/lib/montage/genre-detect";
import { MONTAGE_PRESETS } from "@/lib/montage/presets";

vi.mock("@/lib/video-editor/frames", () => ({ storeSheets: vi.fn(), dropSheets: vi.fn(async () => undefined) }));

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("копии файлов SA", () => {
  it("совпадают с SA байт в байт", () => {
    expect(sha("src/lib/montage/genre-detect.ts")).toBe("84ada954c581cc7aa0aee5aced9c6afa78c42a15ab71c031d88b9565fa8b5723");
    expect(sha("src/lib/montage/genre-lexicon.ts")).toBe("2bba5933141ce8b05b188a62a4f3872f9df795094d7f6cb10d3e45c02923f595");
    expect(sha("src/lib/montage/frame-signals.ts")).toBe("b1c41a9ef991ff3917d8983faa7d945ad3fbf8a13b75759b7f39a0a690faa331");
    expect(sha("src/lib/video-editor/client/asr-model-cache.ts")).toBe("17ef422e05837c8d941d9706ffb0c16258bf2956a785c64e2be2376fc86bad71");
  });
  it("распознавание: модель small, при сбое загрузки один раз base, звук 16 кГц из файла (как в SA)", () => {
    const src = readFileSync("src/lib/video-editor/client/asr.ts", "utf8");
    expect(src).toContain("await prepare('base'); model = 'base';");
    expect(src).toContain("whisper.resampleTo16Khz({ file })");
    expect(src).toContain("chunkLengthInSeconds: 15, strideLengthInSeconds: 3");
  });
  it("запрос по умолчанию — дословно SA", () => {
    expect(MONTAGE_PRESETS[0].request).toBe("Смонтируй это видео в стиле бренда: современная, динамичная моушн-графика, вставки по смыслу речи.");
    for (const p of MONTAGE_PRESETS) expect(p.request).not.toMatch(/и логотип\.|подпись бренда/u);
  });
});

describe("стоп-кадры как в SA", () => {
  it("24 кадра + края; плотный жанр — по кадру в секунду до 35; не больше 40", async () => {
    const { stillTimes } = await import("@/app/(app)/content/video/[id]/claude-montage");
    const t30 = stillTimes(30);
    expect(t30[0]).toBe(0.2);
    expect(t30).toContain(29.7);
    expect(t30.length).toBe(29); // 0.2, 0.8, 24 ровных, 27.5, 28.8, 29.7
    expect(stillCountForGenre("tutorial", 30)).toBe(30);
    expect(stillCountForGenre("talking_head", 120)).toBe(24);
    const dense = stillTimes(120, stillCountForGenre("process_asmr", 120));
    expect(dense.length).toBe(40);
    expect(dense[0]).toBe(0.2);
    expect(dense.at(-1)).toBe(119.7);
  });
});

describe("жанр до плана (SA MG2)", () => {
  const words = (text: string, step = 0.4) => text.split(" ").map((w, i) => ({ w, s: +(i * step).toFixed(2), e: +(i * step + step * 0.8).toFixed(2) }));
  const base = { business: "homestory" as const, projectId: "11111111-1111-4111-8111-111111111111", userId: null, language: "ru" as const, stills: [], framesAllowed: false };

  it("правила уверены — модель не спрашивается", async () => {
    const { detectGenre } = await import("@/lib/video-editor/montage-genre");
    const w = words("три ошибки при выборе штор первая ошибка вторая ошибка третья ошибка запомните это");
    const signals = computeSignals({ words: w, durationSec: 30, width: 1080, height: 1920, sceneRate: 2 });
    const rules = detectByRules(signals);
    const ask = vi.fn();
    const d = await detectGenre({ ...base, signals, words: w }, ask as never);
    if (rulesAreSure(rules)) { expect(ask).not.toHaveBeenCalled(); expect(d).toEqual(rules); }
    else expect(ask).toHaveBeenCalledTimes(1);
  });

  it("правила не уверены — один дешёвый вызов с промптом SA; ответ смешивается с правилами; сбой оставляет правила", async () => {
    const { detectGenre, GENRE_AGENT } = await import("@/lib/video-editor/montage-genre");
    const w = words("ну вот сегодня мы здесь");
    const signals = computeSignals({ words: w, durationSec: 20, width: 1080, height: 1920, sceneRate: null });
    const rules = detectByRules(signals);
    expect(rulesAreSure(rules)).toBe(false);
    const ask = vi.fn(async () => ({ text: JSON.stringify({ top: [{ genre: "vlog", confidence: 0.9, why: "много мест" }, { genre: "nope", confidence: 1, why: "" }] }), stopReason: "end_turn", costCents: 0, aiRunId: "r", model: "claude-haiku-5-5" }));
    const d = await detectGenre({ ...base, signals, words: w, request: "покажи день" }, ask as never);
    expect(ask).toHaveBeenCalledTimes(1);
    const call = (ask.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(call).toMatchObject({ agentKey: GENRE_AGENT, tier: "fast", effort: "low", maxTokens: 600, inlineImageAssetIds: [] });
    expect(String(call.system)).toMatch(/^You classify a short vertical video made by a small business into one genre/u);
    expect(String(call.system)).toContain("- vlog: many different scenes, places and times of day, day in the life");
    expect(d.top.map((c) => c.genre)).toContain("vlog");
    expect(d.top.every((c) => c.genre !== ("nope" as never))).toBe(true);
    const failing = vi.fn(async () => { throw new Error("budget"); });
    expect(await detectGenre({ ...base, signals, words: w }, failing as never)).toEqual(rules);
  });

  it("без согласия на кадры картинки в модель не уходят", async () => {
    const frames = await import("@/lib/video-editor/frames");
    const { detectGenre } = await import("@/lib/video-editor/montage-genre");
    const w = words("ну вот сегодня мы здесь");
    const signals = computeSignals({ words: w, durationSec: 20, width: 1080, height: 1920, sceneRate: null });
    const ask = vi.fn(async () => ({ text: '{"top":[]}', stopReason: "end_turn", costCents: 0, aiRunId: "r", model: "m" }));
    await detectGenre({ ...base, signals, words: w, stills: [Buffer.from([0xff, 0xd8, 1])], framesAllowed: false }, ask as never);
    expect(frames.storeSheets).not.toHaveBeenCalled();
  });
});

describe("титры без знаков препинания — функция SA", () => {
  it("слово из одних знаков остаётся как было, тире по краям уходят, числа целы", async () => {
    const { stripPunctuation } = await import("@/lib/montage/captions");
    expect(["форма,", "«5500»", "16,95", "—да—", "светло-серый", "конец."].map(stripPunctuation)).toEqual(["форма", "5500", "16,95", "да", "светло-серый", "конец"]);
  });
});

describe("песочница: текст полноэкранных вставок проверяется на safe zone (SA)", () => {
  it("редактор шлёт safe и замеры полноэкранных на 0.65/0.9; песочница проверяет текст", () => {
    const hook = readFileSync("src/app/(app)/content/video/[id]/claude-montage.tsx", "utf8");
    expect(hook).toContain('post({ type: "measure", id, safe: SAFE_ZONE');
    expect(hook).toContain("!a.fullscreen || f === 0.65 || f === 0.9");
    expect(hook).toContain("found.filter((i) => cur.plan.animations.some((x) => x.name === i.name)).slice(0, 8)");
    const runtime = readFileSync("public/montage-sandbox/runtime.js", "utf8");
    expect(runtime).toContain("safeText(s.name, m.safe)");
  });
});

describe("style + own text add up (owner 09.12: a style click wiped his prompt)", () => {
  it("composeMontageRequest keeps the person's text and adds the style", async () => {
    const { composeMontageRequest, MONTAGE_PRESETS } = await import("@/lib/montage/presets");
    const promo = MONTAGE_PRESETS.find((p) => p.id === "promo")!;
    const r = composeMontageRequest("Ledus vanna ar draugiem, taimeris uz sienas.", "promo");
    expect(r.startsWith("Ledus vanna ar draugiem")).toBe(true);
    expect(r).toContain(promo.request);
    expect(composeMontageRequest("", "promo")).toBe(promo.request);
    expect(composeMontageRequest("Tikai mans teksts", null)).toBe("Tikai mans teksts");
  });
  it("the forms keep the text box for the person's words only", async () => {
    const fs = await import("node:fs");
    for (const f of ["src/app/(app)/content/video/from-materials.tsx", "src/app/(app)/content/video/[id]/claude-montage.tsx"]) {
      const s = fs.readFileSync(f, "utf8");
      expect(s).not.toMatch(/setRequest\(pr\.request\)/);
      expect(s).toMatch(/value=\{brief\}/);
    }
  });
});
