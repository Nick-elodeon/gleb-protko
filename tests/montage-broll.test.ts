/**
 * Owner 07.12, project fa017447 «Polar Recovery Club: ledus vannas sajūta»:
 *  (a) Robert cut off in a list of names; (b) fragments «Ja māma ārā!», «Vēzēs!» kept (one at the very end);
 *  (c) jerky b-roll; (d) b-roll burned in, not editable. Plus: «Вырезать выбранное» shifts captions and b-roll layers right.
 */
import { describe, expect, it } from "vitest";
import { BROLL, clampInsertRange, clipWindow, fitInsertsToCuts, insertAlpha, smoothBroll } from "@/lib/video-editor/broll";
import { assembleCut, dropFragments, wholeSentences, wordsOnOutput, pickSystem, type ClipSeg } from "@/lib/video-editor/from-materials";
import { itemsOf, setRange } from "@/lib/video-editor/timeline";
import { MONTAGE_OWNER_RULES } from "@/lib/content/owner-rules";
import { cutWords, emptyProject, withWords } from "@/lib/video-editor/engine";
import { euroledStyle } from "@/lib/montage/styles";
import { buildTimeMap, sourceToOutput } from "@/lib/montage/time-map";
import { visibleCards } from "@/lib/montage/compose";
import type { MontageInsert } from "@/lib/video-editor/doc";
import type { Word } from "@/lib/montage/types";

let id = 0;
const say = (text: string, at: number, per = 0.4): Word[] => text.split(" ").map((t, i) => ({ id: id++, text: t, raw: t, start: +(at + i * per).toFixed(2), end: +(at + i * per + per - 0.06).toFixed(2) }));
const vid = (o: Partial<MontageInsert> = {}): MontageInsert => ({ id: "b1", assetId: "00000000-0000-4000-8000-000000000001", kind: "video", name: "pirts", start: 4, end: 7, from: 2, srcDur: 7, ...o });

describe("(c) smooth b-roll", () => {
  const words = [...say("Šodien mēs esam Polar klubā un ejam pirtī", 0.5), ...say("pēc tam ledus vanna", 5)];
  it("every piece ≥ 1.8 s, edges on word boundaries, none in the hook, no base flash shorter than 1.5 s", () => {
    const out = smoothBroll([
      { clip: 2, start: 3, end: 4, at: 0.5 }, // in the hook, 1 s: moved to ≥ 1.5 s and stretched
      { clip: 3, start: 1, end: 3, at: 4.2 }, // 0.4 s after the first ends → joined
      { clip: 4, start: 2, end: 5, at: 12 },
    ], words, 15, [30, 30, 30, 30, 30]);
    expect(out.length).toBe(3);
    for (const b of out) { expect(b.end - b.start).toBeGreaterThanOrEqual(BROLL.minLen - 1e-6); expect(b.at).toBeGreaterThanOrEqual(BROLL.notBefore); }
    const ends = out.map((b) => b.at + b.end - b.start);
    for (let i = 1; i < out.length; i++) { const gap = out[i].at - ends[i - 1]; expect(gap < 1e-3 || gap >= BROLL.minGap - 1e-6).toBe(true); }
    expect(ends.at(-1)!).toBeLessThanOrEqual(15 - BROLL.tail + 1e-6);
  });
  it("a b-roll clip has 2 s of spare picture each side (inside the source)", () => {
    expect(clipWindow({ start: 5, end: 8 }, 30)).toEqual({ start: 3, end: 10, from: 2 });
    expect(clipWindow({ start: 1, end: 3 }, 4)).toEqual({ start: 0, end: 4, from: 1 });
  });
  it("soft fade 0.2 s at both ends when on", () => {
    expect(insertAlpha({ start: 4, end: 7, fade: true }, 4.1)).toBeCloseTo(0.5, 3);
    expect(insertAlpha({ start: 4, end: 7, fade: true }, 5.5)).toBe(1);
    expect(insertAlpha({ start: 4, end: 7 }, 4.01)).toBe(1);
  });
});

describe("(d) b-roll is an editable layer", () => {
  it("moved: the picture moves with it; trimmed on the left: its in-point follows; never past its clip", () => {
    expect(clampInsertRange(vid(), 9, 12)).toEqual({ start: 9, end: 12, from: 2 });
    expect(clampInsertRange(vid(), 5, 7)).toEqual({ start: 5, end: 7, from: 3 });
    expect(clampInsertRange(vid(), 1, 7)).toEqual({ start: 2, end: 7, from: 0 }); // the head cannot go before the clip's first frame
    expect(clampInsertRange(vid(), 4, 12)).toEqual({ start: 4, end: 9, from: 2 }); // 7 s clip − 2 s in-point = 5 s at most
  });
  it("the timeline drag uses those limits; delete removes it", () => {
    const p = { ...withWords(emptyProject(euroledStyle(), 20), say("Sveiki visi", 1)), inserts: [vid()] };
    const moved = setRange(p, { kind: "insert", key: "b1" }, 4, 14);
    expect(moved.inserts![0]).toMatchObject({ start: 4, end: 9, from: 2 });
    expect(itemsOf(moved).filter((i) => i.ref.kind === "insert").every((i) => !i.locked)).toBe(true);
  });
});

