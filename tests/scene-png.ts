import sharp from "sharp";

/**
 * A «drawn scene» for image-model fixtures: many coloured shapes, different for each seed. A solid-colour fixture is rejected as «flat»
 * by the picture check (carousel/picture-check.ts) and the same picture twice as «duplicate» — real image models never return either.
 */
export function scenePng(seed: number, width = 1080, height = 1350): Promise<Buffer> {
  let x = seed * 7919 + 17;
  const r = (n: number) => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x % n; };
  const shapes = Array.from({ length: 60 }, () => `<rect x="${r(width)}" y="${r(height)}" width="${40 + r(300)}" height="${40 + r(300)}" fill="rgb(${r(256)},${r(256)},${r(256)})"/>`).join("");
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="rgb(${r(256)},${r(256)},${r(256)})"/>${shapes}</svg>`)).png().toBuffer();
}
