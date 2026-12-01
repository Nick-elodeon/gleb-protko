import type { Frame, Box } from '../frame';
import type { Shape } from '../shapes';
import { translateD } from '../shapes';

export type Pt = [number, number];

const n = (value: number) => (Math.round(value * 10) / 10).toString();

/** A closed polygon as a shape in its own bounds, with the position to place it at. */
export function polyShape(points: readonly Pt[]): { shape: Shape; x: number; y: number } {
  const minX = Math.min(...points.map(p => p[0])), minY = Math.min(...points.map(p => p[1]));
  const maxX = Math.max(...points.map(p => p[0])), maxY = Math.max(...points.map(p => p[1]));
  const d = `${points.map(([px, py], i) => `${i ? 'L' : 'M'}${n(px - minX)} ${n(py - minY)}`).join('')}Z`;
  return { shape: { d, width: maxX - minX, height: maxY - minY }, x: minX, y: minY };
}

/** The shape with `hole` (placed at hx, hy in canvas coordinates) cut out of it by the even-odd rule; `at` is where the shape itself is placed. */
export function withHole(shape: Shape, at: { x: number; y: number }, hole: Shape, hx: number, hy: number): Shape {
  return { d: shape.d + translateD(hole.d, hx - at.x, hy - at.y), width: shape.width, height: shape.height };
}

/**
 * A field of round dots on a staggered grid: the radius at each cell comes from `level` (0 = no dot, 1 = dots that touch).
 * Emitted as one or more paths (the path data is limited in length). Dots under 1.4 px are left out.
 */
export function dotField(f: Frame, id: string, box: Box, fill: string, o: { cell: number; level: (x: number, y: number) => number; opacity?: number; inside?: (x: number, y: number) => boolean }) {
  const { cell } = o, rowH = cell * 0.866;
  const chunks: string[] = [];
  let d = '';
  for (let row = 0, y = cell / 2; y < box.height; row++, y += rowH) {
    for (let x = (row % 2 ? cell : cell / 2); x < box.width + cell / 2; x += cell) {
      const ax = box.x + x, ay = box.y + y;
      if (o.inside && !o.inside(ax, ay)) continue;
      const r = cell * 0.56 * Math.max(0, Math.min(1, o.level(ax, ay)));
      if (r < 1.4) continue;
      const rr = Math.round(r * 10) / 10;
      d += `M${n(x - rr)} ${n(y)}a${rr} ${rr} 0 1 0 ${n(rr * 2)} 0a${rr} ${rr} 0 1 0 ${n(-rr * 2)} 0Z`;
      if (d.length > 26000) { chunks.push(d); d = ''; }
    }
  }
  if (d) chunks.push(d);
  chunks.forEach(chunk => f.path(id, { d: chunk, width: box.width, height: box.height }, box.x, box.y, { fill, opacity: o.opacity, qa: 'decor' }));
}
