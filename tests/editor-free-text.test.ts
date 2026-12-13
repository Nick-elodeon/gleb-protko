/**
 * Owner 13.12 (editor, «Титры»): free text editing of a caption card / a transcript stretch, and the «Видео» row of the timeline
 * (trim a piece by frames, split at the playhead, cut a marked range) — all pure, all through `doc.cuts`, undo by history snapshots.
 */
import { describe, it, expect } from "vitest";
import { editCardText, replaceWords, textTokens, wordsText, cardEditText, MIN_WORD_SEC } from "@/lib/video-editor/word-edit";
import { cutFrames, uncutFrames, trimPiece, trimBounds, splitVideoAt, videoPieces, videoKey, parseVideoKey, outputRangeToSource, snapFrame, FRAME_SEC } from "@/lib/video-editor/video-row";
import { removeItem } from "@/lib/video-editor/timeline";
import { removeTimelineItem } from "@/lib/video-editor/editor-ui";
import { parseDoc, type MontageDoc } from "@/lib/video-editor/doc";
import { commit, historyOf, undo, redo } from "@/lib/video-editor/history";
import { buildTimeMap, sourceToOutput } from "@/lib/montage/time-map";
import { visibleCards } from "@/lib/montage/compose";
import { fitInsertsToCuts } from "@/lib/video-editor/broll";
import { splitCard } from "@/lib/montage/grouping";
import { layoutCard } from "@/lib/montage/captions";
import { euroledStyle } from "@/lib/montage/styles";
import type { MontageProject } from "@/lib/montage/types";

type W = MontageDoc["words"][number];
const w = (id: number, text: string, start: number, end: number, extra: Partial<W> = {}): W => ({ id, text, start, end, ...extra });

/** 3 cards: «Robert, ko vari» 1.0–2.5 · «šodien darīt?» 3.0–4.0 · «Paldies» 5.0–5.6 */
function doc(): MontageDoc {
  const words = [
    w(0, "Robert,", 1.0, 1.5, { emphasis: true }), w(1, "ko", 1.6, 1.9), w(2, "vari", 2.0, 2.5),
    w(3, "šodien", 3.0, 3.5), w(4, "darīt?", 3.5, 4.0),
    w(5, "Paldies", 5.0, 5.6),
  ];
  return {
    duration: 10, words, overlays: [], zooms: [], captionOff: [], cuts: [],
    cards: [{ id: "c0", from: 0, to: 2, start: 0.95, end: 2.7 }, { id: "c3", from: 3, to: 4, start: 3.0, end: 4.2 }, { id: "c5", from: 5, to: 5, start: 5.0, end: 5.8 }],
    style: euroledStyle() as unknown as MontageDoc["style"],
  } as MontageDoc;
}

