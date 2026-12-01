/**
 * «Ремикс» (порт Social Assist src/lib/remix/*.test.ts): ручной план трёх версий, настройки, закрытый список ffmpeg,
 * целые фразы (речь никогда не режется посреди фразы), документ проекта без концевой заставки.
 */
import { describe, expect, it } from "vitest";
import type { RemixWord, SourceAnalysis } from "@/lib/remix/analysis";
import {
  ALLOWED_FILTERS, ALLOWED_RENDER_OPS, assertAllowedRenderArgs, buildAudioArgs, buildLoudnessMeasureArgs, buildRenderArgs, buildSilentAudioArgs,
  filterNames, fitFor, FORBIDDEN_FILTERS, FORBIDDEN_TECHNIQUES, parseLoudnorm, RenderPlanViolation, segmentsDuration, type RenderPlan,
} from "@/lib/remix/render-plan";
import { checkDiversity, MAX_VARIANT_SEC, planManualVariants, planRecipeA, planRecipeB, planRecipeC, selectDistinct, wholePhrases, type VariantPlan } from "@/lib/remix/variants";
import { applyRemixOptions, DEFAULT_REMIX_OPTIONS, MAX_SEGMENTS, parseRemixOptions, trimPausesInSegments } from "@/lib/remix/options";
import { cutsInsidePhrases, fitWholePhrases, gapsBetween, wholePhraseSegments } from "@/lib/remix/phrases";
import { parseSceneCuts, rmsDbWindows } from "@/lib/remix/media-facts";
import { assertNoEndCard, variantDoc } from "@/lib/remix/project";
import { chipText, errorText } from "@/lib/remix/copy";
import { planVariants } from "@/lib/remix/run";

const SENTENCES = ["Why does nobody finish", "what they start?", "Here is the simple reason.", "You plan too much.", "And you act too little.", "So the result is always the same.", "But here is the trick.", "Start with one small step.", "Then repeat it tomorrow.", "That is the whole method!"];

/** A talking video: speech from 1.2 s, sentence after sentence (each a phrase), a loud payoff near 45 s, scene cuts every 7 s. */
function fixture(durationSec = 60, withSpeech = true, pause = 0.9): SourceAnalysis {
  const words: RemixWord[] = [];
  const phrases: { start: number; end: number }[] = [];
  if (withSpeech) {
    let t = 1.2;
    for (let s = 0; t < durationSec - 2; s++) {
      const from = t;
      for (const text of SENTENCES[s % SENTENCES.length].split(" ")) { words.push({ text, start: t, end: t + 0.3 }); t += 0.34; }
      phrases.push({ start: from, end: +(t - 0.04).toFixed(2) });
      t += pause;
    }
    // the last phrase may run past the end of the clip
    while (phrases.length && phrases[phrases.length - 1].end > durationSec) { phrases.pop(); }
    while (words.length && words[words.length - 1].end > durationSec) words.pop();
  }
  const step = 0.5;
  const db = Array.from({ length: Math.ceil(durationSec / step) }, (_, i) => (i * step > 43 && i * step < 49 ? -12 : -26));
  const sceneCuts: number[] = []; for (let c = 7; c < durationSec; c += 7) sceneCuts.push(c);
  return { durationSec, hasAudio: true, width: 1080, height: 1920, sceneCuts, energy: { stepSec: step, db }, silences: gapsBetween(phrases, durationSec), phrases, words, speechLanguage: "en" };
}

/** A video whose speech was NOT transcribed (Polar, no tick): phrases from the audio only, no words. */
const untranscribed = (d = 60) => ({ ...fixture(d), words: [] });

const renderOf = (plan: VariantPlan): RenderPlan => ({ segments: plan.segments, fit: "blur", hasAudio: true, loopSeam: plan.loop });
const io = { source: "/w/src.mp4", output: "/w/out.mp4", audioFile: "/w/a.m4a" };

