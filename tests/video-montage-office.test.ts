import { describe, expect, it } from "vitest";
import { detectLanguage, hasTrack, looksLike, rememberTrack, shownLanguage, speechLanguageOf, switchTrack } from "@/lib/video-editor/caption-text";
import { translationProblem } from "@/lib/video-editor/translate-captions";
import { cloudAudioAllowedFor } from "@/lib/video-editor/montage-asr";
import { cutRange, dipOutputSpans, dragRange, insertAt, itemsOf, mutedOutputSpans, rangeAt, removeItem, setRange, sourceRangeForOutput } from "@/lib/video-editor/timeline";
import { dipEnvelope, mixAudio, withoutSpans } from "@/lib/video-editor/audio";
import { duplicateProblems, rhythmProblems } from "@/lib/montage/claude/plan";
import { clearOfFace, pickLocal } from "@/lib/content/reel-covers";
import { parseDoc } from "@/lib/video-editor/doc";

const W = (texts: string[]) => texts.map((text, i) => ({ id: i, text, start: i, end: i + 0.8 }));

describe("caption language: what is on screen, not only the mark", () => {
  it("detects ru / lv / en by letters and function words", () => {
    expect(detectLanguage(["Привет", "это", "наши", "шторы"])).toBe("ru");
    expect(detectLanguage(["Šie", "ir", "mūsu", "aizkari", "un", "gaisma"])).toBe("lv");
    expect(detectLanguage(["These", "are", "our", "curtains", "and", "the", "light"])).toBe("en");
    expect(detectLanguage(["OK"])).toBeNull();
  });
  it("a montage marked LV with Russian words shows RU as pressed (06.12 bug: LV did nothing)", () => {
    const d = { speechLanguage: "lv" as const, words: W(["Привет", "это", "наши", "шторы"]) };
    expect(shownLanguage(d)).toBe("ru");
    expect(speechLanguageOf(d)).toBe("ru");
  });
  it("a track stored under a wrong mark (Russian words as LV) is not used", () => {
    const d = { speechLanguage: "ru" as const, words: W(["Привет", "это", "наши", "шторы"]), tracks: { lv: { words: ["Привет", "это", "наши", "шторы"] } } };
    expect(hasTrack(d, "lv")).toBe(false);
    expect(switchTrack(d, "lv")).toBeNull();
  });
  it("Russian speech → LV captions → back to RU from the spoken words (no AI), and LV again from the track", () => {
    const lv = { speechLanguage: "ru" as const, captionLanguage: "lv" as const, words: [
      { id: 0, text: "Šie ir", raw: "Это", start: 0, end: 1 }, { id: 1, text: "mūsu", raw: "наши", start: 1, end: 2 }, { id: 2, text: "aizkari", raw: "шторы", start: 2, end: 3 },
    ] };
    const ru = switchTrack(lv, "ru")!;
    expect(ru.words.map((w) => w.text)).toEqual(["Это", "наши", "шторы"]);
    expect(ru.captionLanguage).toBe("ru");
    expect(hasTrack(ru, "lv")).toBe(true);
    const back = switchTrack(ru, "lv")!;
    expect(back.words.map((w) => w.text)).toEqual(["Šie ir", "mūsu", "aizkari"]);
    expect((rememberTrack(back) as { tracks?: Record<string, { words: string[] }> }).tracks?.lv?.words).toEqual(["Šie ir", "mūsu", "aizkari"]);
  });
  it("looksLike checks the alphabet of short texts", () => {
    expect(looksLike(["Rīga"], "lv")).toBe(true);
    expect(looksLike(["Рига", "сегодня"], "lv")).toBe(false);
  });
});