describe("free text edit of a caption card", () => {
  it("the card text is the words joined; a forced break is a new line", () => {
    const d = doc();
    expect(cardEditText(d.words, d.cards[0])).toBe("Robert, ko vari");
    expect(textTokens("a  b\n c\n\n d ")).toEqual([{ text: "a", br: false }, { text: "b", br: true }, { text: "c", br: true }, { text: "d", br: false }]);
  });

  it("same text: nothing changes (the same object, no undo step)", () => {
    const d = doc();
    const r = editCardText(d, "c0", "Robert,  ko vari ");
    expect(r.changed).toBe(false);
    expect(r.doc).toBe(d);
  });

  it("keeps the times (and ids, accent) of unchanged words and spreads a new word between its neighbours", () => {
    const d = doc();
    const r = editCardText(d, "c0", "Robert, ko tu vari");
    expect(r.changed).toBe(true);
    const ws = r.doc.words;
    expect(ws.map((x) => x.text)).toEqual(["Robert,", "ko", "tu", "vari", "šodien", "darīt?", "Paldies"]);
    expect(ws[0]).toBe(d.words[0]);
    expect(ws[1]).toBe(d.words[1]);
    expect(ws[3]).toBe(d.words[2]);
    // «tu» sits in the gap 1.9–2.0 (0.1 s ≥ the minimum) — the kept words do not move
    expect(ws[2].start).toBeCloseTo(1.9, 3);
    expect(ws[2].end).toBeCloseTo(2.0, 3);
    expect(new Set(ws.map((x) => x.id)).size).toBe(ws.length);
    // the card grew by one word, its time stays; later cards shift their indices
    expect(r.doc.cards[0]).toMatchObject({ id: "c0", from: 0, to: 3, start: 0.95, end: 2.7 });
    expect(r.doc.cards[1]).toMatchObject({ id: "c3", from: 4, to: 5 });
    expect(r.doc.cards[2]).toMatchObject({ id: "c5", from: 6, to: 6 });
    expect(parseDoc(r.doc).ok).toBe(true);
  });

  it("a replaced word takes the time of the word it replaced (typo fix), punctuation only keeps the word as is", () => {
    const d = doc();
    const r = editCardText(d, "c0", "Roberts ko varī!");
    const ws = r.doc.words.slice(0, 3);
    expect(ws.map((x) => [x.text, x.start, x.end])).toEqual([["Roberts", 1.0, 1.5], ["ko", 1.6, 1.9], ["varī!", 2.0, 2.5]]);
    expect(ws[0].id).toBe(0);
    expect(ws[0].emphasis).toBe(true);
    expect(ws[0].raw).toBe("Robert,");
    // «Robert,» → «Roberts» is a correction (case/punctuation alone is not)
    expect(r.corrections).toEqual([{ from: "Robert,", to: "Roberts" }, { from: "vari", to: "varī!" }]);
    const p = editCardText(d, "c0", "robert ko vari.");
    expect(p.corrections).toEqual([]);
    expect(p.doc.words[0]).toMatchObject({ id: 0, text: "robert", start: 1.0, end: 1.5, raw: "Robert," });
  });

  it("full rewrite: the new words share the card's word span by length; start/end of the card stay", () => {
    const d = doc();
    const r = editCardText(d, "c0", "Sveiki visi draugi un kolēģi");
    const ws = r.doc.words.slice(0, 5);
    expect(ws.map((x) => x.text)).toEqual(["Sveiki", "visi", "draugi", "un", "kolēģi"]);
    expect(ws[0].start).toBeCloseTo(1.0, 3);
    expect(ws[4].end).toBeCloseTo(2.5, 3);
    for (let i = 1; i < ws.length; i++) expect(ws[i].start).toBeCloseTo(ws[i - 1].end, 3);
    // proportional to the length: «kolēģi» (6) is longer than «un» (2)
    expect(ws[4].end - ws[4].start).toBeGreaterThan((ws[3].end - ws[3].start) * 2.5);
    expect(r.doc.cards[0]).toMatchObject({ from: 0, to: 4, start: 0.95, end: 2.7 });
    expect(r.doc.cards[1]).toMatchObject({ from: 5, to: 6 });
    expect(parseDoc(r.doc).ok).toBe(true);
  });

  it("removing words: the rest keep their times, the card shrinks", () => {
    const d = doc();
    const r = editCardText(d, "c0", "Robert, vari");
    expect(r.doc.words.slice(0, 2)).toEqual([d.words[0], d.words[2]]);
    expect(r.doc.cards[0]).toMatchObject({ from: 0, to: 1 });
    expect(r.doc.cards[1]).toMatchObject({ from: 2, to: 3 });
  });

  it("no room between two kept words: the longer neighbour shares its time, nothing gets shorter than the minimum", () => {
    const d = doc();
    const r = editCardText(d, "c3", "šodien jauki darīt?");
    const ws = r.doc.words.slice(3, 6);
    expect(ws.map((x) => x.text)).toEqual(["šodien", "jauki", "darīt?"]);
    for (const x of ws) expect(x.end - x.start).toBeGreaterThanOrEqual(MIN_WORD_SEC - 1e-9);
    expect(ws[0].start).toBeCloseTo(3.0, 3);
    expect(ws[2].end).toBeCloseTo(4.0, 3);
    expect(parseDoc(r.doc).ok).toBe(true);
  });

  it("a new line is a forced line break in the caption layout", () => {
    const d = doc();
    const r = editCardText(d, "c0", "Robert,\nko vari");
    expect(r.doc.words[0]).toMatchObject({ id: 0, br: true, start: 1.0 });
    expect(cardEditText(r.doc.words, r.doc.cards[0])).toBe("Robert,\nko vari");
    const ctx = { font: "", measureText: (t: string) => ({ width: t.length * 10 }) } as unknown as CanvasRenderingContext2D;
    const look = { ...Object.values(euroledStyle().looks)[0], maxWidthPct: 100, maxLines: 3 };
    const lay = layoutCard(ctx, 1080, r.doc.words as MontageProject["words"], r.doc.cards[0], look, "x");
    expect(lay.lines.map((l) => l.words.map((x) => x.text).join(" "))).toEqual([look.upper ? "ROBERT," : "Robert,", look.upper ? "KO VARI" : "ko vari"]);
  });

  it("an empty text hides the card (its words stay); undo brings everything back", () => {
    const d = doc();
    const r = editCardText(d, "c3", "  ");
    expect(r.hidden).toBe(true);
    expect(r.doc.words).toBe(d.words);
    expect(r.doc.cards[1].hidden).toBe(true);
    let h = historyOf(d);
    h = commit(h, editCardText(h.present, "c0", "Sveiki visi").doc);
    h = commit(h, editCardText(h.present, "c3", "").doc);
    expect(h.present.words[0].text).toBe("Sveiki");
    h = undo(undo(h));
    expect(h.present).toBe(d);
    h = redo(h);
    expect(h.present.words.map((x) => x.text).slice(0, 2)).toEqual(["Sveiki", "visi"]);
  });

  it("a split after a free edit never repeats a card id", () => {
    const d = editCardText(doc(), "c0", "Robert, ko tu vari").doc; // c3 now starts at index 4
    const cards = splitCard(d.words as MontageProject["words"], d.cards, "c0", 2);
    expect(new Set(cards.map((c) => c.id)).size).toBe(cards.length);
  });
});

