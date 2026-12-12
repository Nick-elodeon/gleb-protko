/**
 * How a LONG clip is recognised on the 2-core server (owner 12.12, prod: a 4:19 Polar reel — large-v3-turbo ran at ≈ 6.4× real time,
 * hit its 707 s limit at 43 % and the build came out with ZERO captions after 18.5 min). Measured on 2 cores (whisper.cpp v1.7.6, greedy,
 * FLEURS Latvian, 258.6 s): the 30 s ENCODER pass is ~90 % of turbo's time — turbo q5_0 39 s per window (RTF 1.8), with OpenBLAS 21 s
 * (in pieces: RTF 1.03, CER 5 %); small-q5_1 with OpenBLAS RTF 0.38 in pieces (2.7× faster, CER 16–22 %: its wording needs the AI fix);
 * base ≈ 15× faster but useless for Latvian (WER 88 %) — never used for text.
 * So, for a clip longer than `LONG.minSec`:
 *  - the sound is cut at pauses into pieces of ≤ one encoder window (29.5 s): no padded / overlapping windows, and every finished piece's
 *    words are KEPT — a time limit or a stop never throws away what was decoded;
 *  - each piece takes the best model that still lets the whole clip finish within the budget, from the pace MEASURED on this box
 *    (turbo first; when the pace says turbo cannot finish in time, the rest goes to small — the Polar AI text fix then corrects the wording);
 *  - a piece whose run fails or overruns is decoded again with the fast model (never a hole silently left);
 *  - an interactive build has the budget ≈ 1× real time; the background queue (nobody waits) the length-scaled limit.
 * Short clips (≤ `LONG.minSec`) keep the single turbo pass with the loop guard and beam retries (whisper-local.ts). Pure.
 */
export type ModelTier = "best" | "fast";

export const LONG = {
  /** clips up to this length keep the one turbo pass (current quality) */
  minSec: 60,
  /** one encoder window (whisper's 30 s, a little margin): a piece never needs a second, padded window */
  pieceMaxSec: 29.5,
  /** a cut is looked for in the last stretch of a piece: the quietest 100 ms between these two lengths */
  pieceMinSec: 20,
  frameSec: 0.1,
  /** an interactive build: the speech of the whole clip within this (≈ real time, owner: «нужно баланс найти», must not take long) */
  interactivePerSec: 1.0, interactiveBaseSec: 30,
  /** the fast model vs turbo per piece, measured on 2 cores with OpenBLAS (the image): turbo 265.7 s / small 98.8 s for 258.6 s in pieces */
  fastSpeedup: 2.7,
  /** before anything was measured in this process: seconds per piece of turbo — prod's own measurement (12.12: 6.4× real time ≈ 190 s
   *  per 30 s window), so a first long clip after a restart starts fast and turbo is taken only once this box proved quicker */
  priorBestSecPerPiece: 190,
  /** one piece may take at most this many times its expected time (then it is killed and done again with the fast model) */
  pieceOverrun: 3, pieceMinTimeoutMs: 45_000,
  /** the inner work stops this much before the caller's hard limit, so the decoded words are returned, never lost to the outer timeout */
  hardMarginMs: 15_000,
} as const;

export type Piece = { start: number; end: number };

/**
 * The clip's sound → pieces of ≤ `LONG.pieceMaxSec`, each cut at the quietest 100 ms in its last stretch (between `pieceMinSec` and
 * `pieceMaxSec`), so a word is not cut in half. Pure.
 */
export function cutPieces(pcm: Float32Array, rate: number, from = 0): Piece[] {
  const total = pcm.length / rate;
  const fr = Math.max(1, Math.round(LONG.frameSec * rate));
  const energy = (at: number) => {
    const i0 = Math.max(0, Math.floor(at * rate)), i1 = Math.min(pcm.length, i0 + fr);
    let s = 0;
    for (let i = i0; i < i1; i++) s += pcm[i] * pcm[i];
    return s / Math.max(1, i1 - i0);
  };
  const out: Piece[] = [];
  let start = Math.max(0, Math.min(total, from));
  while (total - start > LONG.pieceMaxSec) {
    // the quietest 100 ms; among about as quiet ones the LATEST (longer pieces = fewer encoder windows for the clip)
    const cand: Array<{ t: number; e: number }> = [];
    for (let t = start + LONG.pieceMinSec; t <= start + LONG.pieceMaxSec - LONG.frameSec; t += LONG.frameSec / 2) cand.push({ t, e: energy(t) });
    const low = Math.min(...cand.map((c) => c.e));
    const best = [...cand].reverse().find((c) => c.e <= low * 1.5 + 1e-9)?.t ?? start + LONG.pieceMaxSec - LONG.frameSec;
    const end = +(best + LONG.frameSec / 2).toFixed(3);
    out.push({ start: +start.toFixed(3), end });
    start = end;
  }
  if (total - start > 0.05) out.push({ start: +start.toFixed(3), end: +total.toFixed(3) });
  return out;
}

