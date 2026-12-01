/**
 * Geometry of SVG path data for the layout QA and the contrast gate (pure, no DOM).
 * Supports M L H V C S Q T Z in both cases; arcs (A) are not flattened, so a path with arcs is judged by its bounds instead.
 */
export type Pt = { x: number; y: number };

const COMMANDS = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/gu;

/** Flattened sub-paths (closed polygons) of the path data, or undefined when it holds arcs or cannot be read. */
export function flattenPath(d: string, steps = 12): Pt[][] | undefined {
  const polygons: Pt[][] = [];
  let current: Pt[] = [];
  let at: Pt = { x: 0, y: 0 }, start: Pt = { x: 0, y: 0 }, lastControl: Pt | undefined, lastKind = '';
  const flush = () => { if (current.length > 1) polygons.push(current); current = []; };
  for (const match of d.matchAll(COMMANDS)) {
    const command = match[1], relative = command === command.toLowerCase(), kind = command.toUpperCase();
    const numbers = (match[2].match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/giu) ?? []).map(Number);
    if (kind === 'A') return undefined;
    if (numbers.some(value => !Number.isFinite(value))) return undefined;
    const take = (count: number) => numbers.splice(0, count);
    const abs = (x: number, y: number): Pt => relative ? { x: at.x + x, y: at.y + y } : { x, y };
    if (kind === 'Z') { if (current.length) current.push({ ...start }); at = { ...start }; flush(); lastControl = undefined; lastKind = 'Z'; continue; }
    let first = true;
    while (numbers.length) {
      if (kind === 'M') {
        const [x, y] = take(2); if (y === undefined) return undefined;
        const p = abs(x, y);
        if (first) { flush(); start = p; current = [p]; } else current.push(p);
        at = p; lastControl = undefined;
      } else if (kind === 'L') {
        const [x, y] = take(2); if (y === undefined) return undefined;
        const p = abs(x, y); if (!current.length) current = [at]; current.push(p); at = p; lastControl = undefined;
      } else if (kind === 'H') {
        const [x] = take(1); const p = { x: relative ? at.x + x : x, y: at.y }; if (!current.length) current = [at]; current.push(p); at = p; lastControl = undefined;
      } else if (kind === 'V') {
        const [y] = take(1); const p = { x: at.x, y: relative ? at.y + y : y }; if (!current.length) current = [at]; current.push(p); at = p; lastControl = undefined;
      } else if (kind === 'C' || kind === 'S') {
        const args = take(kind === 'C' ? 6 : 4); if (args.length < (kind === 'C' ? 6 : 4)) return undefined;
        const c1 = kind === 'C' ? abs(args[0], args[1]) : (lastControl && /[CS]/u.test(lastKind) ? { x: 2 * at.x - lastControl.x, y: 2 * at.y - lastControl.y } : { ...at });
        const c2 = kind === 'C' ? abs(args[2], args[3]) : abs(args[0], args[1]);
        const p = kind === 'C' ? abs(args[4], args[5]) : abs(args[2], args[3]);
        if (!current.length) current = [at];
        for (let i = 1; i <= steps; i++) { const t = i / steps, u = 1 - t; current.push({ x: u ** 3 * at.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t ** 3 * p.x, y: u ** 3 * at.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t ** 3 * p.y }); }
        lastControl = c2; at = p;
      } else if (kind === 'Q' || kind === 'T') {
        const args = take(kind === 'Q' ? 4 : 2); if (args.length < (kind === 'Q' ? 4 : 2)) return undefined;
        const c = kind === 'Q' ? abs(args[0], args[1]) : (lastControl && /[QT]/u.test(lastKind) ? { x: 2 * at.x - lastControl.x, y: 2 * at.y - lastControl.y } : { ...at });
        const p = kind === 'Q' ? abs(args[2], args[3]) : abs(args[0], args[1]);
        if (!current.length) current = [at];
        for (let i = 1; i <= steps; i++) { const t = i / steps, u = 1 - t; current.push({ x: u * u * at.x + 2 * u * t * c.x + t * t * p.x, y: u * u * at.y + 2 * u * t * c.y + t * t * p.y }); }
        lastControl = c; at = p;
      } else return undefined;
      first = false;
    }
    lastKind = kind;
  }
  flush();
  return polygons.length ? polygons : undefined;
}

/** Even-odd (or non-zero for a single polygon) point-in-shape test over flattened sub-paths. */
export function pointInPolygons(polygons: Pt[][], point: Pt, evenodd: boolean): boolean {
  if (!evenodd) return polygons.some(polygon => inside(polygon, point));
  let count = 0;
  for (const polygon of polygons) if (inside(polygon, point)) count++;
  return count % 2 === 1;
}

function inside(polygon: Pt[], { x, y }: Pt) {
  let result = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) result = !result;
  }
  return result;
}

/** The placed outline of a path element: translated by x/y and rotated about its pivot. */
export function placedPolygons(element: { d: string; x: number; y: number; rotate?: { deg: number; cx: number; cy: number } }): Pt[][] | undefined {
  const flat = flattenPath(element.d);
  if (!flat) return undefined;
  const rad = (element.rotate?.deg ?? 0) * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  return flat.map(polygon => polygon.map(({ x, y }) => {
    const px = x + element.x, py = y + element.y;
    if (!element.rotate) return { x: px, y: py };
    const dx = px - element.rotate.cx, dy = py - element.rotate.cy;
    return { x: element.rotate.cx + dx * cos - dy * sin, y: element.rotate.cy + dx * sin + dy * cos };
  }));
}
