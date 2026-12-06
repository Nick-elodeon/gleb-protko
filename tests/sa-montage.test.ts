import { describe, expect, it } from "vitest";
import { tightenByWords, fitWordsToSound, isProfane, isBadWord } from "@/lib/video-editor/clean-speech";
import { correctedWords, pickSystem, phrasesFromWords, snapToPhrases, wordsOnOutput } from "@/lib/video-editor/from-materials";
import { montageSystem, newPlanVersion } from "@/lib/video-editor/claude-montage";
import { retimeWords } from "@/lib/video-editor/retime";
import { MONTAGE_OWNER_RULES } from "@/lib/content/owner-rules";
import { MONTAGE_MEMORY_V1, PANEL_MEMORY_V1, PANEL_MEMORY_V2, memoryCraft } from "@/lib/montage/claude/memory";
import {
  PLAN_VERSION_V1, PLAN_VERSION_V2, PLAN_VERSION_V3, enforcePunch, fromRawPlanV3, ownerRulesV2, ownerRulesV3, projectFromClaude, withoutShreds, type ClaudeMontagePlan,
} from "@/lib/montage/claude/plan";
import { applyGenreRules, genreProblems } from "@/lib/montage/genre-rules";
import { buildTimeMap } from "@/lib/montage/time-map";
import type { MontageProject, Word } from "@/lib/montage/types";

const w = (text: string, start: number, end: number, raw?: string) => ({ text, start, end, raw });
const W = (id: number, text: string, start: number, end: number): Word => ({ id, text, start, end });
const video = { width: 1080, height: 1920, fps: 30, duration: 30 };
const brand = { name: "HomeStory", colors: ["#112233"], headingFont: "Inter", bodyFont: "Inter" };

describe("cuts by words: no shreds, swear words out", () => {
  const words = [w("Es", 1, 1.3), w("eju", 1.35, 1.7), w("bļin", 1.8, 2.1, "**bļin"), w("vannā", 2.2, 2.7), w("tagad", 4.0, 4.4), w("un", 6.0, 6.2), w("tur", 6.25, 6.5)];
  const out = tightenByWords([{ clip: 0, start: 0.5, end: 7 }], () => words);
  it("no kept piece is shorter than 0.8 s and pieces never overlap", () => {
    expect(out.length).toBeGreaterThan(0);
    for (const p of out) expect(p.end - p.start).toBeGreaterThanOrEqual(0.8 - 1e-6);
    for (let i = 1; i < out.length; i++) expect(out[i].start).toBeGreaterThanOrEqual(out[i - 1].end);
  });
  it("the swear word is cut whole — nothing grows back into it", () => {
    expect(out.some((p) => p.start < 2.08 && p.end > 1.82)).toBe(false);
  });
  it("long pauses are cut, short ones are not", () => {
    expect(out.some((p) => p.start < 3.3 && p.end > 3.3)).toBe(false); // 1.3 s pause
    expect(out.some((p) => p.start <= 1.3 && p.end >= 1.35)).toBe(true); // 0.05 s pause between two words stays
  });
  it("a short run walled in by swear words is dropped, not kept as a shred", () => {
    const ws = [w("один", 1, 1.6), w("бля", 1.7, 1.9), w("да", 2.0, 2.2), w("бля", 2.3, 2.5), w("два", 2.6, 3.4)];
    const parts = tightenByWords([{ clip: 0, start: 0.8, end: 3.6 }], () => ws);
    for (const p of parts) expect(p.end - p.start).toBeGreaterThanOrEqual(0.8 - 1e-6);
    expect(parts.some((p) => p.start < 2.1 && p.end > 2.1)).toBe(false);
    expect(parts.some((p) => p.start < 1.8 && p.end > 1.8)).toBe(false);
  });
});

