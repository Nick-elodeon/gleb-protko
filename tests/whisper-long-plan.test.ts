/**
 * Owner 12.12 (prod, 2 cores): a 4:19 Polar reel — whisper large-v3-turbo ran at ≈ 6.4× real time, hit its 707 s limit at 43 % and the
 * build came out with ZERO captions after 18.5 min. Measured on 2 cores (whisper.cpp v1.7.6, FLEURS Latvian 258.6 s): the encoder is
 * ~90 % of turbo's time; turbo RTF 1.8 (OpenBLAS, in pieces: 1.03), small with OpenBLAS 0.38 (2.7× faster). Now a long clip is decoded in pieces at pauses, the model per piece
 * by the budget (≈ real time for a person) and the pace measured on this box, every decoded piece kept, a failed piece redone fast.
 * Pure tests: the clock and whisper.cpp are injected.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cutPieces, decodeLong, interactiveBudgetMs, LONG, pickTier, secPerPiece, type ModelTier, type Piece } from "@/lib/video-editor/whisper-plan";

const RATE = 16_000;
/** A talk: voice everywhere, a 0.4 s pause every 7.3 s. */
function talkPcm(sec: number): Float32Array {
  const pcm = new Float32Array(Math.round(sec * RATE));
  for (let i = 0; i < pcm.length; i++) {
    const t = i / RATE;
    pcm[i] = t % 7.3 > 6.9 ? 0 : 0.3 * Math.sin(i / 7) * (0.6 + 0.4 * Math.sin(t * 9));
  }
  return pcm;
}
const DURATION = 258.6;

/** A fake whisper.cpp on a fake clock: `secPer` of wall time per piece of each model; words one per second of the piece. */
function fakeBox(secPer: Record<ModelTier, number>, o: { fail?: (p: Piece, tier: ModelTier) => boolean } = {}) {
  let clock = 1_000_000;
  const calls: Array<{ piece: Piece; tier: ModelTier; timeoutMs: number }> = [];
  const run = async (piece: Piece, tier: ModelTier, timeoutMs: number) => {
    calls.push({ piece, tier, timeoutMs });
    const cost = secPer[tier] * 1000;
    if (o.fail?.(piece, tier) || cost > timeoutMs) { clock += Math.min(cost, timeoutMs); throw new Error("WHISPER_TIMEOUT"); }
    clock += cost;
    const n = Math.max(1, Math.floor(piece.end - piece.start));
    return { words: Array.from({ length: n }, (_, k) => ({ text: `${tier}${k}`, start: k, end: k + 0.5 })), language: "lv" };
  };
  return { run, calls, now: () => clock, start: clock };
}

describe("pieces at pauses, one encoder window each", () => {
  it("4:19 → pieces of ≤ 29.5 s that cover the clip without gaps, cut in the pauses", () => {
    const pcm = talkPcm(DURATION);
    const ps = cutPieces(pcm, RATE);
    expect(ps.length).toBeGreaterThanOrEqual(9);
    expect(ps.length).toBeLessThanOrEqual(10);
    expect(ps[0].start).toBe(0);
    expect(ps[ps.length - 1].end).toBeCloseTo(DURATION, 2);
    for (const [k, p] of ps.entries()) {
      expect(p.end - p.start).toBeLessThanOrEqual(LONG.pieceMaxSec + 1e-6);
      if (k) expect(p.start).toBe(ps[k - 1].end);
      // every cut (but the clip's end) lies in a pause
      if (k < ps.length - 1) expect(p.end % 7.3).toBeGreaterThan(6.85);
    }
  });

  it("a resumed run starts its pieces where the last stopped", () => {
    const ps = cutPieces(talkPcm(DURATION), RATE, 120.5);
    expect(ps[0].start).toBe(120.5);
    expect(ps[ps.length - 1].end).toBeCloseTo(DURATION, 2);
  });
});