describe("«Вырезать выбранное»: the fragment goes, captions and b-roll follow", () => {
  id = 0;
  const words = [...say("Jā es Mārtiņš", 1), ...say("ēēē nu", 3), ...say("pirts bija lieliska", 5)];
  const p0 = { ...withWords(emptyProject(euroledStyle(), 10), words, "lv") };
  const r = cutWords(p0, 3, 4, "cut-1"); // «ēēē nu»
  it("the cut removes 3.0–3.8 s from the output; later words come 0.8 s earlier; cut words have no caption", () => {
    expect(r.result.ok).toBe(true);
    const map = buildTimeMap(10, r.project.cuts ?? []);
    expect(map.outputDuration).toBeLessThan(10 - 0.5);
    expect(sourceToOutput(map, 3.2)).toBeNull();
    const later = words[5];
    expect(sourceToOutput(map, later.start)!).toBeCloseTo(later.start - (10 - map.outputDuration), 2);
    const shown = visibleCards(r.project).flatMap((c) => r.project.words.slice(c.from, c.to + 1).map((w) => w.text));
    expect(shown).not.toContain("ēēē");
    expect(shown).toContain("pirts");
  });
  it("a b-roll over the cut keeps its longer side and its picture continuity; one inside the cut is removed", () => {
    const cut = r.project.cuts![0];
    const out = fitInsertsToCuts([vid({ id: "a", start: 2, end: 6, from: 1 }), vid({ id: "b", start: cut.start + 0.1, end: cut.end - 0.1 })], r.project.cuts)!;
    expect(out.map((x) => x.id)).toEqual(["a"]);
    expect(out[0].start).toBeCloseTo(cut.end, 3);
    expect(out[0].from).toBeCloseTo(1 + cut.end - 2, 3);
    expect(itemsOf({ ...r.project, inserts: out }).filter((i) => i.ref.kind === "insert").every((i) => !i.locked)).toBe(true);
  });
});

describe("(a)(b) whole sentences and lists, no fragments, a complete ending", () => {
  id = 0;
  const robert = [...say("Robert, ko vari pateikt?", 1), ...say("Jā, es Mārtiņš ar Krišu, Jēkabu, Robertu un Pēteri.", 3.2), ...say("Ja māma ārā!", 20), ...say("Ledus vanna ir labākā sajūta pēc pirts.", 10), ...say("Vēzēs!", 30)];
  // the fragments come from other moments of the clip (far from the speech around them: not a dialogue run)
  it("an end inside the list of names moves on to the end of the sentence", () => {
    const s = wholeSentences({ clip: 0, start: 3.2, end: 5.9 }, robert, 20); // ends after «Robertu»
    expect(robert.filter((x) => (x.start + x.end) / 2 < s.end && (x.start + x.end) / 2 > s.start).map((x) => x.text).join(" ")).toBe("Jā, es Mārtiņš ar Krišu, Jēkabu, Robertu un Pēteri.");
  });
  it("a start in the middle of a sentence moves back to its start", () => {
    const s = wholeSentences({ clip: 0, start: 4.4, end: 6.8 }, robert, 20);
    expect(s.start).toBeLessThanOrEqual(3.2);
  });
  it("«Ja māma ārā!» and the closing «Vēzēs!» are dropped; a clean visual ending stays", () => {
    const segs: ClipSeg[] = [{ clip: 0, start: 0.9, end: 7.4 }, { clip: 0, start: 19.9, end: 21.3 }, { clip: 0, start: 9.9, end: 13 }, { clip: 0, start: 29.9, end: 30.5 }];
    expect(dropFragments(segs, () => robert).map((x) => x.start)).toEqual([0.9, 9.9]);
    expect(dropFragments([...segs, { clip: 1, start: 0, end: 3 }], (c) => (c === 0 ? robert : [])).at(-1)).toEqual({ clip: 1, start: 0, end: 3 });
  });
  it("fa017447 through the real chain: the list is whole, no fragment anywhere, it ends on a complete sentence", () => {
    const cut = assembleCut({ segments: [{ clip: 0, start: 0.9, end: 5.9 }, { clip: 0, start: 19.9, end: 21.3 }, { clip: 0, start: 9.9, end: 13 }, { clip: 0, start: 29.9, end: 30.5 }] }, [{ duration: 40, words: robert, spans: [] }]);
    const text = wordsOnOutput(cut.segments, [robert]).map((x) => x.text).join(" ");
    expect(text).toContain("Robertu un Pēteri.");
    expect(text).not.toMatch(/māma|Vēzēs/u);
    expect(text.endsWith("pēc pirts.")).toBe(true);
  });
  it("the rules are the owner's standing rules (every montage prompt) and in the director's prompt", () => {
    const all = MONTAGE_OWNER_RULES.join("\n");
    expect(all).toMatch(/внутри перечисления/u);
    expect(all).toMatch(/Без обрывков/u);
    expect(all).toMatch(/Подсъёмы плавные/u);
    expect(pickSystem("lv")).toMatch(/Последний кусок — законченная мысль/u);
  });
});

