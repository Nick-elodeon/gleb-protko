/**
 * Montage end to end (office 07.12, «досконально»): the root causes found on the Polar run, each pinned by a test.
 * Pure parts only; the browser parts (WebGPU Whisper) are in montage-asr-batch.test.ts with the vendor mocked.
 */
import { describe, expect, it, vi } from "vitest";
import { brollOffFaces, correctedWords, eachLimit, faceRangesOnOutput, pickSystem, type ClipSeg } from "@/lib/video-editor/from-materials";
import { translationProblem } from "@/lib/video-editor/translate-captions";
import { languageProblems, plaqueLanguageNote } from "@/lib/montage/claude/plan";
import { judgeInput } from "@/lib/video-editor/judge-input";
import { judgePrompt } from "@/lib/video-editor/montage-judge";
import { markAutoMontageStarted, pendingAutoMontage } from "@/lib/video-editor/auto-montage";
import { MontageDocSchema } from "@/lib/video-editor/doc";
import { cloudAudioAllowedFor } from "@/lib/video-editor/montage-asr";
import type { Word } from "@/lib/montage/types";

const w = (text: string, start: number, end: number, id = 0): Word => ({ id, text, raw: text, start, end });

describe("recognition correction keeps the corrected text even when the heard words are garbage (SA: no matched-share gate)", () => {
  // what the small model heard on the Polar clip (07.12) and what was said
  const heard = [w("Suizdarīšu,", 0.2, 0.8, 0), w("a", 0.85, 0.95, 1), w("cēlāk", 1.0, 1.5, 2), w("drauksim", 2.0, 2.5, 3), w("nakama", 2.55, 2.9, 4), w("de", 2.95, 3.2, 5)];
  const right = "Es izdarīšu, un pēc tam brauksim nākamnedēļ";
  it("the words are the corrected ones, in order, on the heard time span, never going back in time", () => {
    const out = correctedWords(heard, right, []);
    expect(out.map((x) => x.text).join(" ")).toBe(right);
    for (let i = 0; i < out.length; i++) {
      expect(out[i].start).toBeGreaterThanOrEqual(0.2 - 1e-6);
      expect(out[i].end).toBeLessThanOrEqual(3.2 + 1e-6);
      expect(out[i].end).toBeGreaterThan(out[i].start);
      if (i) expect(out[i].start).toBeGreaterThanOrEqual(out[i - 1].start);
    }
    expect(out.some((x) => /drauksim|nakama|Suizdarīšu/u.test(x.text))).toBe(false);
  });
  it("an implausible answer (truncated / invented) still leaves the heard words (SA plausibleText)", () => {
    expect(correctedWords(heard, "Jā", []).map((x) => x.text)).toEqual(heard.map((x) => x.text));
    expect(correctedWords(heard, Array(40).fill("vārds").join(" "), []).map((x) => x.text)).toEqual(heard.map((x) => x.text));
  });
});

describe("b-roll never covers the speaker where the director marked keepFace (interview kept whole and visible)", () => {
  // group shot 0–10 s (clip 0), interview «Robert, ko vari pateikt?» … 4–14 s of clip 1, then group shot again
  const chosen: ClipSeg[] = [{ clip: 0, start: 0, end: 10 }, { clip: 1, start: 4, end: 14, keepFace: true }, { clip: 0, start: 20, end: 26 }];
  const tight: ClipSeg[] = [{ clip: 0, start: 0, end: 9 }, { clip: 1, start: 4, end: 8 }, { clip: 1, start: 9, end: 14 }, { clip: 0, start: 20, end: 26 }];
  it("the interview lands on 9–18 s of the output after the pauses are cut", () => {
    expect(faceRangesOnOutput(chosen.filter((x) => x.keepFace), tight)).toEqual([{ start: 9, end: 13 }, { start: 13, end: 18 }]);
  });
  it("an insert inside the interview is dropped, one running into it is cut back, others stay", () => {
    const faces = faceRangesOnOutput(chosen.filter((x) => x.keepFace), tight);
    const out = brollOffFaces([
      { clip: 2, start: 0, end: 3, at: 3 }, // 3–6: free
      { clip: 2, start: 5, end: 9, at: 6.5 }, // 6.5–10.5: runs into the interview at 9 → 6.5–8.9
      { clip: 2, start: 10, end: 13, at: 11 }, // inside the interview → dropped
      { clip: 2, start: 20, end: 23, at: 19 }, // after → stays
    ], faces);
    expect(out.map((b) => [b.at, +(b.at + b.end - b.start).toFixed(2)])).toEqual([[3, 6], [6.5, 8.9], [19, 22]]);
  });
  it("the pick prompt asks for keepFace and the genre, and keeps the garbled-hook and base/b-roll rules", () => {
    const sys = pickSystem("lv");
    expect(sys).toContain("keepFace");
    expect(sys).toContain("genre — жанр");
    expect(sys).toMatch(/НЕ хук/u);
    expect(sys).toMatch(/Основа и подсъёмы/u);
  });
});