describe("free text edit of a transcript stretch («Текст»)", () => {
  it("across two cards: kept words stay in their cards, new ones go to the card of their time", () => {
    const d = doc();
    expect(wordsText(d.words, 1, 3)).toBe("ko vari šodien");
    const r = replaceWords(d, 1, 3, "ko tu vari šodien");
    expect(r.doc.words.map((x) => x.text)).toEqual(["Robert,", "ko", "tu", "vari", "šodien", "darīt?", "Paldies"]);
    expect(r.doc.cards.map((c) => [c.id, c.from, c.to])).toEqual([["c0", 0, 3], ["c3", 4, 5], ["c5", 6, 6]]);
    expect(r.doc.words[4]).toBe(d.words[3]);
  });
  it("removing every word of a card drops that card", () => {
    const d = doc();
    const r = replaceWords(d, 2, 4, "vari");
    expect(r.doc.cards.map((c) => [c.id, c.from, c.to])).toEqual([["c0", 0, 2], ["c5", 3, 3]]);
    expect(parseDoc(r.doc).ok).toBe(true);
  });
  it("an empty text is refused", () => {
    const d = doc();
    expect(replaceWords(d, 0, 1, " ").reason).toBe("empty");
    expect(replaceWords(d, 0, 1, " ").doc).toBe(d);
  });
});