describe("caption timing after the cuts", () => {
  const clipWords: Word[] = [W(0, "Šodien", 1.0, 1.4), W(1, "rādīsim", 1.45, 1.9), W(2, "aizkarus", 1.95, 2.5), W(3, "kas", 4.0, 4.2), W(4, "der", 4.25, 4.5), W(5, "visur", 4.55, 5.1)];
  const segs = tightenByWords([{ clip: 0, start: 0.8, end: 5.3 }], () => clipWords);
  const out = wordsOnOutput(segs, [clipWords]);
  it("every word keeps its exact time inside its piece (captions say the word when it is said)", () => {
    expect(out.map((x) => x.text)).toEqual(clipWords.map((x) => x.text));
    let offset = 0;
    const where = segs.map((s) => { const o = offset; offset += s.end - s.start; return { ...s, o }; });
    for (const [i, ow] of out.entries()) {
      const src = clipWords[i];
      const seg = where.find((s) => src.start >= s.start && src.start < s.end)!;
      expect(ow.start).toBeCloseTo(seg.o + src.start - seg.start, 3);
      expect(ow.end).toBeCloseTo(seg.o + Math.min(src.end, seg.end) - seg.start, 3);
    }
  });
  it("the last word of a piece is not lost when its end runs a little past the cut", () => {
    const words = [W(0, "a", 1, 1.4), W(1, "beigas", 1.5, 2.3)];
    expect(wordsOnOutput([{ clip: 0, start: 0.9, end: 2.2 }], [words]).map((x) => x.text)).toEqual(["a", "beigas"]);
  });
  it("word ends fit the sound: a word no longer runs on into the pause", () => {
    const heard = [{ text: "labdien", start: 1.0, end: 2.0 }, { text: "visiem", start: 2.0, end: 3.0 }];
    const fitted = fitWordsToSound(heard, [{ start: 0.95, end: 1.5 }, { start: 2.1, end: 2.6 }]);
    expect(fitted[0].end).toBeLessThanOrEqual(1.56);
    expect(fitted[1].start).toBeCloseTo(2.1, 2); // the start sat in silence: moved onto the speech
    expect(fitted[1].end).toBeLessThanOrEqual(2.66);
  });
  it("pieces are snapped to word-exact phrases, never inside a word", () => {
    const phrases = phrasesFromWords(clipWords);
    const snapped = snapToPhrases({ clip: 0, start: 1.7, end: 4.3 }, phrases, 10);
    expect(snapped.start).toBeLessThanOrEqual(1.0);
    expect(snapped.end).toBeGreaterThanOrEqual(5.1);
  });
});

describe("swear words", () => {
  it("dictionary roots and recogniser-censored words", () => {
    for (const x of ["бля", "нахер", "пиздец", "б***", "f**k", "похер"]) expect(isProfane(x)).toBe(true);
    for (const x of ["судак", "херсон", "sūdzība", "блинчик"]) expect(isProfane(x)).toBe(false);
  });
  it("the corrected text goes on the heard timings (SA alignScript, a split word keeps both pieces) and the swear words the AI named are marked", () => {
    const heard: Word[] = [W(0, "aiz", 1, 1.2), W(1, "kari", 1.2, 1.6), W(2, "ir", 1.7, 1.8), W(3, "sūdīgi", 1.9, 2.4)];
    const out = correctedWords(heard, "aizkari ir sūdīgi", ["sūdīgi"]);
    expect(out.map((x) => x.text)).toEqual(["aizkari", "ir", "sūdīgi"]);
    expect(out[0].start).toBeCloseTo(1, 3);
    expect(isBadWord(out[2])).toBe(true);
    // an implausible answer keeps the heard words
    expect(correctedWords(heard, "x", []).length).toBe(4);
  });
});

describe("prompts carry the owner's rules and SA's memory", () => {
  it("the plan system prompt (V3): memory, the owner's standing rules, the brand", () => {
    const sys = montageSystem(video, brand, null, PLAN_VERSION_V3);
    for (const r of MONTAGE_OWNER_RULES) expect(sys).toContain(r);
    expect(sys).toContain("# MONTAGE MEMORY v2");
    expect(sys).toContain("## 5. The 18 genres");
    expect(sys).toContain("kind punch");
    expect(sys).toContain('<brand name="HomeStory">');
    expect(sys).not.toMatch(/Social Assist|Claude/u);
    expect(montageSystem(video, brand, null, PLAN_VERSION_V2)).toContain("# MONTAGE MEMORY v1");
  });
  it("V2/V3 owner rules are built on the panel's V1 text", () => {
    for (const r of MONTAGE_OWNER_RULES) { expect(ownerRulesV2(video)).toContain(r); expect(ownerRulesV3(video)).toContain(r); }
    expect(ownerRulesV3(video)).toContain("Резкий зум (punch)");
  });
  it("the piece picker of «Ролик из материалов» gets the same owner rules and the craft part of the memory", () => {
    const sys = pickSystem("lv");
    for (const r of MONTAGE_OWNER_RULES) expect(sys).toContain(r);
    expect(sys).toContain("## 3. The ten hook patterns");
    expect(sys).toContain("## 4. Editing norms");
    expect(sys).not.toContain("## 1. The render contract");
  });
  it("the memory is SA's text with the panel swaps only", () => {
    expect(PANEL_MEMORY_V1).not.toContain("Social Assist");
    expect(PANEL_MEMORY_V1).toContain("never write a limit about music");
    expect(PANEL_MEMORY_V1).toContain("The owner's rules block that follows this memory wins");
    expect(PANEL_MEMORY_V2).toContain("## 9. Punch zooms");
    expect(MONTAGE_MEMORY_V1).toContain("editing brain of Social Assist"); // the SA original is kept as is above the swaps
    expect(memoryCraft()).toContain("## 7. Twelve anti-patterns");
  });
  it("a new plan is V3 unless the operator says otherwise", () => {
    expect(newPlanVersion({} as NodeJS.ProcessEnv)).toBe(PLAN_VERSION_V2);
    expect(newPlanVersion({ MONTAGE_PLAN_VERSION: "v3" } as unknown as NodeJS.ProcessEnv)).toBe(PLAN_VERSION_V3);
    expect(newPlanVersion({ MONTAGE_PLAN_VERSION: "v1" } as unknown as NodeJS.ProcessEnv)).toBe(PLAN_VERSION_V1);
  });
});