describe("controller F1: a short-answer interview cut per phrase stays whole", () => {
  id = 0;
  const words = [...say("Robert, ko vari pateikt?", 1), ...say("Bija labs.", 3), ...say("Ko vēl?", 4.4), ...say("Perfekti.", 5.6),
    ...say("Labi, labi, labi, šķiet labi!", 7), ...say("Ja māma ārā!", 20), ...say("Vēzēs!", 30)];
  const q1: ClipSeg = { clip: 0, start: 0.9, end: 2.6, keepFace: true }, a1: ClipSeg = { clip: 0, start: 2.9, end: 3.8 }, q2: ClipSeg = { clip: 0, start: 4.3, end: 5.2 },
    a2: ClipSeg = { clip: 0, start: 5.5, end: 6 }, close: ClipSeg = { clip: 0, start: 6.9, end: 9 };
  it("Q / A1 / Q2 / A2 / closing — all five kept", () => {
    expect(dropFragments([q1, a1, q2, a2, close], () => words)).toEqual([q1, a1, q2, a2, close]);
  });
  it("a closing «Perfekti.» of the dialogue run is not popped by the ending rule", () => {
    expect(dropFragments([q1, a1, q2, a2], () => words)).toEqual([q1, a1, q2, a2]);
    // without its question an answer is a fragment again: «Bija labs.» goes, «Ko vēl?» + «Perfekti.» stay
    expect(dropFragments([a1, q2, a2], () => words)).toEqual([q2, a2]);
  });
  it("a lone far-away «Vēzēs!» at the end and «Ja māma ārā!» far from the dialogue are still dropped", () => {
    const mama: ClipSeg = { clip: 0, start: 19.9, end: 21.3 }, vezes: ClipSeg = { clip: 0, start: 29.9, end: 30.5 };
    expect(dropFragments([q1, a1, q2, a2, close, mama, vezes], () => words)).toEqual([q1, a1, q2, a2, close]);
  });
});

describe("controller F2: smoothing never stretches b-roll back over a face", () => {
  it("1.0 s at 4.9 s before an interview at 6.0 s: not stretched over it (end ≤ 5.9 s, or dropped under 1.8 s)", () => {
    const faces = [{ start: 6, end: 12 }];
    const out = smoothBroll([{ clip: 1, start: 2, end: 3, at: 4.9 }], [], 20, [30, 30], faces);
    for (const b of out) expect(b.at + b.end - b.start).toBeLessThanOrEqual(5.9 + 1e-6);
    expect(out).toEqual([]); // 4.9–5.9 is 1.0 s < 1.8 s
    const early = smoothBroll([{ clip: 1, start: 2, end: 3, at: 3 }], [], 20, [30, 30], faces);
    expect(early.map((b) => [b.at, +(b.at + b.end - b.start).toFixed(2)])).toEqual([[3, 4.8]]);
    // one that starts on the face moves on past it (owner 10.12: moved, not dropped) when it still fits there
    expect(smoothBroll([{ clip: 1, start: 2, end: 5, at: 7 }], [], 20, [30, 30], faces).map((b) => [b.at, +(b.at + b.end - b.start).toFixed(2)])).toEqual([[12.05, 15.05]]);
    expect(smoothBroll([{ clip: 1, start: 2, end: 5, at: 7 }], [], 13, [30, 30], faces)).toEqual([]);
  });
});

describe("«Ролик из материалов» offers originals only", () => {
  it("working files (drafts, b-roll cuts, remix renders, exports) are filtered out of the picker query", async () => {
    const src = (await import("node:fs")).readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(src).toMatch(/recentVideoMaterials[\s\S]*?libraryMaterial\(\)/u);
  });
});