describe("no Russian words on a Latvian screen", () => {
  it("a translation with one Cyrillic word left is a failed answer", () => {
    const input = ["Mēs brauksim nākamnedēļ uz pirti", "Robert, ko vari pateikt?"];
    expect(translationProblem(input, ["Mēs brauksim nākamnedēļ uz баню", "Robert, ko vari pateikt?"], "lv")).toBe("language");
    expect(translationProblem(input, ["Mēs brauksim nākamnedēļ uz pirti", "Robert, ko vari pateikt?"], "lv")).toBeNull();
  });
  it("plaques in the wrong alphabet go back to the model as problems (props and JSX text)", () => {
    const plan = { animations: [
      { name: "a", props: { title: "Pirts rituāls", note: "#fff" }, code: "function C(){return <div>{item.props.title}</div>}" },
      { name: "b", props: { title: "Баня по-латышски" }, code: "" },
      { name: "c", props: {}, code: "function C(){return <div>Скидка 20%</div>}" },
    ] } as never;
    expect(languageProblems(plan, "lv").map((x) => x.name)).toEqual(["b", "c"]);
    expect(languageProblems(plan, undefined)).toEqual([]);
    expect(languageProblems({ animations: [{ name: "d", props: { t: "Pirts rituāls šodien" }, code: "" }] } as never, "ru").map((x) => x.name)).toEqual(["d"]);
  });
  it("the plan is told the language of the screen, apart from the language of the request", () => {
    expect(plaqueLanguageNote("lv")).toMatch(/латышском/u);
    expect(plaqueLanguageNote("lv")).toMatch(/кириллицей/u);
    expect(plaqueLanguageNote(undefined)).toBe("");
  });
});

describe("the judge reads the video in its own language, after the cuts", () => {
  const words = [{ w: "Ēēē", s: 0, e: 0.4 }, { w: "Robert,", s: 1, e: 1.4 }, { w: "ko", s: 1.5, e: 1.7 }, { w: "vari", s: 1.8, e: 2 }, { w: "pateikt?", s: 2.1, e: 2.6 }, { w: "Šķiet", s: 3, e: 3.3 }, { w: "labi", s: 3.4, e: 3.7 }];
  it("Latvian words are judged as Latvian even when the panel speaks Russian; a cut opening is not the hook", () => {
    const j = judgeInput({ animations: [], cuts: [{ startSec: 0, endSec: 0.6, reason: "x" }] }, words, "ru");
    expect(j.language).toBe("lv");
    expect(j.hookText.startsWith("Robert, ko vari pateikt?")).toBe(true);
    expect(judgePrompt(j).text).toContain("Language of the texts: lv.");
  });
});

describe("«Ролик из материалов» hands its request and genre to the automatic montage on any link", () => {
  const am = { request: "Polar: visi kopā foajē, intervija ar Robertu", genre: "vlog" as const, frames: true, at: "2026-12-07T10:00:00.000Z" };
  it("the document accepts the pending montage", () => {
    expect(MontageDocSchema.shape.autoMontage.safeParse(am).success).toBe(true);
    expect(MontageDocSchema.shape.autoMontage.safeParse({ ...am, genre: "nonsense" }).success).toBe(false);
  });
  it("pending until this browser starts it; never when a plan is there or the person cannot edit", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(pendingAutoMontage({ autoMontage: am }, "p1", true, storage)).toEqual(am);
    expect(pendingAutoMontage({ autoMontage: am, claude: {} as never }, "p1", true, storage)).toBeNull();
    expect(pendingAutoMontage({ autoMontage: am }, "p1", false, storage)).toBeNull();
    markAutoMontageStarted("p1", am.at, storage);
    expect(pendingAutoMontage({ autoMontage: am }, "p1", true, storage)).toBeNull();
    // a NEW request on the same project runs again
    expect(pendingAutoMontage({ autoMontage: { ...am, at: "2026-12-08T10:00:00.000Z" } }, "p1", true, storage)).not.toBeNull();
  });
});