describe("translation answer check", () => {
  const ru = ["Привет, это наши новые шторы.", "Они блэкаут"];
  it("Russian returned for LV is refused, a right answer passes", () => {
    expect(translationProblem(ru, ["Привет, это наши новые шторы.", "Они блэкаут"], "lv")).toBe("language");
    expect(translationProblem(ru, ["Sveiki, šie ir mūsu jaunie aizkari.", "Tie ir aptumšojoši"], "lv")).toBeNull();
  });
  it("count and empty lines", () => {
    expect(translationProblem(ru, ["Sveiki"], "lv")).toBe("count");
    expect(translationProblem(ru, ["Sveiki, šie ir mūsu aizkari.", ""], "lv")).toBe("empty");
  });
  it("Polar voice to a cloud model only by the owner's switch (07.12: no ticks, flag only)", () => {
    expect(cloudAudioAllowedFor("polar", {} as NodeJS.ProcessEnv)).toBe(true); // owner 12.12: on by default
    expect(cloudAudioAllowedFor("polar", { MONTAGE_CLOUD_ASR_POLAR: "0" } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(cloudAudioAllowedFor("polar", { MONTAGE_CLOUD_ASR_POLAR: "1" } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(cloudAudioAllowedFor("homestory", {} as NodeJS.ProcessEnv)).toBe(true);
  });
});

const base = () => ({
  duration: 20, words: W(["a", "b", "c"]), cards: [], overlays: [], zooms: [{ start: 1, end: 2, scale: 1.04 }], captionOff: [],
  cuts: [{ start: 5, end: 7 }],
  anims: [{ name: "price", label: "Цена", start: 8, end: 10, fullscreen: false }],
  inserts: [{ id: "i1", assetId: "00000000-0000-4000-8000-000000000001", kind: "video" as const, name: "Ткань", start: 2, end: 4, from: 1 }],
  musicDips: [{ start: 10, end: 12, level: 0.2 }],
  style: { group: { kind: "word" } },
});

describe("timeline", () => {
  it("items are in output time (after the cuts) on their lanes", () => {
    const items = itemsOf(base() as never);
    const anim = items.find((i) => i.ref.kind === "anim")!;
    expect([anim.start, anim.end, anim.lane]).toEqual([6, 8, 0]);
    expect(items.find((i) => i.ref.kind === "insert")!.lane).toBe(1);
    expect(items.find((i) => i.ref.kind === "dip")!.start).toBe(8);
  });
  it("a drag moves the plaque by seconds; the source range is mapped back over the cut", () => {
    const items = itemsOf(base() as never);
    const anim = items.find((i) => i.ref.kind === "anim")!;
    const r = dragRange({ mode: "move", start: anim.start, end: anim.end, min: anim.segment.outputStart, max: anim.segment.outputEnd }, 1.5, [], 0.1);
    const src = sourceRangeForOutput(anim, r.start, r.end);
    const d = setRange(base() as never, anim.ref, src.start, src.end) as ReturnType<typeof base>;
    expect(d.anims[0]).toMatchObject({ start: 9.5, end: 11.5 });
  });
  it("edges snap and keep at least 0.3 s", () => {
    expect(dragRange({ mode: "r", start: 2, end: 4, min: 0, max: 10 }, -5, [], 0.1).end).toBeCloseTo(2.3);
    expect(dragRange({ mode: "move", start: 2, end: 4, min: 0, max: 10 }, 0.95, [5], 0.1)).toMatchObject({ start: 3, end: 5, hit: 5 });
  });
  it("a video insert trimmed on the left keeps its picture (in-point moves)", () => {
    const d = setRange(base() as never, { kind: "insert", key: "i1" }, 2.5, 4) as ReturnType<typeof base>;
    expect(d.inserts[0]).toMatchObject({ start: 2.5, end: 4, from: 1.5 });
  });
  it("delete removes plaques, inserts and dips, never captions", () => {
    const b = base();
    expect((removeItem(b as never, { kind: "anim", key: "price" }) as ReturnType<typeof base>).anims).toEqual([]);
    expect((removeItem(b as never, { kind: "insert", key: "i1" }) as ReturnType<typeof base>).inserts).toEqual([]);
    expect((removeItem(b as never, { kind: "dip", key: "0" }) as ReturnType<typeof base>).musicDips).toEqual([]);
    expect(removeItem(b as never, { kind: "card", key: "c" })).toBe(b);
  });
  it("cut between two marks: whole words, merged with a touching cut, never the whole video", () => {
    const d = { duration: 20, words: W(["a", "b", "c", "d"]), cuts: [{ start: 5, end: 7 }] };
    const cuts = cutRange(d as never, 1.5, 0.5)!;
    expect(cuts[0]).toMatchObject({ start: 0.8, end: 1.8 });
    const merged = cutRange(d as never, 7, 9)!;
    expect(merged.find((c) => c.start === 5)!.end).toBe(9);
    expect(cutRange(d as never, 0, 20)).toBeNull();
    expect(cutRange(d as never, 3, 3.01)).toBeNull();
  });
  it("insert at a second, muted and dipped spans in output time, ranges at the playhead", () => {
    const b = base();
    expect(insertAt(b.inserts, 3)?.id).toBe("i1");
    expect(insertAt(b.inserts, 4)).toBeNull();
    expect(mutedOutputSpans({ ...b, inserts: [{ ...b.inserts[0], mute: true }] })).toEqual([{ start: 2, end: 4 }]);
    expect(dipOutputSpans(b)).toEqual([{ start: 8, end: 10, level: 0.2 }]);
    expect(rangeAt(19, 20, 2.5)).toEqual({ start: 17.5, end: 20 });
  });
  it("the stored document accepts inserts, dips, source and consent", () => {
    const d = { duration: 10, words: [], cards: [], overlays: [], zooms: [], captionOff: [],
      style: { id: "s", name: "s", fontFamily: "x", palette: { accent: "#000000", dark: "#000000", light: "#ffffff", text: "#ffffff" }, looks: { a: { id: "a", name: "a", sizePct: 5, weight: 700, upper: false, lineHeight: 1.1, color: "#fff", accent: "#ff0", align: "center", y: 0.7, x: 0.5, maxWidthPct: 90, maxLines: 2, wordMode: "static", enter: "none", exit: "none" } }, defaultLook: "a", group: { kind: "word" }, rules: [], minGap: 0, maxPerMinute: 10, emphasis: { numbers: true, terms: [] } },
      inserts: [{ id: "i", assetId: "00000000-0000-4000-8000-000000000001", kind: "photo", name: "x", start: 1, end: 2 }], musicDips: [{ start: 1, end: 2, level: 0.3 }],
      sourceAssetId: "00000000-0000-4000-8000-000000000002", speechConsent: { at: "2026-12-06T10:00:00Z" } };
    expect(parseDoc(d).ok).toBe(true);
    expect(parseDoc({ ...d, inserts: [{ ...d.inserts[0], end: 30 }] }).ok).toBe(false);
  });
});

describe("audio: hand-lowered music and muted inserts", () => {
  it("dip envelope is the level inside and 1 outside", () => {
    const env = dipEnvelope([{ start: 1, end: 2, level: 0.2 }], 300, 100);
    expect(env[50]).toBe(1);
    expect(env[150]).toBeCloseTo(0.2);
    expect(env[250]).toBe(1);
  });
  it("muted spans silence the voice, the music is not ducked there", () => {
    const rate = 100, voice = [new Float32Array(300).fill(0.5)];
    const out = mixAudio({ voice, rate, kept: [{ sourceStart: 0, sourceEnd: 3, outputStart: 0, outputEnd: 3 }], outputDuration: 3, mute: [{ start: 1, end: 2 }] });
    expect(out[0][50]).toBeCloseTo(0.5);
    expect(out[0][150]).toBe(0);
    expect(withoutSpans([{ start: 0, end: 3 }], [{ start: 1, end: 2 }])).toEqual([{ start: 0, end: 1 }, { start: 2, end: 3 }]);
  });
});

describe("plaque rules: no repeat of the captions, rhythm", () => {
  const words = [{ w: "шторы", s: 3, e: 3.4 }, { w: "блэкаут", s: 3.4, e: 4 }, { w: "держат", s: 4, e: 4.4 }, { w: "свет", s: 4.4, e: 4.8 }];
  const anim = (name: string, startSec: number, endSec: number, props: Record<string, unknown>) => ({ name, startSec, endSec, fullscreen: false, left: 0, top: 0, width: 900, height: 300, props, code: "" });
  it("a plaque with the words being spoken is reported; a number and a short fact are fine", () => {
    expect(duplicateProblems({ animations: [anim("dup", 3, 5, { text: "Шторы блэкаут держат свет" })] }, words)).toHaveLength(1);
    expect(duplicateProblems({ animations: [anim("fact", 3, 5, { text: "99% темноты", color: "#fff" })] }, words)).toHaveLength(0);
  });
  it("too short, under the hook, too often, too wordy", () => {
    const p = rhythmProblems({ animations: [anim("a", 0.5, 2.5, { t: "x" }), anim("b", 3, 3.5, { t: "y" }), anim("c", 10, 12, { t: "один два три четыре пять шесть семь" })] }, 20);
    const by = Object.fromEntries(p.map((x) => [x.name, x.problems.join(" ")]));
    expect(by.a).toMatch(/хук/u);
    expect(by.b).toMatch(/коротко/u);
    expect(by.b).toMatch(/часто/u);
    expect(by.c).toMatch(/много текста/u);
  });
});

describe("reel covers: title never on the face", () => {
  it("local pick puts the title at the bottom", () => {
    expect(pickLocal([{ t: 0, sharp: 1 }, { t: 5, sharp: 2 }], 1)[0].pos).toBe("bottom");
  });
  it("a title zone over the face moves away from it", () => {
    expect(clearOfFace("top", { top: 0.15, bottom: 0.4 })).toBe("bottom");
    expect(clearOfFace("bottom", { top: 0.6, bottom: 0.8 })).toBe("top");
    expect(clearOfFace("top", null)).toBe("top");
    expect(clearOfFace("middle", { top: 0.1, bottom: 0.3 })).toBe("middle");
  });
});