describe("plan V2/V3 in the editor", () => {
  const base = (): MontageProject => ({
    duration: 30, words: [W(0, "viens", 1, 1.5), W(1, "divi", 1.6, 2.0), W(2, "trīs", 5, 5.4)], cards: [], overlays: [], zooms: [], captionOff: [], cuts: [],
    style: { looks: { word: {}, phrase: {}, karaoke: {}, block: {} }, defaultLook: "phrase", group: { kind: "phrase", maxWords: 4, maxChars: 26 } },
  } as unknown as MontageProject);
  const raw = (genre: string) => ({
    genre, summary: "s", beats: [{ kind: "hook", startSec: 0, endSec: 1.5, pattern: "question", burnedIn: false }],
    cuts: [{ startSec: 2.1, endSec: 4.9, reason: "pauze" }, { startSec: 5.45, endSec: 5.9, reason: "x" }],
    captions: { top: 1200, uppercase: true, accentWords: ["divi"], fontSize: 70, hiddenRanges: [], look: "word", group: "word" },
    animations: [], zooms: [{ startSec: 1, endSec: 2, scale: 1.3, kind: "punch", focusX: 0.5, focusY: 0.4 }, { startSec: 10, endSec: 12, scale: 1.04, kind: "push" }],
    keepPauses: [], limits: ["Paātrinājums nav pieejams"],
  });
  it("punch zooms only for the punch genres, clamped to 1.15; pushes stay", () => {
    const talking = enforcePunch(fromRawPlanV3(raw("talking_head") as never, 30), 30);
    expect(talking.zooms?.find((z) => z.snap)?.scale).toBeLessThanOrEqual(1.15);
    const asmr = enforcePunch(fromRawPlanV3(raw("process_asmr") as never, 30), 30);
    expect(asmr.zooms?.some((z) => z.snap)).toBe(false);
    expect(asmr.zooms?.some((z) => !z.snap && z.scale <= 1.05)).toBe(true);
  });
  it("the project takes the plan's zooms, caption look and grouping; cuts leave no piece under 0.8 s", () => {
    const plan = enforcePunch(fromRawPlanV3(raw("talking_head") as never, 30), 30);
    const p = projectFromClaude(base(), plan);
    expect(p.zooms.length).toBe(2);
    expect(p.style.defaultLook).toBe("word");
    expect(p.style.group).toEqual({ kind: "word" });
    const map = buildTimeMap(30, p.cuts ?? []);
    for (const k of map.kept) expect(k.sourceEnd - k.sourceStart).toBeGreaterThanOrEqual(0.8 - 1e-6);
    expect(p.words.find((x) => x.text === "divi")?.emphasis).toBe(true);
  });
  it("withoutShreds joins cuts around a short kept piece and never cuts the whole video", () => {
    const cuts = withoutShreds([{ start: 0.2, end: 3 }, { start: 3.4, end: 6 }, { start: 9.6, end: 9.9 }], 10);
    const map = buildTimeMap(10, cuts);
    for (const k of map.kept) expect(k.sourceEnd - k.sourceStart).toBeGreaterThanOrEqual(0.8 - 1e-6);
    expect(withoutShreds([{ start: 0, end: 10 }], 10)).toEqual([]);
  });
  it("genre rules keep the pauses of a story and report a plan without visual events", () => {
    const plan: ClaudeMontagePlan = { ...fromRawPlanV3({ ...raw("story"), zooms: [], cuts: [{ startSec: 2.0, endSec: 4.9, reason: "" }] } as never, 30) };
    const ruled = applyGenreRules(plan, [{ w: "a", s: 1, e: 2 }, { w: "b", s: 5, e: 5.4 }], 30);
    expect(ruled.cuts[0].startSec).toBeGreaterThanOrEqual(2.6 - 1e-6); // up to 0.6 s after the word stays
    expect(ruled.captions.uppercase).toBe(false);
    expect(genreProblems({ ...ruled, cuts: [], animations: [] }, { duration: 30 }).some((i) => i.name === "Жанр: темп")).toBe(true);
  });
});

describe("re-timing in the editor (SA alignScript)", () => {
  it("keeps the project's text and takes the new times", () => {
    const heard = [W(0, "aiz", 1.02, 1.3), W(1, "kari", 1.3, 1.6), W(2, "ir", 1.7, 1.8)];
    const current = [W(0, "aizkari", 0.9, 1.7), W(1, "ir", 1.8, 2.2)];
    const r = retimeWords(heard, current, "lv");
    expect(r.aligned).toBe(true);
    expect(r.words.map((x) => x.text)).toEqual(["aizkari", "ir"]);
    expect(r.words[1].start).toBeCloseTo(1.7, 3);
  });
  it("captions in another language than the speech are not touched by the speech's recognition", () => {
    const r = retimeWords([W(0, "привет", 1, 1.4)], [W(0, "sveiki", 1, 1.4)], "ru");
    expect(r.aligned).toBe(false);
  });
});
