import { Rng } from './seed';

/** Vector shapes in their own coordinates (0,0 at the top-left of the bounds). Closed outlines use absolute M L C Z only. */
export type Shape = { d: string; width: number; height: number };

const n = (value: number) => (Math.round(value * 10) / 10).toString();
const K = 0.5523;

/** Moves path data made of absolute M L H V C commands. */
export function translateD(d: string, x: number, y: number): string {
  return d.replace(/([MLHVC])([^MLHVCZ]*)/gu, (_m, cmd: string, rest: string) => {
    const nums = rest.match(/-?\d+\.?\d*/gu)?.map(Number) ?? [];
    if (cmd === 'H') return `H${n(nums[0] + x)}`;
    if (cmd === 'V') return `V${n(nums[0] + y)}`;
    return `${cmd}${nums.map((v, i) => n(v + (i % 2 === 0 ? x : y))).join(' ')}`;
  });
}

export function rectShape(width: number, height: number, tl: number, tr = tl, br = tl, bl = tl): Shape {
  const r = (v: number) => Math.max(0, Math.min(v, width / 2, height / 2));
  [tl, tr, br, bl] = [r(tl), r(tr), r(br), r(bl)];
  const c = (v: number) => v * (1 - K);
  const d = `M${n(tl)} 0H${n(width - tr)}${tr ? `C${n(width - c(tr))} 0 ${n(width)} ${n(c(tr))} ${n(width)} ${n(tr)}` : ''}V${n(height - br)}${br ? `C${n(width)} ${n(height - c(br))} ${n(width - c(br))} ${n(height)} ${n(width - br)} ${n(height)}` : ''}H${n(bl)}${bl ? `C${n(c(bl))} ${n(height)} 0 ${n(height - c(bl))} 0 ${n(height - bl)}` : ''}V${n(tl)}${tl ? `C0 ${n(c(tl))} ${n(c(tl))} 0 ${n(tl)} 0` : ''}Z`;
  return { d, width, height };
}

export const ellipseShape = (rx: number, ry: number): Shape => ({
  d: `M${n(rx)} 0C${n(rx + rx * K)} 0 ${n(rx * 2)} ${n(ry - ry * K)} ${n(rx * 2)} ${n(ry)}C${n(rx * 2)} ${n(ry + ry * K)} ${n(rx + rx * K)} ${n(ry * 2)} ${n(rx)} ${n(ry * 2)}C${n(rx - rx * K)} ${n(ry * 2)} 0 ${n(ry + ry * K)} 0 ${n(ry)}C0 ${n(ry - ry * K)} ${n(rx - rx * K)} 0 ${n(rx)} 0Z`,
  width: rx * 2, height: ry * 2,
});

/** Window with a semicircular top (a church window) and a flat or soft base. */
export function archShape(width: number, height: number, baseRadius = 0): Shape {
  const r = width / 2, b = Math.min(baseRadius, r, height - r);
  const c = (v: number) => v * (1 - K);
  const base = b ? `V${n(height - b)}C${n(width)} ${n(height - c(b))} ${n(width - c(b))} ${n(height)} ${n(width - b)} ${n(height)}H${n(b)}C${n(c(b))} ${n(height)} 0 ${n(height - c(b))} 0 ${n(height - b)}` : `V${n(height)}H0`;
  return { d: `M0 ${n(r)}C0 ${n(r - r * K)} ${n(r - r * K)} 0 ${n(r)} 0C${n(r + r * K)} 0 ${n(width)} ${n(r - r * K)} ${n(width)} ${n(r)}${base}Z`, width, height };
}

/** Smooth closed blob through `points` seeded radii (wobble 0..1 of the radius). */
export function blobShape(rng: Rng, radius: number, wobble = 0.22, points = 7): Shape {
  const pts = Array.from({ length: points }, (_, i) => {
    const angle = (i / points) * Math.PI * 2 + rng.range(-0.15, 0.15);
    const r = radius * (1 + rng.range(-wobble, wobble));
    return { x: radius + Math.cos(angle) * r, y: radius + Math.sin(angle) * r };
  });
  return { d: smoothClosed(pts), width: radius * 2, height: radius * 2 };
}

