export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const easeOut = (p: number) => 1 - Math.pow(1 - clamp01(p), 3);
export const easeOutBack = (p: number) => { const c = 1.70158, x = clamp01(p) - 1; return 1 + (c + 1) * x * x * x + c * x * x; };

export function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Greedy wrap by measured width. Words wider than the line stay on their own line. */
export function wrapWords(ctx: Ctx, words: string[], maxWidth: number): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  for (const w of words) {
    const test = [...line, w].join(' ');
    if (line.length && ctx.measureText(test).width > maxWidth) { lines.push(line); line = [w]; } else line.push(w);
  }
  if (line.length) lines.push(line);
  return lines;
}