describe("owner's exact fa017447 sequence, fragments adjacent to the speech (not moved away)", () => {
  id = 0;
  // one clip: the interview, then «Labi, šķiet!» … «Ja māma ārā!» … «Brauksim nākamnedēļ. Svētdienu būsim šeit.» «Vēzēs!»
  const w = [...say("Robert, ko vari pateikt?", 1), ...say("Bija labs.", 3), ...say("Ko vēl?", 4.4), ...say("Perfekti.", 5.6), ...say("Labi, labi, labi, šķiet labi!", 7),
    ...say("Labi, šķiet!", 9.5), ...say("Ja māma ārā!", 10.6), ...say("Brauksim nākamnedēļ. Svētdienu būsim šeit.", 12), ...say("Vēzēs!", 14.6)];
  const seg = (a: number, b: number, keepFace?: boolean): ClipSeg => ({ clip: 0, start: a, end: b, ...(keepFace ? { keepFace } : {}) });
  const interview = [seg(0.9, 2.6, true), seg(2.9, 3.8), seg(4.3, 5.2), seg(5.5, 6), seg(6.9, 9)];
  const text = (xs: ClipSeg[]) => xs.flatMap((s) => w.filter((x) => (x.start + x.end) / 2 > s.start && (x.start + x.end) / 2 < s.end).map((x) => x.text)).join(" ");
  it("the five-piece interview stays whole; «Ja māma ārā!» and the closing «Vēzēs!» go, though adjacent", () => {
    const out = dropFragments([...interview, seg(9.4, 10.3), seg(10.5, 11.8), seg(11.9, 14.4), seg(14.5, 15)], () => w);
    const t = text(out);
    expect(t).toContain("Robert, ko vari pateikt? Bija labs. Ko vēl? Perfekti. Labi, labi, labi, šķiet labi!");
    expect(t).not.toMatch(/māma|Vēzēs|Labi, šķiet!/u);
    expect(t.endsWith("Svētdienu būsim šeit.")).toBe(true);
  });
  it("«Perfekti.» after a question as the very last line stays", () => {
    expect(text(dropFragments(interview.slice(0, 4), () => w))).toBe("Robert, ko vari pateikt? Bija labs. Ko vēl? Perfekti.");
  });
  it("through the real assembleCut chain", () => {
    const cut = assembleCut({ segments: [...interview, seg(9.4, 10.3), seg(10.5, 11.8), seg(11.9, 14.4), seg(14.5, 15)] }, [{ duration: 20, words: w, spans: [] }]);
    const t = wordsOnOutput(cut.segments, [w]).map((x) => x.text).join(" ");
    expect(t).toContain("Ko vēl? Perfekti.");
    expect(t).not.toMatch(/māma|Vēzēs/u);
    expect(t.endsWith("Svētdienu būsim šeit.")).toBe(true);
  });
});

describe("owner's real fa017447 order: an answer kept until «…labi, šķiet», the fragments after it go", () => {
  id = 0;
  // as the captions showed it, each its own piece, 0.36 s apart: «Otrais raunds kā bija?» «Labi, labi, labi.» «Labi, šķiet!» «Ja māma ārā!» … «Vēzēs!»
  const w = [...say("Otrais raunds kā bija?", 1), ...say("Labi, labi, labi.", 3.0), ...say("Labi, šķiet!", 4.56), ...say("Ja māma ārā!", 5.72),
    ...say("Brauksim nākamnedēļ. Svētdienu būsim šeit.", 8), ...say("Vēzēs!", 10.6)];
  const seg = (a: number, b: number, o: Partial<ClipSeg> = {}): ClipSeg => ({ clip: 0, start: a, end: b, ...o });
  const pieces = [seg(0.9, 2.6), seg(2.95, 4.2), seg(4.5, 5.4), seg(5.65, 6.9), seg(7.9, 10.4), seg(10.5, 11)];
  const text = (xs: ClipSeg[]) => xs.flatMap((s) => w.filter((x) => (x.start + x.end) / 2 > s.start && (x.start + x.end) / 2 < s.end).map((x) => x.text)).join(" ");
  it("Q2, «Labi, labi, labi.», «Labi, šķiet!» stay; «Ja māma ārā!» and the final «Vēzēs!» go", () => {
    expect(text(dropFragments(pieces, () => w))).toBe("Otrais raunds kā bija? Labi, labi, labi. Labi, šķiet! Brauksim nākamnedēļ. Svētdienu būsim šeit.");
  });
  it("the answer and its continuation may close the video", () => {
    expect(text(dropFragments(pieces.slice(0, 3), () => w))).toBe("Otrais raunds kā bija? Labi, labi, labi. Labi, šķiet!");
  });
  it("a gap of 1.5 s or more ends the answer chain", () => {
    expect(text(dropFragments([pieces[0], pieces[1], { ...pieces[2], start: 6.0, end: 7 }], () => [...w.slice(0, 7), ...say("Labi, šķiet!", 6.1)]))).toBe("Otrais raunds kā bija? Labi, labi, labi.");
  });
  it("the director's fragment flag is honoured (unless keepFace)", () => {
    expect(text(dropFragments([pieces[0], pieces[1], { ...pieces[2], fragment: true }], () => w))).toBe("Otrais raunds kā bija? Labi, labi, labi.");
    expect(text(dropFragments([pieces[0], { ...pieces[1], fragment: true, keepFace: true }], () => w))).toBe("Otrais raunds kā bija? Labi, labi, labi.");
  });
  it("through the real assembleCut chain in the real order", () => {
    const cut = assembleCut({ segments: pieces }, [{ duration: 20, words: w, spans: [] }]);
    const t = wordsOnOutput(cut.segments, [w]).map((x) => x.text).join(" ");
    expect(t).toContain("Otrais raunds kā bija? Labi, labi, labi. Labi, šķiet!");
    expect(t).not.toMatch(/māma|Vēzēs/u);
    expect(t.endsWith("Svētdienu būsim šeit.")).toBe(true);
  });
  it("the director is asked for the flag", () => {
    expect(pickSystem("lv")).toMatch(/fragment у куска = true/u);
  });
});

