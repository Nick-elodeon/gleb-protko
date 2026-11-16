import type { Ctx } from './draw-util';
import { ICONS } from './icon-data';

export const ICON_NAMES = Object.keys(ICONS);

/** Draws a 24-unit stroke icon centred at (cx, cy) with the given pixel size. `progress` (0..1) draws the strokes in. */
export function drawIcon(ctx: Ctx, name: string, cx: number, cy: number, size: number, color: string, progress = 1) {
  const nodes = ICONS[name];
  if (!nodes) return;
  const k = size / 24;
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(k, k);
  ctx.strokeStyle = color; ctx.fillStyle = 'none'; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.globalAlpha *= Math.min(1, progress * 1.6);
  for (const [tag, a] of nodes) {
    const p = new Path2D();
    if (tag === 'path') p.addPath(new Path2D(String(a.d)));
    else if (tag === 'circle') p.arc(Number(a.cx), Number(a.cy), Number(a.r), 0, Math.PI * 2);
    else if (tag === 'ellipse') p.ellipse(Number(a.cx), Number(a.cy), Number(a.rx), Number(a.ry), 0, 0, Math.PI * 2);
    else if (tag === 'rect') p.roundRect(Number(a.x ?? 0), Number(a.y ?? 0), Number(a.width), Number(a.height), Number(a.rx ?? 0));
    else if (tag === 'line') { p.moveTo(Number(a.x1), Number(a.y1)); p.lineTo(Number(a.x2), Number(a.y2)); }
    else if (tag === 'polyline' || tag === 'polygon') {
      const pts = String(a.points).trim().split(/[\s,]+/u).map(Number);
      p.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
      if (tag === 'polygon') p.closePath();
    }
    ctx.stroke(p);
  }
  ctx.restore();
}