/** Seconds of wall time per piece (≈ one encoder window + its decode) of each tier, as measured in this process. */
export type Pace = { best?: number; fast?: number };

/** The expected seconds per piece of a tier: measured, else derived from the other tier, else the prior. Pure. */
export function secPerPiece(pace: Pace, tier: ModelTier): number {
  if (tier === "best") return pace.best ?? (pace.fast !== undefined ? pace.fast * LONG.fastSpeedup : LONG.priorBestSecPerPiece);
  return pace.fast ?? (pace.best ?? LONG.priorBestSecPerPiece) / LONG.fastSpeedup;
}

/**
 * The model of the next piece: turbo when this piece with turbo plus every later piece with the fast model still fits the time left;
 * otherwise the fast model (never anything worse: base is useless for Latvian — the fast model even past the budget). `leftMs`
 * Infinity = no budget (turbo all the way). Pure.
 */
export function pickTier(i: { piecesLeft: number; leftMs: number; pace: Pace; fastAvailable: boolean }): ModelTier {
  if (!i.fastAvailable || !Number.isFinite(i.leftMs)) return "best";
  const need = secPerPiece(i.pace, "best") + Math.max(0, i.piecesLeft - 1) * secPerPiece(i.pace, "fast");
  return need * 1000 <= i.leftMs ? "best" : "fast";
}

/** The interactive budget of a clip: ≈ real time (+ the model loads). Pure. */
export const interactiveBudgetMs = (seconds: number) => Math.round((LONG.interactiveBaseSec + seconds * LONG.interactivePerSec) * 1000);

/** How long one piece may run before it is killed (and done again with the fast model): a few times its expected time. Pure. */
export const pieceTimeoutMs = (pace: Pace, tier: ModelTier, hardLeftMs: number) =>
  Math.max(0, Math.min(hardLeftMs, Math.max(LONG.pieceMinTimeoutMs, secPerPiece(pace, tier) * 1000 * LONG.pieceOverrun)));

/** The pace after one more piece: a moving average (the first measurement replaces the prior). Pure. */
export const nextPace = (pace: Pace, tier: ModelTier, sec: number): Pace => ({ ...pace, [tier]: pace[tier] === undefined ? sec : +(pace[tier]! * 0.5 + sec * 0.5).toFixed(2) });

export type LongWord = { text: string; start: number; end: number };
export type PieceRun = (piece: Piece, tier: ModelTier, timeoutMs: number) => Promise<{ words: LongWord[]; language?: string | null }>;

export type LongResult = {
  words: LongWord[];
  /** the clip is recognised up to here (the whole clip when nothing stopped it) */
  upTo: number;
  tiers: { best: number; fast: number; failed: number };
  /** pieces no model recognised (a run failed twice): the caller says it, never silently */
  unrecognised: Piece[];
  language: string | null;
  pace: Pace;
};

/**
 * Pieces one after another, the model per piece by the budget and the measured pace; a failed / overrun piece again with the fast model;
 * the words of every finished piece kept (`onPiece` stores them — a stopped run resumes from there, `resume`). Stops starting pieces at
 * the hard limit (minus a margin) and returns what it has. Only an abort (the caller's signal) rejects. Pure apart from `run`/`now`.
 */
