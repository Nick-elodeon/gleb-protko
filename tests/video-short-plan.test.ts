/**
 * Live 13.12 (Polar «Just 180 sec»: a 4:19 Russian talk + an 8 s b-roll, «Язык видео» left at LV): «Не получилось. ИИ выбрал слишком мало
 * (12.56 с)». A short plan is never a failure: re-ask once → ≥ 5 s accepted → else the densest talking stretch (no AI). The language of
 * the talking clips wins over an untouched default. Pure rules.
 */
import { describe, it, expect, vi } from "vitest";
import { densestStretch, majorityLanguage, MIN_ACCEPT_SEC, reaskInstruction, settleShortPlan, shortTarget } from "@/lib/video-editor/short-plan";
import { heardLanguage } from "@/app/(app)/content/video/clip-roles";

type P = { segments: Array<{ clip: number; start: number; end: number }> };
const cutOf = (p: P) => ({ chosenSec: +p.segments.reduce((n, s) => n + s.end - s.start, 0).toFixed(2) });
const words = (from: number, to: number, step = 0.5) => Array.from({ length: Math.floor((to - from) / step) }, (_, i) => ({ text: `w${i}`, start: from + i * step, end: from + i * step + 0.4 }));

describe("короткий план режиссёра", () => {
  it("цель: сама речь, если короткая, иначе ~30 с; не меньше minOut", () => {
    expect(shortTarget(259, 15)).toBe(30);
    expect(shortTarget(12, 6)).toBe(12);
    expect(shortTarget(4, 3)).toBe(4);
    expect(reaskInstruction(30, 12.56, [{ clip: 0, start: 1, end: 13.56 }])).toMatch(/примерно 30 с/u);
  });

  it("достаточно длинный — ничего не переспрашивается", async () => {
    const reask = vi.fn(async () => null);
    const r = await settleShortPlan({ picks: { segments: [{ clip: 0, start: 0, end: 20 }] }, cutOf, minOut: 15, target: 30, reask, fallback: () => null, log: () => undefined });
    expect(r.outcome).toBe("ok");
    expect(reask).not.toHaveBeenCalled();
  });

  it("короткий → второй вопрос с «добавь куски до ~N с»; ответ длиннее — берётся", async () => {
    const lines: string[] = [];
    const reask = vi.fn(async (_i: string) => ({ segments: [{ clip: 0, start: 0, end: 12.56 }, { clip: 0, start: 40, end: 60 }] }));
    const r = await settleShortPlan({ picks: { segments: [{ clip: 0, start: 0, end: 12.56 }] }, cutOf, minOut: 15, target: 30, reask, fallback: () => null, log: (l) => lines.push(l) });
    expect(reask).toHaveBeenCalledTimes(1);
    expect(reask.mock.calls[0][0]).toMatch(/примерно 30 с/u);
    expect(r.outcome).toBe("reasked");
    expect(r.cut.chosenSec).toBeCloseTo(32.56);
    expect(lines.join("\n")).toMatch(/asked once more/u);
  });

  it("всё ещё коротко, но ≥ 5 с → принят (12 с — нормальный рилс); второй ответ хуже / ошибка — первый остаётся", async () => {
    const r = await settleShortPlan({ picks: { segments: [{ clip: 0, start: 0, end: 12.56 }] }, cutOf, minOut: 15, target: 30, reask: async () => { throw new Error("timeout"); }, fallback: () => { throw new Error("not used"); }, log: () => undefined });
    expect(r.outcome).toBe("short");
    expect(r.cut.chosenSec).toBe(12.56);
    const r2 = await settleShortPlan({ picks: { segments: [{ clip: 0, start: 0, end: 8 }] }, cutOf, minOut: 15, target: 30, reask: async () => ({ segments: [{ clip: 0, start: 0, end: 2 }] }), fallback: () => null, log: () => undefined });
    expect(r2.outcome).toBe("short");
    expect(r2.cut.chosenSec).toBe(8);
    expect(MIN_ACCEPT_SEC).toBe(5);
  });

  it("< 5 с или ни одного куска → самый плотный по речи отрывок (детерминированно, без ИИ); никогда не бросает", async () => {
    const lines: string[] = [];
    const clips = [{ duration: 259, words: [...words(10, 20, 2), ...words(100, 140, 0.4)], spans: [] }, { duration: 8, words: [], spans: [] }];
    const fb = () => { const s = densestStretch(clips, new Set([0]), 30); return s ? { segments: [s] } : null; };
    const r = await settleShortPlan({ picks: { segments: [] }, cutOf, minOut: 15, target: 30, reask: async () => null, fallback: fb, log: (l) => lines.push(l) });
    expect(r.outcome).toBe("fallback");
    expect(r.picks.segments[0].clip).toBe(0);
    expect(r.picks.segments[0].start).toBeGreaterThanOrEqual(99);
    expect(r.picks.segments[0].end).toBeLessThanOrEqual(141);
    expect(r.cut.chosenSec).toBeGreaterThanOrEqual(25);
    expect(lines.join("\n")).toMatch(/fallback \(no AI\)/u);
    // deterministic
    expect(densestStretch(clips, [0], 30)).toEqual(densestStretch(clips, [0], 30));
  });

  it("плотный отрывок: без слов — по голосовым отрезкам; без звука вообще — начало говорящего клипа; нет говорящих — null", () => {
    expect(densestStretch([{ duration: 60, words: [], spans: [{ start: 30, end: 50 }] }], [0], 10)).toMatchObject({ clip: 0 });
    const s = densestStretch([{ duration: 60, words: [], spans: [{ start: 30, end: 50 }] }], [0], 10)!;
    expect(s.start).toBeGreaterThanOrEqual(30); expect(s.end).toBeLessThanOrEqual(50);
    expect(densestStretch([{ duration: 60, words: [], spans: [] }], [0], 10)).toMatchObject({ clip: 0, start: 0, end: 10 });
    expect(densestStretch([{ duration: 60, words: [], spans: [] }], [], 10)).toBeNull();
  });
});

describe("язык речи: услышанный побеждает нетронутое значение по умолчанию", () => {
  it("большинство по словам говорящих клипов; мало слов — неизвестно", () => {
    expect(majorityLanguage([{ language: "ru", words: 120 }, { language: "lv", words: 4 }, { language: null, words: 0 }])).toBe("ru");
    expect(majorityLanguage([{ language: "ru", words: 1 }])).toBeNull();
    expect(majorityLanguage([])).toBeNull();
  });
  it("экран: язык из прослушивания — только говорящие клипы", () => {
    const heard = {
      a: { state: "speaking" as const, reason: "speech" as const, quote: "Привет", words: 80, language: "ru" as const },
      b: { state: "broll" as const, reason: "few_words" as const, quote: "", words: 2, language: "lv" as const },
      c: { state: "listening" as const, reason: "pending" as const, quote: "", words: 0, language: null },
    };
    expect(heardLanguage(heard, ["a", "b", "c"])).toBe("ru");
    expect(heardLanguage(heard, ["b", "c"])).toBeNull();
  });
  it("экраны: нетронутый «Язык видео» слушается без навязанного языка и уходит в сборку как speechLanguageAuto; нажатие — своё", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["src/app/(app)/content/plan/realise/[id]/realise-screen.tsx", "src/app/(app)/content/video/start.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src).toMatch(/useListening\([^)]*speechMine \? [^)]*: null/u);
      expect(src).toMatch(/speechMine \? \{\} : \{ speechLanguageAuto: true \}/u);
      expect(src).toMatch(/heardLanguage\(listening\.heard/u);
    }
  });
});
