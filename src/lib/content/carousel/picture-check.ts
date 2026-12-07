/**
 * Local checks of a drawn slide picture before it goes on a slide (ported from Social Assist `src/server/carousel-image-check.ts`, CQ-1 Z3,
 * the local half): flat (almost one colour), blurry (low Laplacian variance) and duplicate (difference hash close to an earlier picture of
 * the same carousel). No AI, no network: only sharp on the picture we already have. A fault of the check itself never fails the carousel:
 * the picture is kept as it is. The vision half of SA (text in the picture, subject cut, framed picture) is not ported (see the report).
 */
import { isRunCancelled } from "@/lib/ai/cancel";
import sharp from "sharp";

export type PictureProblem = "flat" | "blurry" | "duplicate";

/** Flat: entropy of the grey histogram below 4.5 bits, or a spread below 12 of 255. */
export const FLAT_ENTROPY_BITS = 4.5;
export const FLAT_SIGMA = 12;
/** Blurry: variance of the Laplacian of a 256 px grey copy; kept low so a calm, shallow-focus photograph is not rejected (SA value). */
export const BLUR_LAPLACIAN_VARIANCE = 8;
/** Duplicate: difference hash of 64 bits; at most 10 differing bits means the same picture. */
export const DUPLICATE_HAMMING = 10;

async function grey(image: Buffer, width: number, height: number, fit: "fill" | "inside" = "fill") {
  const { data, info } = await sharp(image, { limitInputPixels: 64_000_000, animated: false }).rotate().greyscale().resize(width, height, { fit }).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** hash: 64 characters of 0 and 1 (difference hash, row by row). */
export type LocalMeasure = { entropy: number; sigma: number; laplacian: number; hash: string };

export async function measurePicture(image: Buffer): Promise<LocalMeasure> {
  const small = await grey(image, 64, 64);
  const histogram = new Array<number>(256).fill(0);
  let sum = 0;
  for (const value of small.data) { histogram[value]! += 1; sum += value; }
  const count = small.data.length;
  const mean = sum / count;
  let squares = 0;
  for (const value of small.data) squares += (value - mean) ** 2;
  let entropy = 0;
  for (const bin of histogram) if (bin) { const p = bin / count; entropy -= p * Math.log2(p); }
  const mid = await grey(image, 256, 256, "inside");
  const at = (x: number, y: number) => mid.data[y * mid.width + x]!;
  let lapSum = 0, lapSquares = 0, lapCount = 0;
  for (let y = 1; y < mid.height - 1; y += 1) for (let x = 1; x < mid.width - 1; x += 1) {
    const value = 4 * at(x, y) - at(x - 1, y) - at(x + 1, y) - at(x, y - 1) - at(x, y + 1);
    lapSum += value; lapSquares += value * value; lapCount += 1;
  }
  const lapMean = lapCount ? lapSum / lapCount : 0;
  const laplacian = lapCount ? lapSquares / lapCount - lapMean * lapMean : 0;
  const h = await grey(image, 9, 8);
  let hash = "";
  for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) hash += h.data[y * 9 + x]! > h.data[y * 9 + x + 1]! ? "1" : "0";
  return { entropy, sigma: Math.sqrt(squares / count), laplacian, hash };
}

export function hamming(a: string, b: string): number {
  let bits = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) if (a[i] !== b[i]) bits += 1;
  return bits;
}

/** Problems of one measured picture against the hashes of the pictures already kept in this carousel. Pure. */
export function problemsOf(m: LocalMeasure, keptHashes: readonly string[]): PictureProblem[] {
  const out: PictureProblem[] = [];
  if (m.entropy < FLAT_ENTROPY_BITS || m.sigma < FLAT_SIGMA) out.push("flat");
  else if (m.laplacian < BLUR_LAPLACIAN_VARIANCE) out.push("blurry");
  if (keptHashes.some((h) => hamming(h, m.hash) <= DUPLICATE_HAMMING)) out.push("duplicate");
  return out;
}

/** What the redraw prompt says about the rejected picture (the image model reads Russian prompts in the panel). */
export const REDRAW_HINT: Record<PictureProblem, string> = {
  flat: "Прошлая картинка вышла почти однотонной и пустой: нужна живая сцена с деталями, светом и фактурой.",
  blurry: "Прошлая картинка вышла размытой: нужна резкая, чёткая сцена.",
  duplicate: "Прошлая картинка повторила другой слайд этой карусели: нужна заметно другая сцена, ракурс и план.",
};

/**
 * Check a drawn picture; never throws. `null` = could not be measured (the picture is kept as it is).
 */
export async function checkPicture(image: Buffer, keptHashes: readonly string[]): Promise<{ problems: PictureProblem[]; hash: string } | null> {
  try {
    const m = await measurePicture(image);
    return { problems: problemsOf(m, keptHashes), hash: m.hash };
  } catch (e) {
    console.warn("[carousel] picture could not be measured, kept as it is:", (e as Error).message);
    return null;
  }
}

/**
 * Draw → check → at most ONE redraw with the reason (SA: a bad picture is drawn again once; a fault of the check keeps the picture).
 * `draw(hint)` makes a picture (the hint is appended to its prompt), `read` gives its bytes. The hash of the picture that is kept is pushed
 * into `kept`, so the next slide is compared with it. `mayRedraw` says whether a second picture fits the allowance. Generic and injectable, so it is tested without the image model.
 */
export async function drawWithCheck<T>(draw: (hint?: string) => Promise<T>, read: (t: T) => Promise<Buffer>, kept: string[], mayRedraw: () => Promise<boolean> = async () => true): Promise<{ picture: T; problems: PictureProblem[]; redrawn: boolean }> {
  const first = await draw();
  const c1 = await read(first).then((b) => checkPicture(b, kept), () => null);
  if (!c1) return { picture: first, problems: [], redrawn: false };
  if (!c1.problems.length) { kept.push(c1.hash); return { picture: first, problems: [], redrawn: false }; }
  // the redraw never takes the image allowance the next slides of this carousel need
  if (!(await mayRedraw().catch(() => false))) { kept.push(c1.hash); return { picture: first, problems: c1.problems, redrawn: false }; }
  let second: T;
  try { second = await draw(c1.problems.map((p) => REDRAW_HINT[p]).join(" ")); } catch (e) { if (isRunCancelled(e)) throw e; kept.push(c1.hash); return { picture: first, problems: c1.problems, redrawn: false }; }
  const c2 = await read(second).then((b) => checkPicture(b, kept), () => null);
  if (!c2) return { picture: second, problems: [], redrawn: true };
  if (c2.problems.length <= c1.problems.length) { kept.push(c2.hash); return { picture: second, problems: c2.problems, redrawn: true }; }
  kept.push(c1.hash);
  return { picture: first, problems: c1.problems, redrawn: true };
}