describe("ремикс: ручной план трёх версий (порт SA variants.test)", () => {
  const analysis = fixture();
  const [a, b, c] = planManualVariants(analysis);

  it("A — петля 7–9 с (целые фразы могут дать до ~10 с), B — результат вперёд 12–20 с, C — история ~30 с", () => {
    expect(a.recipe).toBe("A"); expect(a.durationSec).toBeGreaterThanOrEqual(6.5); expect(a.durationSec).toBeLessThanOrEqual(11); expect(a.loop).toBe(true);
    expect(b.recipe).toBe("B"); expect(b.durationSec).toBeGreaterThanOrEqual(11); expect(b.durationSec).toBeLessThanOrEqual(21);
    expect(c.recipe).toBe("C"); expect(c.durationSec).toBeGreaterThanOrEqual(25); expect(c.durationSec).toBeLessThanOrEqual(35); expect(c.captions).toBe(true); expect(c.segments).toHaveLength(1);
  });
  it("B ставит итог (позднюю часть) первым, потом начало; крючок — из речи, титры выключены", () => {
    expect(b.segments.length).toBe(2);
    expect(b.segments[0].start).toBeGreaterThan(b.segments[1].start);
    expect(b.chips.some((chip) => chip.code === "order")).toBe(true);
    expect(b.captions).toBe(false);
    expect(b.hook?.text.length ?? 0).toBeGreaterThan(0);
    expect(b.hook!.text.length).toBeLessThanOrEqual(70);
    const spoken = analysis.words.map((w) => w.text).join(" ");
    expect(spoken).toContain(b.hook!.text);
  });
  it("куски внутри исходника, длительность = сумма кусков, каждая пара отличается минимум в двух измерениях", () => {
    for (const plan of [a, b, c]) {
      for (const s of plan.segments) { expect(s.start).toBeGreaterThanOrEqual(0); expect(s.end).toBeLessThanOrEqual(analysis.durationSec + 0.01); expect(s.end).toBeGreaterThan(s.start); }
      expect(plan.durationSec).toBeCloseTo(segmentsDuration(plan.segments), 1);
    }
    const report = checkDiversity([a, b, c]);
    for (const pair of report.pairs) expect(pair.dims.length).toBeGreaterThanOrEqual(2);
    expect(selectDistinct([a, b, c]).dropped).toEqual([]);
  });
  it("почти одинаковая версия ловится и выбрасывается", () => {
    const twin: VariantPlan = { ...a, recipe: "B", segments: a.segments.map((s) => ({ start: s.start + 0.5, end: s.end + 0.5 })) };
    expect(checkDiversity([a, twin]).ok).toBe(false);
    expect(selectDistinct([a, twin, c]).dropped).toEqual(["B"]);
  });
  it("видео без речи: без титров и без крючка; короткие исходники (8–14 с) не выходят за клип", () => {
    const silent = fixture(45, false);
    expect(planRecipeA(silent).captions).toBe(false);
    expect(planRecipeC(silent).captions).toBe(false);
    expect(planRecipeB(silent).hook).toBeNull();
    for (const d of [8, 10, 14]) for (const plan of planManualVariants(fixture(d))) {
      expect(plan.segments.length).toBeGreaterThan(0);
      for (const s of plan.segments) { expect(s.start).toBeGreaterThanOrEqual(0); expect(s.end).toBeLessThanOrEqual(d + 0.01); }
    }
  });
});