export async function decodeLong(i: {
  pcm: Float32Array; rate: number; run: PieceRun;
  budgetMs?: number; hardMs: number; pace: Pace; fastAvailable: boolean;
  resume?: { upTo: number; words: LongWord[] } | null;
  onPiece?: (upTo: number, words: LongWord[], pace: Pace) => void | Promise<void>;
  onProgress?: (p: number) => void; log?: (line: string) => void; signal?: AbortSignal; now?: () => number;
}): Promise<LongResult> {
  const now = i.now ?? Date.now, t0 = now(), duration = i.pcm.length / i.rate;
  const from = i.resume && i.resume.upTo > 0 && i.resume.upTo < duration ? i.resume.upTo : 0;
  const words: LongWord[] = from ? i.resume!.words.filter((w) => w.start < from) : [];
  const pieces = cutPieces(i.pcm, i.rate, from);
  const hardEnd = t0 + Math.max(0, i.hardMs - LONG.hardMarginMs);
  const budgetEnd = i.budgetMs === undefined ? Infinity : t0 + Math.min(i.budgetMs, Math.max(0, i.hardMs - LONG.hardMarginMs));
  let pace = { ...i.pace };
  const tiers = { best: 0, fast: 0, failed: 0 };
  const unrecognised: Piece[] = [];
  let language: string | null = null, upTo = from;
  if (from) i.log?.(`long speech: resumed at ${from.toFixed(1)} s with ${words.length} words decoded before`);
  i.log?.(`long speech: ${pieces.length} piece(s) of ≤ ${LONG.pieceMaxSec} s, budget ${Number.isFinite(budgetEnd) ? `${((budgetEnd - t0) / 1000).toFixed(0)} s` : "none (background)"}, pace best ${secPerPiece(pace, "best").toFixed(1)} s / fast ${secPerPiece(pace, "fast").toFixed(1)} s per piece${pace.best === undefined ? " (prior)" : ""}`);
  const progress = () => i.onProgress?.(Math.min(0.99, (upTo - 0) / Math.max(1e-6, duration)));
  progress();
  for (const [k, p] of pieces.entries()) {
    if (i.signal?.aborted) throw i.signal.reason ?? new Error("ABORTED");
    if (now() >= hardEnd) { unrecognised.push(...pieces.slice(k)); i.log?.(`long speech: hard limit — ${pieces.length - k} piece(s) from ${p.start.toFixed(1)} s not decoded`); break; }
    let tier = pickTier({ piecesLeft: pieces.length - k, leftMs: budgetEnd - now(), pace, fastAvailable: i.fastAvailable });
    // never start a piece that cannot end before the hard limit: the fast model if it fits, else stop here with the words so far
    if (tier === "best" && i.fastAvailable && hardEnd - now() < secPerPiece(pace, "best") * 1000) tier = "fast";
    if (hardEnd - now() < secPerPiece(pace, tier) * 1000 * 0.5) { unrecognised.push(...pieces.slice(k)); i.log?.(`long speech: no time left before the hard limit — ${pieces.length - k} piece(s) from ${p.start.toFixed(1)} s not decoded`); break; }
    let got: Awaited<ReturnType<PieceRun>> | null = null;
    for (;;) {
      const t1 = now();
      try {
        got = await i.run(p, tier, pieceTimeoutMs(pace, tier, hardEnd - t1));
        pace = nextPace(pace, tier, (now() - t1) / 1000);
        tiers[tier]++;
        break;
      } catch (e) {
        if (i.signal?.aborted) throw i.signal.reason ?? e;
        i.log?.(`long speech: piece ${k + 1} (${p.start.toFixed(1)}–${p.end.toFixed(1)} s) ${tier} failed — ${String((e as Error)?.message ?? e).slice(0, 100)}`);
        if (tier === "best" && i.fastAvailable && now() < hardEnd) { pace = nextPace(pace, "best", (now() - t1) / 1000); tier = "fast"; continue; }
        break;
      }
    }
    if (got) {
      language ??= got.language ?? null;
      words.push(...got.words.map((w) => ({ text: w.text, start: +(w.start + p.start).toFixed(3), end: +(w.end + p.start).toFixed(3) })));
    } else { tiers.failed++; unrecognised.push(p); }
    upTo = p.end;
    progress();
    await i.onPiece?.(upTo, words, pace);
  }
  i.log?.(`long speech: ${tiers.best} piece(s) turbo, ${tiers.fast} fast, ${tiers.failed} failed, ${words.length} words, ${((now() - t0) / 1000).toFixed(1)} s for ${(duration - from).toFixed(1)} s of sound`);
  return { words, upTo, tiers, unrecognised, language, pace };
}