describe("Polar audio to a cloud model only by the owner's switch", () => {
  it("a browser consent no longer opens it; the switch does; HomeStory is unchanged", () => {
    expect(cloudAudioAllowedFor("polar", {} as NodeJS.ProcessEnv)).toBe(true); // owner 12.12: on by default
    expect(cloudAudioAllowedFor("polar", { MONTAGE_CLOUD_ASR_POLAR: "0" } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(cloudAudioAllowedFor("polar", { MONTAGE_CLOUD_ASR_POLAR: "1" } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(cloudAudioAllowedFor("homestory", {} as NodeJS.ProcessEnv)).toBe(true);
  });
});

describe("recognition fixes run several clips at once", () => {
  it("never more than the limit at a time, every clip done, the first failure thrown", async () => {
    let live = 0, peak = 0;
    const done: number[] = [];
    await eachLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); done.push(n); live--; });
    expect(peak).toBe(3);
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const fn = vi.fn(async (n: number) => { if (n === 2) throw new Error("no_credit"); });
    await expect(eachLimit([1, 2, 3], 2, fn)).rejects.toThrow("no_credit");
  });
});

describe("a Polar-like run end to end through the real timing chain (7 clips: group shot, interview, 5 b-roll clips)", async () => {
  const { assembleCut, wordsOnOutput } = await import("@/lib/video-editor/from-materials");
  let id = 0;
  const say = (text: string, at: number, per = 0.38) => text.split(" ").map((t, i) => w(t, +(at + i * per).toFixed(2), +(at + i * per + per - 0.06).toFixed(2), id++));
  // clip 0: everyone together in the foyer (base, voice); clip 1: the interview, with a 1 s thinking pause inside the answer
  const group = [...say("Sveiki visi, mēs esam Polar", 2), ...say("šodien sēžam foajē kopā", 6.8), ...say("pēc pirts ir labi, ūdens bija auksts un mēs smējāmies", 15), ...say("nāciet arī jūs uz Polar", 22)];
  const interview = [...say("Robert, ko vari pateikt?", 3), ...say("Pirts bija lieliska", 5.2), ...say("ūdens auksts", 7.9), ...say("labi, labi, labi, šķiet labi", 9.5)];
  const clips = [{ duration: 62, words: group, spans: [] }, { duration: 48, words: interview, spans: [] }, ...Array.from({ length: 5 }, () => ({ duration: 30, words: [] as Word[], spans: [] }))];
  const picks = {
    segments: [{ clip: 0, start: 2, end: 9 }, { clip: 1, start: 3, end: 11.4, keepFace: true, interview: true }, { clip: 0, start: 15, end: 19.5 }, { clip: 0, start: 22, end: 24 }],
    broll: [{ clip: 2, start: 4, end: 7, at: 2 }, { clip: 3, start: 1, end: 4, at: 9 }, { clip: 4, start: 5, end: 8, at: 13 }, { clip: 5, start: 2, end: 5, at: 17.5 }],
  };
  const cut = assembleCut(picks, clips);
  const out = wordsOnOutput(cut.segments, clips.map((c) => c.words));
  const text = out.map((x) => x.text).join(" ");

  it("the interview is whole and in order: «Robert, ko vari pateikt?» … «labi, labi, labi, šķiet labi»", () => {
    expect(text).toContain("Robert, ko vari pateikt? Pirts bija lieliska ūdens auksts labi, labi, labi, šķiet labi");
    expect(text.startsWith("Sveiki visi, mēs esam Polar šodien sēžam foajē kopā")).toBe(true);
    expect(text.endsWith("pēc pirts ir labi, ūdens bija auksts un mēs smējāmies nāciet arī jūs uz Polar")).toBe(true);
  });
  it("no b-roll over the interview; b-roll over the group shot stays", () => {
    // the interview (marked `interview`) is protected whole; the hook is protected too
    const face = [...cut.faces].sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
    expect(face.end - face.start).toBeGreaterThan(5);
    expect(cut.faces.length).toBeGreaterThan(0);
    for (const b of cut.broll) for (const f of cut.faces) expect(b.at + (b.end - b.start) <= f.start + 1e-6 || b.at >= f.end - 1e-6).toBe(true);
    expect(cut.broll.some((b) => b.at < face.start)).toBe(true);
  });
  it("numbers: 15–58 s long, pauses over 0.6 s gone, every caption word on the output timeline in order and as long as it was said", () => {
    expect(cut.seconds).toBeGreaterThanOrEqual(15);
    expect(cut.seconds).toBeLessThanOrEqual(58);
    expect(cut.seconds).toBeLessThan(cut.chosenSec - 1.5); // group pauses (0.9 s, …) and the interview's thinking pauses are cut
    for (let i = 1; i < out.length; i++) {
      expect(out[i].start).toBeGreaterThanOrEqual(out[i - 1].end - 1e-6);
      expect(out[i].start - out[i - 1].end).toBeLessThanOrEqual(0.6 + 0.25); // no hanging silence between captions
    }
    for (const x of out) expect(+(x.end - x.start).toFixed(2)).toBeCloseTo(0.32, 1);
    expect(out.at(-1)!.end).toBeLessThanOrEqual(cut.seconds + 1e-6);
  });
});

describe("the floor under the recognition correction (controller 07.12)", async () => {
  const { correctionFloor } = await import("@/lib/video-editor/from-materials");
  const heard = [w("Suizdarīšu,", 0.2, 0.8, 0), w("a", 0.85, 0.95, 1), w("cēlāk", 1.0, 1.5, 2), w("drauksim", 2.0, 2.5, 3), w("nakama", 2.55, 2.9, 4), w("de", 2.95, 3.2, 5)];
  it("the owner's case still passes: «drauksim nakama de» → «brauksim nākamnedēļ»", () => {
    const why = vi.fn();
    expect(correctedWords(heard, "Es izdarīšu, un pēc tam brauksim nākamnedēļ", [], why).map((x) => x.text).join(" ")).toContain("brauksim nākamnedēļ");
    expect(why).not.toHaveBeenCalled();
  });
  it("a translation (Russian for Latvian speech) is rejected: the heard words stay, the swear marks still come", () => {
    const why = vi.fn();
    const out = correctedWords(heard, "Я сделаю, а потом поедем на следующей неделе", ["drauksim"], why);
    expect(why).toHaveBeenCalledWith("translated");
    expect(out.map((x) => x.text)).toEqual(heard.map((x) => x.text));
    expect(out[3].raw).toBe("**drauksim");
  });
  it("an invented text of the same length and language is rejected", () => {
    const why = vi.fn();
    const out = correctedWords(heard, "Šodien laiks ir ļoti silts ārā", [], why);
    expect(why).toHaveBeenCalledWith("unrelated");
    expect(out.map((x) => x.text)).toEqual(heard.map((x) => x.text));
  });
  it("the floor itself: same speech passes, translation and unrelated do not", () => {
    expect(correctionFloor(heard, "Es izdarīšu, un pēc tam brauksim nākamnedēļ", 0.29)).toBeNull();
    expect(correctionFloor(heard, "I will do it and then we go next week", 0.29)).toBe("translated");
    expect(correctionFloor(heard, "Šodien laiks ir ļoti silts", 0.05)).toBe("unrelated");
  });
});

describe("the floor knows the language the owner set", () => {
  // Latvian speech heard as Cyrillic syllables (controller 07.12), «Язык речи» = lv, the correction is right Latvian
  const heard = ["сузда", "рышу", "брау", "ксим", "накама", "де"].map((t, i) => w(t, +(0.2 + i * 0.5).toFixed(2), +(0.6 + i * 0.5).toFixed(2), i));
  it("the real correctedWords call takes the Latvian text: no Cyrillic stays in the captions", () => {
    const why = vi.fn();
    const out = correctedWords(heard, "Es izdarīšu, brauksim nākamnedēļ", [], why, "lv");
    expect(why).not.toHaveBeenCalled();
    expect(out.map((x) => x.text).join(" ")).toBe("Es izdarīšu, brauksim nākamnedēļ");
    expect(out.some((x) => /[\u0400-\u04FF]/u.test(x.text))).toBe(false);
    expect(out.at(-1)!.end).toBeLessThanOrEqual(3.1 + 1e-6);
  });
  it("without the owner's language it stays a translation (rejected); a Russian «correction» of lv speech is rejected; length still guards", () => {
    const why = vi.fn();
    expect(correctedWords(heard, "Es izdarīšu, brauksim nākamnedēļ", [], why).map((x) => x.text)).toEqual(heard.map((x) => x.text));
    expect(why).toHaveBeenCalledWith("translated");
    const why2 = vi.fn();
    correctedWords(heard, "Сделаю, поедем на следующей неделе", [], why2, "lv");
    expect(why2).toHaveBeenCalledWith("translated");
    const why3 = vi.fn();
    correctedWords(heard, "Jā", [], why3, "lv");
    expect(why3).toHaveBeenCalledWith("length");
  });
});