describe("the model per piece: turbo while the measured pace allows, then the fast one", () => {
  it("no budget (background queue) → turbo; no fast model installed → turbo", () => {
    expect(pickTier({ piecesLeft: 9, leftMs: Infinity, pace: { best: 190 }, fastAvailable: true })).toBe("best");
    expect(pickTier({ piecesLeft: 9, leftMs: 1000, pace: { best: 190 }, fastAvailable: false })).toBe("best");
  });

  it("prod's measured pace (turbo ≈ 190 s a piece, before OpenBLAS): a 4:19 reel goes to the fast model from the first piece", () => {
    expect(pickTier({ piecesLeft: 9, leftMs: interactiveBudgetMs(DURATION), pace: { best: 190 }, fastAvailable: true })).toBe("fast");
  });

  it("a quick box (turbo 26.6 s a piece, this bench with OpenBLAS): turbo as long as the rest still fits with the fast model", () => {
    expect(pickTier({ piecesLeft: 9, leftMs: interactiveBudgetMs(DURATION), pace: { best: 26.6 }, fastAvailable: true })).toBe("best");
  });

  it("the fast pace is derived from turbo's when not measured (×2.7 measured on 2 cores with OpenBLAS), and back", () => {
    expect(secPerPiece({ best: 27 }, "fast")).toBeCloseTo(10, 5);
    expect(secPerPiece({ fast: 10 }, "best")).toBeCloseTo(27, 5);
    expect(secPerPiece({}, "best")).toBe(LONG.priorBestSecPerPiece);
    // the prior is prod's own measurement: a first long clip after a restart does not bet on turbo
    expect(pickTier({ piecesLeft: 9, leftMs: interactiveBudgetMs(DURATION), pace: {}, fastAvailable: true })).toBe("fast");
  });

  it("the image: whisper.cpp with OpenBLAS (encoder 39 → 21 s per window on 2 cores) and the fast model installed", () => {
    const df = readFileSync("Dockerfile", "utf8");
    expect(df).toMatch(/-DGGML_BLAS=ON -DGGML_BLAS_VENDOR=OpenBLAS/u);
    expect(df).toMatch(/libopenblas0-pthread/u);
    expect(df).toMatch(/ggml-small-q5_1\.bin/u);
    expect(readFileSync("src/lib/video-editor/whisper-local.ts", "utf8")).toMatch(/WHISPER_FAST_MODEL = process\.env\.WHISPER_FAST_MODEL \?\? "\/opt\/whisper\/ggml-small-q5_1\.bin"/u);
  });

  it("short clips keep the one turbo pass (≤ 60 s): the long path is only for longer ones", () => {
    expect(LONG.minSec).toBe(60);
    const src = readFileSync("src/lib/video-editor/whisper-local.ts", "utf8");
    expect(src).toMatch(/samples\.length \/ rate > LONG\.minSec && !opts\.beam\) return whisperLongRaw/u);
  });
});