/** Catmull-Rom spline through the points, as cubic Béziers. */
export function smoothClosed(pts: Array<{ x: number; y: number }>, tension = 0.5): string {
  const count = pts.length;
  let d = `M${n(pts[0].x)} ${n(pts[0].y)}`;
  for (let i = 0; i < count; i++) {
    const p0 = pts[(i - 1 + count) % count], p1 = pts[i], p2 = pts[(i + 1) % count], p3 = pts[(i + 2) % count];
    const t = tension / 3 * 2;
    d += `C${n(p1.x + (p2.x - p0.x) * t / 2)} ${n(p1.y + (p2.y - p0.y) * t / 2)} ${n(p2.x - (p3.x - p1.x) * t / 2)} ${n(p2.y - (p3.y - p1.y) * t / 2)} ${n(p2.x)} ${n(p2.y)}`;
  }
  return `${d}Z`;
}

export function starShape(points: number, outer: number, inner: number, rotation = -90, round = false): Shape {
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner, a = (rotation + (i * 180) / points) * Math.PI / 180;
    pts.push({ x: outer + Math.cos(a) * r, y: outer + Math.sin(a) * r });
  }
  const d = round ? smoothClosed(pts, 0.35) : `M${pts.map(p => `${n(p.x)} ${n(p.y)}`).join('L')}Z`;
  return { d, width: outer * 2, height: outer * 2 };
}

/** Horizontal sine wave as an open stroke path. */
export function waveShape(width: number, amplitude: number, period: number): Shape {
  let d = `M0 ${n(amplitude)}`;
  const half = period / 2;
  for (let x = 0, up = true; x < width; x += half, up = !up) d += `Q${n(x + period / 4)} ${n(up ? -amplitude : amplitude * 3)} ${n(x + half)} ${n(amplitude)}`;
  return { d, width: Math.ceil(width / half) * half, height: amplitude * 2 };
}

/** Quarter arcs (concentric) as a set of open strokes, anchored at the bottom-right of the bounds. */
export function arcsShape(size: number, rings: number): Shape {
  let d = '';
  for (let i = 1; i <= rings; i++) {
    const r = (size * i) / rings;
    d += `M${n(size - r)} ${n(size)}C${n(size - r)} ${n(size - r * K)} ${n(size - r * K)} ${n(size - r)} ${n(size)} ${n(size - r)}`;
  }
  return { d, width: size, height: size };
}

export function chevronShape(width: number, height: number, thickness: number): Shape {
  const t = thickness;
  return { d: `M0 0L${n(t)} 0L${n(width)} ${n(height / 2)}L${n(t)} ${n(height)}L0 ${n(height)}L${n(width - t)} ${n(height / 2)}Z`, width, height };
}

export function arrowShape(width: number, height: number, thickness: number): Shape {
  const t = thickness, h = height, m = h / 2, head = h * 0.62;
  return { d: `M0 ${n(m - t / 2)}H${n(width - head)}L${n(width - head - t * 0.1)} ${n(m - t / 2 - head * 0.55)}L${n(width)} ${n(m)}L${n(width - head - t * 0.1)} ${n(m + t / 2 + head * 0.55)}L${n(width - head)} ${n(m + t / 2)}H0Z`, width, height };
}