describe("the «Видео» row: pieces, trim, split, cut — all through doc.cuts", () => {
  const base = (): MontageDoc => ({ ...doc(), cuts: [{ start: 4.2, end: 4.9, id: "x" }], inserts: [{ id: "i1", assetId: "00000000-0000-4000-8000-000000000001", kind: "photo", name: "p", start: 5.0, end: 7.0 }] });

  it("pieces follow the kept segments, divided at the split points", () => {
    const d = base();
    expect(videoPieces(d).map((p) => [p.sourceStart, p.sourceEnd])).toEqual([[0, 4.2], [4.9, 10]]);
    const s = splitVideoAt(d, 2.01)!;
    expect(s.videoSplits).toEqual([2]);
    expect(videoPieces(s).map((p) => [p.sourceStart, p.sourceEnd, +p.outputStart.toFixed(3)])).toEqual([[0, 2, 0], [2, 4.2, 2], [4.9, 10, 4.2]]);
    expect(splitVideoAt(d, 4.5)).toBeNull(); // inside a cut: nothing to split
    expect(splitVideoAt(d, 0)).toBeNull(); // at an edge
    expect(parseDoc(s).ok).toBe(true);
  });

  it("delete a marked range: frames go even where no caption is (no word snapping), captions shift by the time map", () => {
    const d = base();
    // 0.5–0.9 s: before the first word; a word-snapped cut would refuse or move it
    const cuts = cutFrames(d, 0.51, 0.89)!;
    expect(cuts.map((c) => [c.start, c.end])).toEqual([[snapFrame(0.51, 10), snapFrame(0.89, 10)], [4.2, 4.9]]);
    const next = { ...d, cuts };
    // the first caption (source 0.95 s) is now earlier in the output by exactly the cut frames; it is still shown whole
    const shift = cuts[0].end - cuts[0].start;
    expect(sourceToOutput(buildTimeMap(10, cuts), 0.95)).toBeCloseTo(sourceToOutput(buildTimeMap(10, d.cuts!), 0.95)! - shift, 6);
    expect(visibleCards(next as unknown as MontageProject)[0]).toMatchObject({ id: "c0", start: 0.95 });
    // through the timeline selection (Delete): the same cut
    const ref = { kind: "video" as const, key: videoKey(0.51, 0.89) };
    expect(parseVideoKey(ref.key)).toEqual({ start: 0.51, end: 0.89 });
    expect((removeTimelineItem(d, ref).cuts ?? []).map((c) => [c.start, c.end])).toEqual(cuts.map((c) => [c.start, c.end]));
    expect(removeItem(d as never, { kind: "video", key: "bad" })).toBe(d);
    // never the whole clip
    expect(cutFrames(d, 0, 10)).toBeNull();
    expect(cutFrames(d, 4.3, 4.8)).toBeNull(); // already cut: nothing changes
  });

  it("trim a piece edge by frames: inward cuts, outward brings the cut frames back (not beyond the touching cut)", () => {
    const d = base();
    const [first, second] = videoPieces(d);
    // right edge of the first piece 10 frames to the left → the cut grows to 4.2 − 10 frames
    const a = trimPiece(d, first, "r", 4.2 - 10 * FRAME_SEC)!;
    expect(a.map((c) => [c.start, c.end])).toEqual([[snapFrame(4.2 - 10 * FRAME_SEC, 10), 4.9]]);
    // left edge of the second piece to the left → the cut frames come back
    const b = trimPiece(d, second, "l", 4.5)!;
    expect(b.map((c) => [c.start, c.end])).toEqual([[4.2, snapFrame(4.5, 10)]]);
    // all the way back: the cut is gone; further is clamped
    expect(trimBounds(d, second, "l")).toEqual({ min: 4.2, max: 10 - FRAME_SEC });
    expect(trimPiece(d, second, "l", 1)).toEqual([]);
    // the first piece's left edge (clip start) can only go inward
    const c = trimPiece(d, first, "l", 0.2)!;
    expect(c[0]).toMatchObject({ start: 0, end: snapFrame(0.2, 10) });
    expect(trimPiece(d, first, "l", -3)).toBeNull();
  });

  it("uncut keeps the rest of a partly overlapping cut", () => {
    const d = { ...base(), cuts: [{ start: 2, end: 6, id: "k" }] };
    const out = uncutFrames(d, 3, 4);
    expect(out.map((c) => [c.start, c.end])).toEqual([[2, 3], [4, 6]]);
    expect(new Set(out.map((c) => c.id)).size).toBe(2);
  });

  it("own material is fitted to the new cuts; undo restores the cuts and the insert", () => {
    const d = base();
    let h = historyOf(d);
    const cuts = cutFrames(d, 5.0, 6.5)!;
    const next = { ...d, cuts, inserts: fitInsertsToCuts(d.inserts, cuts) };
    h = commit(h, next);
    expect(h.present.inserts).toEqual([]); // 0.5 s left of a 2 s photo: dropped like for any cut
    expect(buildTimeMap(10, h.present.cuts!).outputDuration).toBeCloseTo(10 - 0.7 - 1.5, 6);
    h = undo(h);
    expect(h.present).toBe(d);
  });

  it("a range marked across a join maps to one source range", () => {
    const d = base();
    const map = buildTimeMap(d.duration, d.cuts!);
    expect(outputRangeToSource(map, 4.0, 4.5)).toEqual({ start: 4.0, end: expect.closeTo(5.2, 6) });
    expect(outputRangeToSource(map, 1, 1)).toBeNull();
  });
});