describe("a long clip on a slow box: ≈ real time, every decoded word kept", () => {
  it("prod's pace before OpenBLAS (turbo 190 s, fast ≈ 41 s a piece): nothing measured yet → the fast model from the first piece; 4:19 complete in ≈ 1.6× real time (was 18.5 min and nothing), all words, honest progress", async () => {
    const box = fakeBox({ best: 190, fast: 41 });
    const progress: number[] = [];
    const r = await decodeLong({ pcm: talkPcm(DURATION), rate: RATE, run: box.run, now: box.now, pace: {}, fastAvailable: true,
      budgetMs: interactiveBudgetMs(DURATION), hardMs: 707_000, onProgress: (p) => progress.push(p) });
    expect(r.tiers.best).toBe(0);
    expect(r.tiers.failed).toBe(0);
    expect(r.unrecognised).toEqual([]);
    expect(box.now() - box.start).toBeLessThanOrEqual(DURATION * 1.65 * 1000);
    expect(r.words.length).toBeGreaterThan(200);
    expect(r.upTo).toBeCloseTo(DURATION, 2);
    expect(progress.every((p, k) => k === 0 || p >= progress[k - 1])).toBe(true);
    expect(progress[progress.length - 1]).toBeGreaterThan(0.95);
  });

  it("prod's pace with the OpenBLAS image (turbo ~100 s, fast ~37 s a piece): 4:19 complete in ≈ 1.4× real time, all fast", async () => {
    const box = fakeBox({ best: 100, fast: 37 });
    const r = await decodeLong({ pcm: talkPcm(DURATION), rate: RATE, run: box.run, now: box.now, pace: {}, fastAvailable: true,
      budgetMs: interactiveBudgetMs(DURATION), hardMs: 707_000 });
    expect(r.unrecognised).toEqual([]);
    expect(r.tiers.best).toBe(0);
    expect(box.now() - box.start).toBeLessThanOrEqual(DURATION * 1.45 * 1000);
  });

  it("this bench's pace (2 cores, OpenBLAS: turbo 26.6 s, fast 9.9 s a piece): turbo where the budget allows, 4:19 within ≈ 1× real time", async () => {
    const box = fakeBox({ best: 26.6, fast: 9.9 });
    const r = await decodeLong({ pcm: talkPcm(DURATION), rate: RATE, run: box.run, now: box.now, pace: { best: 26.6, fast: 9.9 }, fastAvailable: true,
      budgetMs: interactiveBudgetMs(DURATION), hardMs: 707_000 });
    expect(r.tiers.best).toBeGreaterThan(0);
    expect(box.now() - box.start).toBeLessThanOrEqual(interactiveBudgetMs(DURATION));
  });

  it("a quick box keeps turbo for most of the clip", async () => {
    const box = fakeBox({ best: 16, fast: 6 });
    const r = await decodeLong({ pcm: talkPcm(DURATION), rate: RATE, run: box.run, now: box.now, pace: { best: 16 }, fastAvailable: true,
      budgetMs: interactiveBudgetMs(DURATION), hardMs: 707_000 });
    expect(r.tiers.best).toBeGreaterThanOrEqual(r.tiers.fast);
  });

  it("a piece whose turbo run overruns is killed at its own limit and done again with the fast model (no hole)", async () => {
    const box = fakeBox({ best: 30, fast: 6 }, { fail: (p, tier) => tier === "best" && p.start === 0 });
    const lines: string[] = [];
    const r = await decodeLong({ pcm: talkPcm(DURATION), rate: RATE, run: box.run, now: box.now, pace: { best: 30 }, fastAvailable: true, hardMs: 707_000, log: (l) => lines.push(l) });
    expect(box.calls[0]).toMatchObject({ tier: "best" });
    expect(box.calls[1]).toMatchObject({ tier: "fast", piece: box.calls[0].piece });
    expect(r.unrecognised).toEqual([]);
    expect(r.words[0].text).toMatch(/^fast/u);
    expect(lines.join("\n")).toMatch(/piece 1 .* best failed/u);
  });

  it("the hard limit: the words decoded so far come back (never thrown away), the rest is named as not recognised", async () => {
    const box = fakeBox({ best: 120, fast: 120 });
    const r = await decodeLong({ pcm: talkPcm(DURATION), rate: RATE, run: box.run, now: box.now, pace: {}, fastAvailable: false, hardMs: 400_000 });
    expect(r.words.length).toBeGreaterThan(0);
    expect(r.unrecognised.length).toBeGreaterThan(0);
    expect(r.upTo).toBeLessThan(DURATION);
    expect(r.unrecognised[r.unrecognised.length - 1].end).toBeCloseTo(DURATION, 2);
    // it stopped before the caller's own limit, so the caller gets the words (not an ENGINE_TIMEOUT with nothing)
    expect(box.now() - box.start).toBeLessThanOrEqual(400_000);
  });

  it("every piece is handed to `onPiece` (stored): a stopped run resumes from there, the earlier words kept as they were", async () => {
    const box = fakeBox({ best: 30, fast: 6 });
    const saved: Array<{ upTo: number; n: number }> = [];
    const pcm = talkPcm(DURATION);
    const ac = new AbortController();
    await expect(decodeLong({ pcm, rate: RATE, run: async (p, t, ms) => { if (saved.length === 3) { ac.abort(new Error("PREEMPTED")); throw new Error("killed"); } return box.run(p, t, ms); },
      now: box.now, pace: {}, fastAvailable: true, hardMs: 707_000, signal: ac.signal, onPiece: (upTo, w) => { saved.push({ upTo, n: w.length }); } })).rejects.toThrow("PREEMPTED");
    expect(saved.length).toBe(3);
    const upTo = saved[2].upTo;
    const before = Array.from({ length: saved[2].n }, (_, k) => ({ text: `old${k}`, start: k * (upTo / saved[2].n), end: k * (upTo / saved[2].n) + 0.3 }));
    const box2 = fakeBox({ best: 30, fast: 6 });
    const r = await decodeLong({ pcm, rate: RATE, run: box2.run, now: box2.now, pace: {}, fastAvailable: true, hardMs: 707_000, resume: { upTo, words: before } });
    expect(box2.calls[0].piece.start).toBe(upTo);
    expect(r.words.slice(0, before.length).map((w) => w.text)).toEqual(before.map((w) => w.text));
    expect(r.upTo).toBeCloseTo(DURATION, 2);
  });
});