/** Curated geometric glyphs, drawn inside a size × size box. */
export function glyphShape(id: string, size: number, rng: Rng): Shape {
  const c = size / 2;
  const poly = (pts: Array<[number, number]>) => `M${pts.map(([x, y]) => `${n(x)} ${n(y)}`).join('L')}Z`;
  switch (id) {
    case 'sun': {
      const core = starShape(16, c, c * 0.72, -90);
      return { ...core, d: core.d, width: size, height: size };
    }
    case 'asterisk': {
      const t = size * 0.17, parts: string[] = [];
      for (let i = 0; i < 3; i++) {
        const a = (i * 60 - 90) * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a), px = -dy * t / 2, py = dx * t / 2;
        parts.push(poly([[c - dx * c + px, c - dy * c + py], [c + dx * c + px, c + dy * c + py], [c + dx * c - px, c + dy * c - py], [c - dx * c - px, c - dy * c - py]]));
      }
      return { d: parts.join(''), width: size, height: size };
    }
    case 'flower': {
      const petals = 6, r = size * 0.27, parts: string[] = [];
      for (let i = 0; i < petals; i++) {
        const a = (i * 360) / petals * Math.PI / 180, cx = c + Math.cos(a) * (size * 0.23), cy = c + Math.sin(a) * (size * 0.23);
        parts.push(translateD(ellipseShape(r, r).d, cx - r, cy - r));
      }
      return { d: parts.join(''), width: size, height: size };
    }
    case 'burst': return starShape(12, c, c * 0.62, -90);
    case 'plus': { const t = size * 0.3; return { d: poly([[c - t / 2, 0], [c + t / 2, 0], [c + t / 2, c - t / 2], [size, c - t / 2], [size, c + t / 2], [c + t / 2, c + t / 2], [c + t / 2, size], [c - t / 2, size], [c - t / 2, c + t / 2], [0, c + t / 2], [0, c - t / 2], [c - t / 2, c - t / 2]]), width: size, height: size }; }
    case 'diamond': return { d: poly([[c, 0], [size, c], [c, size], [0, c]]), width: size, height: size };
    case 'arrow': return arrowShape(size, size * 0.62, size * 0.22);
    case 'spiral': {
      let d = '';
      for (let i = 0; i <= 90; i++) { const a = i * 0.28, r = (i / 90) * c * 0.95; d += `${i ? 'L' : 'M'}${n(c + Math.cos(a) * r)} ${n(c + Math.sin(a) * r)}`; }
      return { d, width: size, height: size };
    }
    case 'bolt': return { d: poly([[size * 0.58, 0], [size * 0.12, size * 0.56], [size * 0.46, size * 0.56], [size * 0.36, size], [size * 0.9, size * 0.38], [size * 0.55, size * 0.38]]), width: size, height: size };
    case 'leaf': return { d: `M${n(size * 0.08)} ${n(size * 0.92)}C${n(size * 0.02)} ${n(size * 0.4)} ${n(size * 0.4)} ${n(size * 0.02)} ${n(size * 0.96)} ${n(size * 0.06)}C${n(size * 0.98)} ${n(size * 0.6)} ${n(size * 0.6)} ${n(size * 0.98)} ${n(size * 0.08)} ${n(size * 0.92)}Z`, width: size, height: size };
    case 'heart': return { d: `M${n(c)} ${n(size * 0.92)}C${n(size * 0.05)} ${n(size * 0.55)} ${n(size * 0.0)} ${n(size * 0.2)} ${n(size * 0.28)} ${n(size * 0.1)}C${n(size * 0.42)} ${n(size * 0.05)} ${n(c)} ${n(size * 0.18)} ${n(c)} ${n(size * 0.28)}C${n(c)} ${n(size * 0.18)} ${n(size * 0.58)} ${n(size * 0.05)} ${n(size * 0.72)} ${n(size * 0.1)}C${n(size * 1.0)} ${n(size * 0.2)} ${n(size * 0.95)} ${n(size * 0.55)} ${n(c)} ${n(size * 0.92)}Z`, width: size, height: size };
    default: {
      const outer = ellipseShape(c, c), inner = ellipseShape(c * 0.58, c * 0.58);
      return { d: `${outer.d}${translateD(inner.d, c * 0.42, c * 0.42)}`, width: size, height: size };
    }
  }
  void rng;
}

/** A canvas-sized surface with a window cut out (even-odd): the photo shows through the hole. `hole` is placed at (x, y). */
export function surfaceWithHole(width: number, height: number, hole: Shape, x: number, y: number): Shape {
  return { d: `M0 0H${n(width)}V${n(height)}H0Z${translateD(hole.d, x, y)}`, width, height };
}

/** A rounded rectangle turned by `deg` around its centre, as a polygon in its own bounds (for tilted photo windows and stickers). */
export function tiltedRect(width: number, height: number, radius: number, deg: number): Shape {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2)), a = deg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const pts: Array<[number, number]> = [];
  const corners: Array<[number, number, number]> = [[r, r, 180], [width - r, r, 270], [width - r, height - r, 0], [r, height - r, 90]];
  for (const [cx, cy, start] of corners) {
    const steps = r ? 7 : 1;
    for (let k = 0; k <= steps; k++) { const t = (start + (90 * k) / steps) * Math.PI / 180; pts.push([cx + Math.cos(t) * r, cy + Math.sin(t) * r]); }
  }
  const rotated = pts.map(([px, py]) => { const dx = px - width / 2, dy = py - height / 2; return [dx * cos - dy * sin, dx * sin + dy * cos] as [number, number]; });
  const minX = Math.min(...rotated.map(p => p[0])), maxX = Math.max(...rotated.map(p => p[0])), minY = Math.min(...rotated.map(p => p[1])), maxY = Math.max(...rotated.map(p => p[1]));
  const d = rotated.map(([px, py], i) => `${i ? 'L' : 'M'}${n(px - minX)} ${n(py - minY)}`).join('') + 'Z';
  return { d, width: maxX - minX, height: maxY - minY };
}
