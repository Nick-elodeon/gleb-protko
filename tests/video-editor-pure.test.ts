/**
 * Package V (wave 5): pure logic of the video editor — limits, document validation, cuts and the time map, undo/redo,
 * caption fix vs cut, transcript timing, audio mix, cleanup rules, templates, manual pack, planner validation.
 * No database, no network, no browser.
 */
import { describe, it, expect } from "vitest";
import { checkSources, exportMatchesPreview, VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { parseDoc, docSummary, toProject } from "@/lib/video-editor/doc";
import { addOverlay, adoptPlan, cutWords, emptyProject, fixCaptionWord, omitCaptionWords, outputDuration, patchOverlay, removeOverlay, restoreCut, timeMapOf, toDoc, withWords } from "@/lib/video-editor/engine";
import { commit, historyOf, redo, undo, canUndo, canRedo } from "@/lib/video-editor/history";
import { linesForPlanner, parseTimedTranscript, wordsFromPaste, wordsFromText } from "@/lib/video-editor/transcript";
import { duckEnvelope, encodeWav, mixAudio, resampleLinear, rmsWindows, speechInOutput, speechSpans } from "@/lib/video-editor/audio";
import { applySuggestions, buildCleanup, suggestionSummary } from "@/lib/video-editor/cleanup";
import { TEMPLATE_IDS, applyKit, applyTemplate, templateOverlays, MONTAGE_KITS } from "@/lib/video-editor/templates";
import { buildManualPack, REEL_MAX_SECONDS } from "@/lib/video-editor/manual-pack";
import { brandMontageStyle } from "@/lib/video-editor/brand-style";
import { euroledStyle } from "@/lib/montage/styles";
import { buildTimeMap, outputToSource, sourceToOutput, projectInterval } from "@/lib/montage/time-map";
import { PlanSchema, parsePlan } from "@/lib/montage/plan-schema";
import { unsupportedNumbers, numberlessPlaques } from "@/lib/montage/plan-facts";
import { montagePlannerAgent } from "@/lib/ai/agents/montage-planner";
import { visibleCards } from "@/lib/montage/compose";
import { QuietWindowDetector } from "@/lib/montage/quiet-window-detector";
import { HOMESTORY_BRAND } from "@/lib/brand-defaults";

const style = () => euroledStyle();
const SCRIPT = "Hello there. Um, this is a test. Test test of the editor. Call us today.";
function project(duration = 20) {
  return withWords(emptyProject(style(), duration), wordsFromText(SCRIPT, duration, [{ start: 0.5, end: duration - 0.5 }]), "en");
}

describe("limits (owner 08.12: 3 files, 300 MB, 180 s in total; SA had 100 MB / 60 s)", () => {
  const ok = { name: "a.mp4", type: "video/mp4", bytes: 5_000_000, seconds: 20 };
  it("accepts a normal set", () => { expect(checkSources([ok, { ...ok, name: "b.mov" }, { ...ok, name: "c.webm", type: "" }])).toEqual([]); });
  it("refuses an empty pick, a fourth file, a non-video, an empty file", () => {
    expect(checkSources([]).map((p) => p.code)).toEqual(["empty"]);
    expect(checkSources([ok, ok, ok, ok]).map((p) => p.code)).toContain("too_many");
    expect(checkSources([{ name: "x.pdf", type: "application/pdf", bytes: 10 }]).map((p) => p.code)).toEqual(["not_video"]);
    expect(checkSources([{ ...ok, bytes: 0 }]).map((p) => p.code)).toContain("zero_length");
  });
  it("300 MB is the edge: 300 MB passes, one byte more does not", () => {
    expect(VIDEO_LIMITS.maxBytes).toBe(300 * 1024 * 1024);
    expect(checkSources([{ ...ok, bytes: VIDEO_LIMITS.maxBytes }])).toEqual([]);
    expect(checkSources([{ ...ok, bytes: VIDEO_LIMITS.maxBytes + 1 }]).map((p) => p.code)).toEqual(["too_big"]);
  });
  it("180 s is the sum over files, not per file (the owner's 71 s Reel passes)", () => {
    expect(VIDEO_LIMITS.maxTotalSeconds).toBe(180);
    expect(checkSources([{ ...ok, seconds: 71 }])).toEqual([]);
    expect(checkSources([{ ...ok, seconds: 90 }, { ...ok, seconds: 90 }])).toEqual([]);
    expect(checkSources([{ ...ok, seconds: 90 }, { ...ok, seconds: 91 }]).map((p) => p.code)).toEqual(["too_long"]);
  });
  it("a file whose duration is not known yet passes the first check", () => {
    expect(checkSources([{ name: "a.mp4", type: "video/mp4", bytes: 1 }])).toEqual([]);
  });
  it("export vs preview: ≤ 5 %", () => {
    expect(exportMatchesPreview(19.2, 20)).toBe(true);
    expect(exportMatchesPreview(18.9, 20)).toBe(false);
    expect(exportMatchesPreview(NaN, 20)).toBe(false);
  });
});

describe("stored document", () => {
  it("a built project validates and round-trips", () => {
    const d = toDoc(project());
    const r = parseDoc(JSON.parse(JSON.stringify(d)));
    expect(r.ok).toBe(true);
  });
  it("rejects what the browser must not be trusted with", () => {
    const d = toDoc(project());
    const bad = (m: (x: any) => void) => { const c = JSON.parse(JSON.stringify(d)); m(c); return parseDoc(c); };
    expect(bad((x) => { x.words[1].id = x.words[0].id; }).ok).toBe(false);
    expect(bad((x) => { x.words[0].end = 999; }).ok).toBe(false);
    expect(bad((x) => { x.cards[0].to = 9999; }).ok).toBe(false);
    expect(bad((x) => { x.cuts = [{ start: 1, end: 999 }]; }).ok).toBe(false);
    expect(bad((x) => { x.overlays = [{ id: "o0", kind: "hook", start: 1, end: 2, x: 5, y: 0, text: "a" }]; }).ok).toBe(false);
    expect(bad((x) => { x.zooms = [{ start: 0, end: 1, scale: 2 }]; }).ok).toBe(false);
    expect(bad((x) => { x.style.defaultLook = "nope"; }).ok).toBe(false);
    expect(bad((x) => { x.words = Array.from({ length: 3001 }, (_, i) => ({ id: i, text: "a", start: 0, end: 1 })); }).ok).toBe(false);
    expect(parseDoc("nope").ok).toBe(false);
  });
  it("summary counts the output length after cuts", () => {
    const p = project(20);
    const r = cutWords(p, 2, 3, "c1");
    const s = docSummary(toDoc(r.project));
    expect(s.cuts).toBe(1);
    expect(s.seconds).toBeLessThan(20);
  });
});

describe("cuts, restore and the time map", () => {
  it("a cut removes the words' time; output length shrinks by exactly that", () => {
    const p = project(20);
    const w = p.words;
    const r = cutWords(p, w[2].id, w[4].id, "c1");
    expect(r.result.ok).toBe(true);
    const cut = r.project.cuts![0];
    expect(cut.start).toBeCloseTo(w[2].start); expect(cut.end).toBeCloseTo(w[4].end);
    expect(outputDuration(r.project)).toBeCloseTo(20 - (cut.end - cut.start), 6);
    const map = timeMapOf(r.project)!;
    expect(sourceToOutput(map, (cut.start + cut.end) / 2)).toBeNull();
    expect(outputToSource(map, map.outputDuration / 2)).not.toBeNull();
  });
  it("restore is exact: the project is the same as before the cut", () => {
    const p = project(20);
    const r = cutWords(p, p.words[1].id, p.words[1].id, "c1");
    const back = restoreCut(r.project, "c1");
    expect(back.cuts).toEqual([]);
    expect(outputDuration(back)).toBe(20);
    expect(back.words).toEqual(p.words);
  });
  it("refuses overlapping and total cuts", () => {
    const p = project(20);
    const a = cutWords(p, p.words[2].id, p.words[4].id, "c1").project;
    const dup = cutWords(a, p.words[3].id, p.words[3].id, "c2");
    expect(dup.result).toEqual({ ok: false, reason: "CUT_OVERLAPS_EXISTING" });
    const stale = cutWords(p, 9999, 9999, "c3");
    expect(stale.result).toEqual({ ok: false, reason: "STALE_SELECTION" });
    expect(() => buildTimeMap(20, [{ start: 0, end: 20 }])).toThrow("EMPTY_OUTPUT");
  });
  it("«Исправить титр» changes text only: audio, timing and cuts are untouched", () => {
    let p = project(20);
    p = cutWords(p, p.words[5].id, p.words[5].id, "c1").project;
    const before = p;
    const w = p.words[1];
    const next = fixCaptionWord(p, w.id, "Hallo");
    expect(next.words[1].text).toBe("Hallo");
    expect(next.words[1].raw).toBe(w.text);
    expect(next.words[1].start).toBe(w.start); expect(next.words[1].end).toBe(w.end);
    expect(next.cuts).toEqual(before.cuts);
    expect(outputDuration(next)).toBe(outputDuration(before));
    expect(fixCaptionWord(p, w.id, "two words")).toBe(p); // one word only
    expect(fixCaptionWord(p, w.id, "  ")).toBe(p);
  });
  it("hiding words from captions never cuts audio; cut words vanish from the visible cards", () => {
    let p = project(20);
    const hidden = omitCaptionWords(p, [p.words[0].id]);
    expect(hidden.cuts).toEqual([]);
    expect(visibleCards(hidden).flatMap((c) => hidden.words.slice(c.from, c.to + 1).map((w) => w.id))).not.toContain(p.words[0].id);
    p = cutWords(p, p.words[2].id, p.words[2].id, "c1").project;
    expect(visibleCards(p).flatMap((c) => p.words.slice(c.from, c.to + 1).map((w) => w.id))).not.toContain(p.words[2].id);
  });
  it("projectInterval splits an interval around a cut", () => {
    const map = buildTimeMap(10, [{ start: 4, end: 6 }]);
    expect(projectInterval(map, 3, 7)).toEqual([{ start: 3, end: 4 }, { start: 4, end: 5 }]);
  });
});

describe("undo / redo", () => {
  it("steps back and forth, a new change clears redo, limit holds", () => {
    let h = historyOf(1);
    h = commit(h, 2); h = commit(h, 3);
    expect(h.present).toBe(3); expect(canUndo(h)).toBe(true);
    h = undo(h); expect(h.present).toBe(2); expect(canRedo(h)).toBe(true);
    h = redo(h); expect(h.present).toBe(3);
    h = undo(h); h = commit(h, 9);
    expect(canRedo(h)).toBe(false);
    expect(commit(h, h.present)).toBe(h);
    let big = historyOf(0);
    for (let i = 1; i <= 150; i++) big = commit(big, i, 100);
    expect(big.past.length).toBe(100);
  });
  it("undo of a cut gives back the same project object", () => {
    const p = project(); let h = historyOf(p);
    h = commit(h, cutWords(p, p.words[1].id, p.words[1].id, "c1").project);
    expect(undo(h).present).toBe(p);
  });
});

describe("transcript timing", () => {
  it("words land inside the voiced spans, in order, not overlapping", () => {
    const spans = [{ start: 1, end: 3 }, { start: 6, end: 9 }];
    const w = wordsFromText("one two three four five six seven eight", 12, spans);
    expect(w).toHaveLength(8);
    for (const x of w) expect(spans.some((s) => x.start >= s.start - 1e-6 && x.end <= s.end + 1e-6)).toBe(true);
    for (let i = 1; i < w.length; i++) expect(w[i].start).toBeGreaterThanOrEqual(w[i - 1].end - 1e-6);
    expect(w.map((x) => x.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
  it("without spans the text is spread over the clip; empty text gives nothing", () => {
    const w = wordsFromText("a b c", 6);
    expect(w[0].start).toBeGreaterThanOrEqual(0); expect(w.at(-1)!.end).toBeLessThanOrEqual(6);
    expect(wordsFromText("   ", 6)).toEqual([]);
    expect(wordsFromText("a", 0)).toEqual([]);
  });
  it("longer words take longer", () => {
    const [a, b] = wordsFromText("I extraordinarily", 10);
    expect(b.end - b.start).toBeGreaterThan(a.end - a.start);
  });
  it("parses SRT, VTT and «m:ss text» lines; plain text has no timing", () => {
    const srt = "1\n00:00:01,000 --> 00:00:03,500\nSveiki visiem\n\n2\n00:00:04,000 --> 00:00:06,000\nlabs ekrāns";
    expect(parseTimedTranscript(srt)).toEqual([{ start: 1, end: 3.5, text: "Sveiki visiem" }, { start: 4, end: 6, text: "labs ekrāns" }]);
    expect(parseTimedTranscript("WEBVTT\n\n00:01.000 --> 00:02.000\nhi there")?.[0]).toMatchObject({ start: 1, end: 2, text: "hi there" });
    expect(parseTimedTranscript("0:01 первая строка\n0:05 вторая")?.map((l) => l.start)).toEqual([1, 5]);
    expect(parseTimedTranscript("просто текст без времени")).toBeNull();
  });
  it("timed lines keep each line's words inside that line", () => {
    const w = wordsFromPaste("00:00:01,000 --> 00:00:03,000\nraz dva tri\n\n00:00:05,000 --> 00:00:07,000\nchetyre pyat", 10);
    expect(w).toHaveLength(5);
    expect(w.slice(0, 3).every((x) => x.start >= 1 && x.end <= 3)).toBe(true);
    expect(w.slice(3).every((x) => x.start >= 5 && x.end <= 7)).toBe(true);
  });
  it("planner lines carry text and times only", () => {
    const lines = linesForPlanner(project(20).words);
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(Object.keys(l).sort()).toEqual(["end", "start", "text"]);
  });
});

describe("audio helpers", () => {
  const rate = 8000;
  const tone = (sec: number, amp: number) => Float32Array.from({ length: Math.round(sec * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / rate));
  it("speech spans find the loud part of a clip and ignore the quiet part", () => {
    const s = new Float32Array(rate * 6);
    s.set(tone(2, 0.4), rate * 2);
    const spans = speechSpans(rmsWindows(s, rate));
    expect(spans).toHaveLength(1);
    expect(spans[0].start).toBeGreaterThan(1.9); expect(spans[0].end).toBeLessThan(4.1);
  });
  it("pauses come out of the quiet-window detector as intervals", () => {
    const s = new Float32Array(rate * 6); s.set(tone(1, 0.4), 0); s.set(tone(1, 0.4), rate * 5);
    const det = new QuietWindowDetector(); for (const w of rmsWindows(s, rate)) det.push(w);
    const q = det.finish().intervals;
    expect(q).toHaveLength(1); expect(q[0].end - q[0].start).toBeGreaterThan(3.5);
  });
  it("WAV has a valid header and the right length", () => {
    const wav = encodeWav(tone(1, 0.5), rate);
    const txt = (a: number, b: number) => String.fromCharCode(...wav.slice(a, b));
    expect(txt(0, 4)).toBe("RIFF"); expect(txt(8, 12)).toBe("WAVE"); expect(txt(36, 40)).toBe("data");
    expect(wav.length).toBe(44 + rate * 2);
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(rate);
  });
  it("one minute of 16 kHz mono fits the audio limit sent for transcription", () => {
    expect(44 + VIDEO_LIMITS.maxSpeechSeconds * 16000 * 2).toBeLessThan(VIDEO_LIMITS.maxAudioBytes);
    // the whole clip's sound goes to our server for recognition (was 62 s: a 71 s clip fell back to the in-browser model)
    expect(VIDEO_LIMITS.maxSpeechSeconds).toBeGreaterThanOrEqual(VIDEO_LIMITS.maxTotalSeconds);
    expect(resampleLinear(tone(1, 0.1), rate, 16000).length).toBe(16000);
  });
  it("the mix drops cut parts and has the output length", () => {
    const voice = [tone(10, 0.5)];
    const map = buildTimeMap(10, [{ start: 2, end: 4 }]);
    const out = mixAudio({ voice, rate, kept: map.kept, outputDuration: map.outputDuration });
    expect(out[0].length).toBe(Math.round(8 * rate));
    // past the 6 ms anti-click fade, the sample after the join is the source sample after the cut
    const k = Math.round(0.01 * rate);
    expect(out[0][Math.round(2 * rate) + k]).toBeCloseTo(voice[0][Math.round(4 * rate) + k], 6);
    // at the join itself the level starts from silence (no click)
    expect(Math.abs(out[0][Math.round(2 * rate)])).toBeLessThan(0.01);
  });
  it("music: fades in/out, ducks under speech, never clips", () => {
    const voice = [new Float32Array(rate * 10)];
    voice[0].set(tone(3, 0.9), rate * 3);
    const music = [tone(2, 0.9)];
    const settings = { volume: 0.8, fadeIn: 1, fadeOut: 1, duck: true, duckLevel: 0.2 };
    const out = mixAudio({ voice, rate, kept: [{ sourceStart: 0, sourceEnd: 10, outputStart: 0, outputEnd: 10 }], outputDuration: 10, music, settings, speech: [{ start: 3, end: 6 }] })[0];
    const rms = (a: number, b: number) => Math.sqrt(out.slice(Math.round(a * rate), Math.round(b * rate)).reduce((n, x) => n + x * x, 0) / ((b - a) * rate));
    expect(Math.max(...out.map(Math.abs))).toBeLessThanOrEqual(1);
    expect(rms(0, 0.1)).toBeLessThan(rms(1.5, 2.5)); // fade-in vs. open music (voice starts at 3 s)
    expect(rms(4, 5)).toBeLessThan(rms(1.5, 2.5) + 0.5); // sanity
    expect(rms(9.9, 10)).toBeLessThan(rms(7, 8));
    const env = duckEnvelope([{ start: 1, end: 2 }], rate * 4, rate);
    expect(env[Math.round(1.5 * rate)]).toBeGreaterThan(0.9); expect(env[Math.round(3.8 * rate)]).toBeLessThan(0.05);
  });
  it("speech spans follow the cuts into output time", () => {
    const map = buildTimeMap(10, [{ start: 2, end: 4 }]);
    expect(speechInOutput([{ start: 1, end: 6 }], map.kept)).toEqual([{ start: 1, end: 2 }, { start: 2, end: 4 }]);
  });
});

describe("cleanup suggestions: only proposals, every cut reversible", () => {
  const words = (list: string[], at = 1) => list.map((t, i) => ({ id: i, text: t, start: at + i * 0.6, end: at + i * 0.6 + 0.4 }));
  it("hesitations are found per language and never meaningful discourse words", () => {
    expect(buildCleanup({ words: words(["Tad", "ē", "mēs", "nu"]), duration: 10, language: "lv" }).map((s) => s.label)).toEqual(["ē"]);
    expect(buildCleanup({ words: words(["Это", "э-э", "ну", "хорошо"]), duration: 10, language: "ru" }).map((s) => s.label)).toEqual(["э-э"]);
    expect(buildCleanup({ words: words(["so", "um", "like", "this"]), duration: 10, language: "en" }).map((s) => s.label)).toEqual(["um"]);
    expect(buildCleanup({ words: words(["so", "um"]), duration: 10 })).toEqual([]); // language unknown: no guessing
  });
  it("immediate repeats propose the later word only", () => {
    const s = buildCleanup({ words: words(["the", "price", "price", "is"]), duration: 10, language: "en" });
    expect(s).toHaveLength(1); expect(s[0]).toMatchObject({ kind: "repeat", wordIds: [2] });
  });
  it("pauses come from analysis and avoid speech and the clip edges", () => {
    const w = words(["a", "b"], 1);
    const s = buildCleanup({ words: w, duration: 20, language: "en", quiet: [{ start: 5, end: 7, averageRms: 0.001 }, { start: 0, end: 1, averageRms: 0.001 }, { start: 19.9, end: 20, averageRms: 0 }] });
    expect(s.filter((x) => x.kind === "pause")).toHaveLength(1);
    expect(s[0].start).toBeGreaterThan(5); expect(s[0].end).toBeLessThan(7);
  });
  it("applying suggestions makes reversible rule cuts with their reason and refuses an empty result", () => {
    const sug = buildCleanup({ words: words(["so", "um", "ok"]), duration: 10, language: "en" });
    let n = 0;
    const r = applySuggestions([], sug, 10, () => `k${n++}`);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.cuts[0]).toMatchObject({ origin: "rule", id: "k0" }); expect(r.cuts[0].reason).toMatch(/Запинка/); }
    const all = [{ id: "x", kind: "pause" as const, start: 0, end: 10, wordIds: [], label: "", reason: "" }];
    expect(applySuggestions([], all, 10, () => "z")).toEqual({ ok: false, reason: "EMPTY_OUTPUT" });
    expect(suggestionSummary(sug).total).toBe(1);
  });
  it("a dismissed suggestion is not offered again; an already-cut word is skipped", () => {
    const w = words(["so", "um", "ok"]);
    expect(buildCleanup({ words: w, duration: 10, language: "en", dismissed: new Set(["f1"]) })).toEqual([]);
    expect(buildCleanup({ words: w, duration: 10, language: "en", cuts: [{ start: w[1].start, end: w[1].end }] })).toEqual([]);
  });
});

describe("templates and kits", () => {
  const fields = { brand: "HomeStory", title: "Шторы для гостиной", subtitle: "Мягкий свет", price: "от 49 €", priceNote: "замер бесплатно", items: ["Лён", "Бархат", "Блэкаут", "Лишний"], before: "тёмная комната", after: "светлая комната", quote: "Очень довольна", author: "Клиент", cta: "Запишитесь", address: "Rīga", domain: "homestory.lv" };
  it("all eight templates exist", () => { expect(TEMPLATE_IDS).toHaveLength(8); });
  for (const id of TEMPLATE_IDS) {
    it(`${id}: plaques stay inside the clip, never overlap, carry only the person's words`, () => {
      for (const d of [8, 20, 60]) {
        const o = templateOverlays(id, fields, d);
        expect(o.length).toBeGreaterThan(0);
        o.forEach((x, i) => { expect(x.start).toBeGreaterThanOrEqual(0); expect(x.end).toBeLessThanOrEqual(d + 1e-6); expect(x.end).toBeGreaterThan(x.start); if (i) expect(x.start).toBeGreaterThanOrEqual(o[i - 1].end); });
        const allowed = Object.values(fields).flat().join(" ").toLowerCase().replace(/[^\p{L}\p{N}€ ]/gu, " ").split(/\s+/).filter(Boolean);
        const shown = o.flatMap((x) => [x.text, x.tag, x.sub, x.chip]).join(" ").toLowerCase().replace(/[^\p{L}\p{N}€ ]/gu, " ").split(/\s+/).filter(Boolean);
        const free = new Set(["было", "стало"]);
        for (const word of shown) expect(allowed.includes(word) || free.has(word), `${id}: «${word}» is not from the fields`).toBe(true);
      }
    });
  }
  it("a template invents no price, review or list when the fields are empty", () => {
    expect(templateOverlays("product", { title: "Шторы" }, 20).map((o) => o.kind)).toEqual(["hook"]);
    expect(templateOverlays("review", { author: "Анна" }, 20)).toEqual([]);
    expect(templateOverlays("selection", {}, 20)).toEqual([]);
  });
  it("applying a template replaces plaques; the result passes validation", () => {
    const p = applyTemplate(project(20), "offer", fields);
    expect(p.overlays.length).toBeGreaterThan(1);
    expect(parseDoc(JSON.parse(JSON.stringify(toDoc(p)))).ok).toBe(true);
  });
  it("kits change look and grouping, keep the words", () => {
    const p = project(20);
    const k = applyKit(p, "dynamic");
    expect(k.style.defaultLook).toBe(MONTAGE_KITS.dynamic.look);
    expect(k.cards.length).toBe(p.words.length); // one card per word
    expect(k.words.map((w) => w.text)).toEqual(p.words.map((w) => w.text));
  });
  it("manual plaques: add, patch, remove keep ids unique and order by time", () => {
    let p = project(20);
    p = addOverlay(p, { kind: "iconlabel", start: 8, end: 10, x: 0.5, y: 0.4, text: "b" });
    p = addOverlay(p, { kind: "iconlabel", start: 2, end: 4, x: 0.5, y: 0.4, text: "a" });
    expect(p.overlays.map((o) => o.text)).toEqual(["a", "b"]);
    expect(new Set(p.overlays.map((o) => o.id)).size).toBe(2);
    p = patchOverlay(p, p.overlays[0].id, { text: "z" });
    expect(p.overlays[0].text).toBe("z");
    expect(removeOverlay(p, p.overlays[0].id).overlays).toHaveLength(1);
  });
});

describe("brand style (GP brand kit)", () => {
  it("is built from the brand colours and fonts, accent readable on the dark base", () => {
    const s = brandMontageStyle({ name: HOMESTORY_BRAND.name, colors: HOMESTORY_BRAND.colors, typography: { headingFont: "Unbounded", bodyFont: "Manrope" } }, "homestory");
    expect(s.fontFamily).toContain("Unbounded");
    expect(s.palette.accent).toMatch(/^#[0-9a-f]{6}$/i);
    expect(s.defaultLook in s.looks).toBe(true);
  });
  it("a hostile font name falls back", () => {
    const s = brandMontageStyle({ name: "X", colors: HOMESTORY_BRAND.colors, typography: { headingFont: 'x"; } body { display:none' } }, "x");
    expect(s.fontFamily).not.toContain("display");
  });
});

describe("manual publication pack", () => {
  const base = {
    project: { id: "p", title: "Шторы для гостиной", currentVersion: 3, exportedVersion: 3, durationSec: 30, exportedAt: new Date() },
    frameFormat: "reel" as const, outputSeconds: 30,
    asset: { id: "a", storageKey: "vid/x.mp4", bytes: 5_000_000, width: 1080, height: 1920, durationSec: 30 },
    post: { id: "post", format: "reel", status: "draft", caption: "Мягкий свет дома", hashtags: ["#homestory"], language: "ru" },
  };
  it("a complete pack is ready and copies caption + hashtags", () => {
    const p = buildManualPack(base);
    expect(p.ready).toBe(true); expect(p.warnings).toEqual([]);
    expect(p.copyText).toBe("Мягкий свет дома\n\n#homestory");
    expect(p.video?.url).toBe("/api/files/vid/x.mp4");
    expect(p.steps.length).toBeGreaterThan(2);
  });
  it("warns about a stale export, no export, long video, non-vertical, no post, locked post", () => {
    expect(buildManualPack({ ...base, project: { ...base.project, exportedVersion: 2 } }).warnings.map((w) => w.code)).toContain("stale_export");
    expect(buildManualPack({ ...base, asset: null }).warnings.map((w) => w.code)).toContain("no_export");
    expect(buildManualPack({ ...base, outputSeconds: REEL_MAX_SECONDS + 1 }).warnings.map((w) => w.code)).toContain("too_long");
    expect(buildManualPack({ ...base, frameFormat: "square" }).warnings.map((w) => w.code)).toContain("not_vertical");
    expect(buildManualPack({ ...base, post: null }).warnings.map((w) => w.code)).toContain("no_post");
    const locked = buildManualPack({ ...base, post: { ...base.post, status: "published" } });
    expect(locked.ready).toBe(false); expect(locked.warnings.map((w) => w.code)).toContain("post_locked");
    expect(buildManualPack({ ...base, asset: null }).ready).toBe(false);
  });
});

describe("planner contract (no model here: the schema and the checks code applies to any model answer)", () => {
  const plan = (o: object[]) => ({ overlays: o, zooms: [], captionOff: [] });
  it("parsePlan rejects plaques outside the video and invalid kinds; applyPlan keeps the engine valid", () => {
    expect(parsePlan(plan([{ kind: "hook", start: 0, end: 2, text: "Привет" }]), 10).ok).toBe(true);
    expect(parsePlan(plan([{ kind: "hook", start: 8, end: 12, text: "x" }]), 10).ok).toBe(false);
    expect(parsePlan(plan([{ kind: "evil", start: 0, end: 2, text: "x" }]), 10).ok).toBe(false);
    const parsed = parsePlan(plan([{ kind: "price", start: 3, end: 5, text: "4,59 €" }]), 20);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) { const p = adoptPlan(project(20), parsed.plan); expect(p.overlays).toHaveLength(1); expect(parseDoc(JSON.parse(JSON.stringify(toDoc(p)))).ok).toBe(true); }
  });
  it("numbers on screen must be spoken or written in the brief", () => {
    const p = PlanSchema.parse(plan([{ kind: "price", start: 3, end: 5, text: "4,59 €" }, { kind: "stat", start: 6, end: 8, text: "99 gadi" }]));
    expect(unsupportedNumbers(p, "cena ir 4,59 eiro")).toEqual(["99"]);
    expect(numberlessPlaques(PlanSchema.parse(plan([{ kind: "price", start: 1, end: 2, text: "lēti" }])))).toHaveLength(1);
  });
  it("the agent validator applies all three checks, reading numbers from speech text, not from timings", () => {
    const v = montagePlannerAgent.validate!;
    const ctx = (speech: string) => ({ facts: { duration: 10 }, untrusted: [{ source: "video:transcript", text: JSON.stringify([{ from: 3.5, to: 7.25, text: speech }]) }, { source: "video:brief", text: "" }] });
    const ok = PlanSchema.parse(plan([{ kind: "price", start: 3, end: 5, text: "4,59 €" }]));
    expect(v(ok, ctx("cena 4,59 eiro"))).toEqual([]);
    expect(v(ok, ctx("cena zema")).join(" ")).toMatch(/4\.59/);
    const timing = PlanSchema.parse(plan([{ kind: "stat", start: 3, end: 5, text: "7.25 gadi" }]));
    expect(v(timing, ctx("garš teksts")).join(" ")).toMatch(/7\.25/); // 7.25 is a timing, not speech
    const late = PlanSchema.parse(plan([{ kind: "hook", start: 8, end: 12, text: "x" }]));
    expect(v(late, ctx("x")).length).toBeGreaterThan(0);
  });
  it("the agent has no manual twin: without a key the editor works by hand", () => {
    expect(montagePlannerAgent.manualStep).toBe(false);
    expect(montagePlannerAgent.approval).toBeNull();
  });
});

describe("the project round-trips through toProject", () => {
  it("toProject keeps music out of the engine and cuts as an array", () => {
    const d = toDoc(project(), { music: { name: "t.mp3", volume: 0.3, fadeIn: 1, fadeOut: 1, duck: true, duckLevel: 0.3 } });
    expect(toProject(d).cuts).toEqual([]);
    expect(d.music?.name).toBe("t.mp3");
  });
});