describe("ремикс: речь никогда не режется посреди фразы", () => {
  it("каждая версия (с расшифровкой и без, с любыми настройками) начинается и кончается на паузе", () => {
    for (const analysis of [fixture(), untranscribed(), fixture(95, true, 0.5), fixture(40, true, 1.4)]) {
      for (const captions of ["auto", "on", "off"] as const) for (const order of ["auto", "original"] as const) for (const pauses of ["keep", "trim"] as const) {
        const { plans } = planVariants(analysis, { recipes: ["A", "B", "C"], captions, order, pauses });
        expect(plans.length).toBeGreaterThanOrEqual(2);
        for (const plan of plans) {
          expect(cutsInsidePhrases(plan.segments, analysis.phrases), `${plan.recipe} ${captions}/${order}/${pauses}`).toEqual([]);
          expect(plan.durationSec).toBeLessThanOrEqual(MAX_VARIANT_SEC);
        }
      }
    }
  });
  it("край внутри фразы уходит на край фразы; наложение двух кусков снимается на паузе", () => {
    const phrases = [{ start: 1, end: 4 }, { start: 5, end: 8 }, { start: 9, end: 12 }];
    expect(wholePhraseSegments([{ start: 2.5, end: 6 }], phrases, 20)).toEqual([{ start: 0.85, end: 8.15 }]);
    // B-like: payoff starts inside the phrase the setup ends in → the setup ends where the payoff starts (a pause)
    const out = wholePhraseSegments([{ start: 9.5, end: 12 }, { start: 1, end: 6 }], phrases, 20);
    expect(cutsInsidePhrases(out, phrases)).toEqual([]);
    expect(out[0]).toEqual({ start: 8.85, end: 12.15 });
    expect(out[1].end).toBeLessThanOrEqual(out[0].start);
  });
  it("длинная версия укорачивается только по концу фразы", () => {
    const phrases = Array.from({ length: 20 }, (_, i) => ({ start: i * 4 + 0.5, end: i * 4 + 3.5 }));
    const fit = fitWholePhrases([{ start: 0, end: 80 }], phrases, 58);
    expect(segmentsDuration(fit)).toBeLessThanOrEqual(58);
    expect(cutsInsidePhrases(fit, phrases)).toEqual([]);
    expect(fitWholePhrases([{ start: 0, end: 80 }], [], 58)).toEqual([{ start: 0, end: 58 }]);
  });
  it("wholePhrases не трогает план, который уже на паузах", () => {
    const a = fixture();
    const plan = planRecipeC(a);
    const once = wholePhrases(plan, a);
    expect(wholePhrases(once, a)).toBe(once);
  });
});

describe("ремикс: настройки (порт SA options.test)", () => {
  const analysis = fixture();
  const plans = planManualVariants(analysis);
  it("сохранённые настройки читаются терпимо; меньше двух форматов — по умолчанию", () => {
    expect(parseRemixOptions(null)).toEqual(DEFAULT_REMIX_OPTIONS);
    expect(parseRemixOptions({ recipes: ["A"], captions: "x", order: 7, pauses: {} })).toEqual(DEFAULT_REMIX_OPTIONS);
    expect(parseRemixOptions({ recipes: ["C", "A", "Z"], captions: "off", order: "original", pauses: "trim" })).toEqual({ recipes: ["A", "C"], captions: "off", order: "original", pauses: "trim" });
  });
  it("по умолчанию ничего не меняется; собираются только выбранные форматы", () => {
    expect(applyRemixOptions(plans, analysis, DEFAULT_REMIX_OPTIONS)).toEqual(plans);
    expect(applyRemixOptions(plans, analysis, { ...DEFAULT_REMIX_OPTIONS, recipes: ["A", "C"] }).map((p) => p.recipe)).toEqual(["A", "C"]);
  });
  it("титры вкл/выкл во всех версиях и только там, где есть слова", () => {
    expect(applyRemixOptions(plans, analysis, { ...DEFAULT_REMIX_OPTIONS, captions: "off" }).every((p) => !p.captions)).toBe(true);
    expect(applyRemixOptions(plans, analysis, { ...DEFAULT_REMIX_OPTIONS, captions: "on" }).every((p) => p.captions)).toBe(true);
    const mute = untranscribed();
    expect(applyRemixOptions(planManualVariants(mute), mute, { ...DEFAULT_REMIX_OPTIONS, captions: "on" }).some((p) => p.captions)).toBe(false);
  });
  it("«как снято» возвращает сцены B в порядок съёмки", () => {
    const b = plans.find((p) => p.recipe === "B")!;
    const [fixed] = applyRemixOptions([b], analysis, { ...DEFAULT_REMIX_OPTIONS, order: "original" });
    expect(fixed.segments[0].start).toBeLessThan(fixed.segments[1].start);
    expect(fixed.chips.some((c) => c.code === "order")).toBe(false);
  });
  it("обрезка пауз: длинные паузы между фразами до 0,4 с, куски не короче 1 с, не больше 8", () => {
    const long = fixture(60, true, 1.3);
    const c = planManualVariants(long).find((p) => p.recipe === "C")!;
    const [trimmed] = applyRemixOptions([c], long, { ...DEFAULT_REMIX_OPTIONS, pauses: "trim" });
    expect(trimmed.segments.length).toBeGreaterThan(1);
    expect(trimmed.segments.length).toBeLessThanOrEqual(MAX_SEGMENTS);
    expect(trimmed.segments.every((s) => s.end - s.start >= 1 - 1e-6)).toBe(true);
    expect(trimmed.durationSec).toBeLessThan(c.durationSec);
    expect(cutsInsidePhrases(trimmed.segments, long.phrases)).toEqual([]);
    const one = trimPausesInSegments([{ start: 0, end: 10 }], [{ start: 4, end: 5.4 }]);
    expect(one.segments).toEqual([{ start: 0, end: 4.2 }, { start: 5.2, end: 10 }]);
  });
});