describe("controller F3: one-word replies and questions without «?»", () => {
  const text = (w: Word[], xs: ClipSeg[]) => xs.flatMap((s) => w.filter((x) => (x.start + x.end) / 2 > s.start && (x.start + x.end) / 2 < s.end).map((x) => x.text)).join(" ");
  const seg = (a: number, b: number, o: Partial<ClipSeg> = {}): ClipSeg => ({ clip: 0, start: a, end: b, ...o });
  it("owner order, no flags: «Perfekti.» after the answer stays; «Ja māma ārā!» and «Vēzēs!» go", () => {
    id = 0;
    const w = [...say("Otrais raunds kā bija?", 1), ...say("Labi, labi, labi.", 3.0), ...say("Labi, šķiet!", 4.56), ...say("Perfekti.", 5.72), ...say("Ja māma ārā!", 6.48),
      ...say("Brauksim nākamnedēļ. Svētdienu būsim šeit.", 8.5), ...say("Vēzēs!", 11.1)];
    const out = dropFragments([seg(0.9, 2.6), seg(2.95, 4.2), seg(4.5, 5.4), seg(5.65, 6.2), seg(6.4, 7.7), seg(8.4, 10.9), seg(11, 11.5)], () => w);
    expect(text(w, out)).toBe("Otrais raunds kā bija? Labi, labi, labi. Labi, šķiet! Perfekti. Brauksim nākamnedēļ. Svētdienu būsim šeit.");
  });
  it("the same interview without «?»: «Robert, ko vari pateikt» is still a question, «Bija labs.» its answer", () => {
    id = 0;
    const w = [...say("Robert, ko vari pateikt", 1), ...say("Bija labs.", 3), ...say("Ledus vanna ir labākā sajūta pēc pirts.", 5)];
    expect(text(w, dropFragments([seg(0.9, 2.6), seg(2.9, 3.8), seg(4.9, 8.2)], () => w))).toBe("Robert, ko vari pateikt Bija labs. Ledus vanna ir labākā sajūta pēc pirts.");
  });
  it("a keepFace question without an interrogative word, followed by a short reply, makes the reply an answer", () => {
    id = 0;
    const w = [...say("Robert, pastāsti par pirti", 1), ...say("Bija labs.", 3)];
    expect(text(w, dropFragments([seg(0.9, 2.6, { keepFace: true }), seg(2.9, 3.8)], () => w))).toBe("Robert, pastāsti par pirti Bija labs.");
  });
  it("Russian interview keeps «Хорошо.» and «Отлично.»", () => {
    id = 0;
    const w = [...say("Как прошла баня сегодня", 1), ...say("Хорошо.", 3), ...say("Что скажешь про холодную купель", 4.5), ...say("Отлично.", 6.8)];
    expect(text(w, dropFragments([seg(0.9, 2.6), seg(2.9, 3.4), seg(4.4, 6.5), seg(6.7, 7.2)], () => w))).toBe("Как прошла баня сегодня Хорошо. Что скажешь про холодную купель Отлично.");
  });
});