describe("ремикс: закрытый список ffmpeg (порт SA render-plan.test)", () => {
  const base: RenderPlan = { segments: [{ start: 12, end: 15.5 }, { start: 1, end: 9 }], fit: "blur", hasAudio: true, loopSeam: false };
  it("разрешённые операции и запрещённые приёмы названы; концевая заставка запрещена", () => {
    expect(ALLOWED_RENDER_OPS).toEqual(expect.arrayContaining(["cut", "reorder", "concat", "reframe-to-9x16", "loudness-normalise"]));
    for (const t of ["noise", "speed-change", "micro-crop", "fps-change", "mirror", "metadata-spoof", "end-card"]) expect(FORBIDDEN_TECHNIQUES).toContain(t);
    expect([...ALLOWED_FILTERS].filter((n) => FORBIDDEN_FILTERS.has(n))).toEqual([]);
  });
  it.each([["cover", { fit: "cover" as const }], ["blur", {}], ["one segment", { segments: [{ start: 0, end: 8 }] }], ["loop seam", { loopSeam: true }]])("каждый план проходит проверку (%s)", (_n, patch) => {
    const plan = { ...base, ...patch };
    const args = buildRenderArgs(plan, io);
    expect(() => assertAllowedRenderArgs(args, plan)).not.toThrow();
    for (const name of filterNames(args[args.indexOf("-filter_complex") + 1])) expect(ALLOWED_FILTERS.has(name)).toBe(true);
  });
  it("никакой скорости, частоты кадров, геометрии сверх 9:16, метаданных и заставки", () => {
    const text = buildRenderArgs(base, io).join(" ");
    for (const banned of [" -r ", " -vf ", " -af ", "setpts", "atempo", "fps=", "hflip", "noise", "rotate", "eq=", "drawtext", "-loop", "-metadata", "anullsrc"]) expect(text).not.toContain(banned);
    const args = buildRenderArgs(base, io);
    expect(args[args.indexOf("-map_metadata") + 1]).toBe("-1");
    expect(args.flatMap((x, i) => (x === "-ss" ? [args[i + 1]] : []))).toEqual(["12.000", "1.000"]);
  });
  it("звук: безопасная нормализация (apad → loudnorm → atrim), шов петли; тишина для видео без звука", () => {
    const measure = buildLoudnessMeasureArgs(base, "/w/src.mp4");
    const audio = buildAudioArgs({ ...base, loopSeam: true, loudness: { measuredI: -20, measuredTP: -3, measuredLRA: 5, measuredThresh: -30, offset: 0.1 } }, { source: "/w/src.mp4", output: "/w/a.m4a" });
    for (const a of [measure, audio, buildSilentAudioArgs(11.5, "/w/a.m4a")]) expect(() => assertAllowedRenderArgs(a)).not.toThrow();
    expect(measure.join(" ")).toContain("apad=pad_dur=6,loudnorm=I=-14");
    expect(audio.join(" ")).toMatch(/apad=pad_dur=6,loudnorm=I=-14.*linear=true,aresample=48000,atrim=0:11\.500,afade=t=in/u);
  });
  it.each([
    ["noise", ["-filter_complex", "[0:v]noise=alls=3[v]"], "FILTER_NOT_ALLOWED"],
    ["speed", ["-filter_complex", "[0:v]setpts=0.98*PTS[v]"], "FILTER_NOT_ALLOWED"],
    ["fps", ["-filter_complex", "[0:v]fps=29.5[v]"], "FILTER_NOT_ALLOWED"],
    ["mirror", ["-filter_complex", "[0:v]hflip[v]"], "FILTER_NOT_ALLOWED"],
    ["text end card", ["-filter_complex", "[0:v]drawtext=text=LOGO[v]"], "FILTER_NOT_ALLOWED"],
    ["micro crop", ["-filter_complex", "[0:v]crop=1070:1900[v]"], "CROP_NOT_ALLOWED"],
    ["near-frame scale", ["-filter_complex", "[0:v]scale=1082:1924:force_original_aspect_ratio=increase[v]"], "SCALE_NOT_ALLOWED"],
    ["forced frame rate", ["-r", "29.9"], "OPTION_NOT_ALLOWED"],
    ["looped still (end card)", ["-loop", "1", "-i", "/w/card.jpg"], "OPTION_NOT_ALLOWED"],
    ["image input", ["-f", "image2", "-i", "/w/logo.png"], "INPUT_NOT_ALLOWED"],
    ["lavfi colour card", ["-f", "lavfi", "-i", "color=c=black"], "INPUT_NOT_ALLOWED"],
    ["spoofed metadata", ["-metadata", "creation_time=2020"], "OPTION_NOT_ALLOWED"],
    ["kept metadata", ["-map_metadata", "0"], "METADATA_NOT_ALLOWED"],
  ])("отказывает: %s", (_n, extra, code) => {
    let caught: unknown;
    try { assertAllowedRenderArgs(["-hide_banner", ...extra]); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(RenderPlanViolation);
    expect((caught as RenderPlanViolation).code).toBe(code);
  });
  it("перевёрнутый или отрицательный кусок — отказ; кадр: вертикальное — обрезка, горизонтальное — поля с размытием", () => {
    expect(() => assertAllowedRenderArgs([], { segments: [{ start: 5, end: 5 }] })).toThrow(RenderPlanViolation);
    expect(() => assertAllowedRenderArgs([], { segments: [{ start: -1, end: 2 }] })).toThrow(RenderPlanViolation);
    expect(fitFor(1080, 1920)).toBe("cover");
    expect(fitFor(1920, 1080)).toBe("blur");
  });
  it("все версии плана проходят проверку", () => {
    for (const plan of planManualVariants(fixture())) { const r = renderOf(plan); expect(() => assertAllowedRenderArgs(buildRenderArgs(r, io), r)).not.toThrow(); }
  });
});

describe("ремикс: разбор вывода ffmpeg (порт SA media-facts.test)", () => {
  it("склейки сцен: слишком близкие объединяются", () => {
    const stderr = ["pts_time:0.1", "pts_time:3.5", "pts_time:3.9", "pts_time:8.25"].map((t) => `[Parsed_showinfo] n: 0 ${t} pos: 1`).join("\n");
    expect(parseSceneCuts(stderr)).toEqual([3.5, 8.25]);
  });
  it("громкость по окнам; JSON loudnorm; тишина → без нормализации", () => {
    const rate = 1000; const pcm = new Float32Array(rate * 4);
    for (let i = 0; i < rate; i++) pcm[i] = 0.5 * Math.sin(i / 3);
    const db = rmsDbWindows(pcm, rate, 0.5);
    expect(db).toHaveLength(8); expect(db[0]).toBeGreaterThan(-12); expect(db[3]).toBe(-90);
    const stderr = `noise\n{\n\t"input_i" : "-23.40",\n\t"input_tp" : "-4.10",\n\t"input_lra" : "6.20",\n\t"input_thresh" : "-33.80",\n\t"target_offset" : "0.20"\n}`;
    expect(parseLoudnorm(stderr)).toEqual({ measuredI: -23.4, measuredTP: -4.1, measuredLRA: 6.2, measuredThresh: -33.8, offset: 0.2 });
    expect(parseLoudnorm(stderr.replace("-23.40", "-inf"))).toBeNull();
    expect(parseLoudnorm("nothing")).toBeNull();
  });
  it("паузы между фразами", () => {
    expect(gapsBetween([{ start: 1, end: 3 }, { start: 3.2, end: 5 }, { start: 6, end: 9 }], 10)).toEqual([{ start: 0, end: 1 }, { start: 5, end: 6 }, { start: 9, end: 10 }]);
  });
});

describe("ремикс: документ проекта «Видео»", () => {
  const analysis = fixture();
  const words = analysis.words.map((w, id) => ({ id, text: w.text.replace(/[.!?]/gu, ""), raw: w.text, start: w.start, end: w.end }));
  const style = { id: "s", name: "s", fontFamily: "Inter", palette: { accent: "#fff", dark: "#000", light: "#fff", text: "#fff" }, looks: { phrase: { id: "phrase" }, hook: { id: "hook" } }, defaultLook: "phrase", hookLook: "hook", group: { kind: "phrase", maxWords: 4, maxChars: 28 }, rules: [], minGap: 1, maxPerMinute: 8, emphasis: { numbers: false, terms: [] } } as never;
  const [a, b, c] = planManualVariants(analysis);

  it("никаких плашек: ни концевой заставки, ни логотипа", () => {
    for (const plan of [a, b, c]) {
      const doc = variantDoc(plan, words, { style }, { duration: plan.durationSec, language: "en" });
      expect(doc.overlays).toEqual([]);
      expect(() => assertNoEndCard(doc)).not.toThrow();
    }
    expect(() => assertNoEndCard({ overlays: [{ kind: "endcard" }] } as never)).toThrow("REMIX_END_CARD_FORBIDDEN");
  });
  it("C: титры на всё видео; слова на новой шкале и внутри длительности", () => {
    const doc = variantDoc(c, words, { style }, { duration: c.durationSec, language: "en" });
    expect(doc.captionOff).toEqual([]);
    expect(doc.words.length).toBeGreaterThan(10);
    expect(doc.cards.length).toBeGreaterThan(0);
    expect(doc.words.every((w) => w.start >= 0 && w.end <= doc.duration + 0.001)).toBe(true);
  });
  it("B: показан только крючок (фраза итога) в виде крючка, дальше титры выключены", () => {
    const doc = variantDoc(b, words, { style }, { duration: b.durationSec, language: "en" });
    expect(doc.captionOff).toHaveLength(1);
    expect(doc.captionOff[0].end).toBe(doc.duration);
    expect(doc.cards.some((card) => card.look === "hook")).toBe(true);
    expect(doc.cards.filter((card) => card.look === "hook").every((card) => card.start < doc.captionOff[0].start)).toBe(true);
  });
  it("без расшифровки: слов нет, документ пустой по титрам", () => {
    const plan = planManualVariants(untranscribed())[0];
    const doc = variantDoc(plan, [], { style }, { duration: plan.durationSec, language: null });
    expect(doc.words).toEqual([]); expect(doc.cards).toEqual([]);
  });
  it("тексты: значки и ошибки по-русски", () => {
    expect(chipText({ code: "length", value: 8 })).toBe("8 с");
    expect(chipText({ code: "start", value: 12.5 })).toBe("старт 12,5 с");
    expect(errorText("REMIX_NOT_DIVERSE")).toMatch(/разные версии/u);
    expect(errorText("???")).toMatch(/не так/u);
  });
});
