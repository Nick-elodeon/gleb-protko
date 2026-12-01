import { capHeight, ellipsize } from '../../common';
import { cta, footer, header, panorama, signature, texture } from '../chrome';
import { Frame, W, type Fit } from '../frame';
import { descent, emitBody, emitHead, surfaceWithWindow, windowShape } from '../parts';

const pad2 = (i: number) => String(i).padStart(2, '0');
const heightOf = (fit: Fit) => capHeight(fit.size) + (fit.lines.length - 1) * fit.lh + descent(fit.size);

/**
 * A ruled report page: thin rules and column lines divide the slide into cells, a meta row (counter, site) heads the table, the
 * slide's figure stands in its own cell in poster size, the headline fills a row, the picture is a framed plate in the grid and the copy
 * sits in a cell ruled line by line like a ledger. Labels are set in a mono face, upper case.
 */
export function ledger(f: Frame) {
  const M = f.M, g = f.g, flip = f.dna.composition.mirror, full = W - 2 * M, v = f.variant;
  const ctaH = f.cta ? 76 : 0, hasBody = f.input.body.trim().length > 0;
  // GP: labels in the brand's own body face (a mono face is not part of the brand kit).
  const mono = f.bodyFamily;
  const y0 = f.top, bottom = f.bottom, rowPad = 22;
  const rad = Math.min(f.dna.shape.radius, 6);
  const initial = (f.input.brandName.trim()[0] ?? 'A').toUpperCase();
  const glyph = v === 'closing' ? initial : f.numeral ?? pad2(f.index + 1);
  const style = f.dna.type.numeralStyle;
  const numFamily = f.lining(style === 'serif-italic' ? (f.accentFamily ?? f.headFamily) : f.headFamily);
  const limit = v === 'hero' ? { display: 112, large: 94, medium: 78 } : { display: 100, large: 86, medium: 72 };

  // Hairlines are blended into the ground (they tint it, they are no surface): ruled lines under copy never count against its contrast.
  const blend = g.dark ? 'screen' as const : 'multiply' as const;
  const rule = (x: number, y: number, w: number, thick = 2) => f.rect('deco-rule', x, y, w, thick, g.ink, { opacity: thick > 3 ? 0.9 : 0.4, blend });
  const vrule = (x: number, ya: number, yb: number) => f.rect('deco-vrule', x, ya, 2, Math.max(0, yb - ya), g.ink, { opacity: 0.4, blend });
  const label = (id: string, text: string, x: number, y: number, anchor: 'start' | 'end', room: number) => {
    const m = f.measure(mono, 700, 20, 3);
    f.text(id, ellipsize(text, room, m), x, y, { size: 20, weight: 700, fill: g.ink, family: mono, ls: 3, anchor, wrap: Math.round(room) + 12, maxLines: 1, qa: 'text-label' });
  };
  /** The head of the table: counter at the left, the site (or the name) at the right. */
  const meta = (y: number) => {
    rule(M, y, full, 5);
    label('meta-count', `${pad2(f.index + 1)} / ${pad2(f.total)}`, M, y + 38, 'start', full * 0.4);
    label('meta-site', (f.input.site?.trim() || f.input.brandName).toUpperCase(), W - M, y + 38, 'end', full * 0.5);
    rule(M, y + 56, full);
    return y + 56;
  };
  const numWidth = (size: number) => f.measure(numFamily, 700, size, -size * 0.03)(glyph);
  /** The figure of the slide in its cell: as large as the cell allows. */
  const numeral = (x: number, top: number, maxW: number, maxH: number, anchor: 'start' | 'end' = 'start') => {
    let size = Math.min(440, Math.floor(maxH / 0.72));
    while (size > 80 && (numWidth(size) > maxW || capHeight(size) > maxH)) size -= 6;
    f.text('deco-numeral', glyph, anchor === 'end' ? x + maxW : x, top + capHeight(size), { size, weight: 700, fill: style === 'ghost' ? f.pal.signal : g.accent, family: numFamily, ls: -size * 0.03, anchor, qa: 'decor', hollow: style === 'outline', strokeWidth: 5, opacity: style === 'ghost' ? 0.55 : 1 });
  };
  /** Body copy in a ruled cell: a hairline under every line. */
  const ruledBody = (fit: Fit, x: number, top: number, wrap: number) => {
    const first = top + capHeight(fit.size);
    for (let k = 0; k < fit.lines.length; k++) f.rect('deco-line', x, first + k * fit.lh + Math.round(fit.size * 0.5), wrap, 1.5, g.ink, { opacity: 0.2, blend });
    return emitBody(f, fit, { x, top, wrap, bottom, maxLines: fit.lines.length });
  };
  const headFits = (wrap: number, lines: number, floor = 36) => f.headFits(wrap, lines, limit[f.dna.type.headlineClass], floor);
  const bodyFits = (wrap: number, lines: number) => hasBody ? f.bodyFits(wrap, lines, 32, 26) : [];

  /** The first of `tries` (the roomiest first) for which `fit` finds a pair that fits; the last one is let through to throw. */
  const roomy = <T,>(tries: readonly number[], fit: (room: number) => T): T => { for (let i = 0; i < tries.length - 1; i++) { try { return fit(tries[i]); } catch { /* less room for the picture */ } } return fit(tries[tries.length - 1]); };

  // ---- cover: figure | headline, a wide plate, the copy and the button in the last row --------------------------------------------------
  if (v === 'hero') {
    const ctaCell = ctaH ? Math.min(Math.round(full * 0.6), Math.max(Math.round(full * 0.36), Math.ceil(f.measure(f.headFamily, 700, 24, 2)(f.cta ?? '')) + 190)) : 0;
    const bodyW = ctaH ? full - ctaCell - 24 : full;
    const strip = 44;
    // The figure's cell narrows (and the picture shortens) when a long word needs the room for the headline.
    const tries: Array<[number, number]> = [[300, 0.3], [220, 0.3], [300, 0.2], [200, 0.2], [150, 0.13], [100, 0.13]];
    const [[, leftFrac], { head, body }] = roomy(tries.map((_, i) => i), i => {
      const [pm, lf] = tries[i], hw0 = full - Math.round(full * lf) - 36;
      return [tries[i], f.fitPair(headFits(hw0, 6), bodyFits(bodyW, 6), (h, b) => {
        const rowH = Math.max(heightOf(h), 170), last = Math.max(b ? heightOf(b) : 0, ctaH);
        return 56 + rowPad * 2 + rowH + strip + pm + rowPad * 2 + last <= bottom - y0;
      })] as const;
    });
    const leftW = Math.round(full * leftFrac), hx = M + leftW + 36, hw = full - leftW - 36;
    const rowH = Math.max(heightOf(head), 170), last = Math.max(body ? heightOf(body) : 0, ctaH);
    const headTop = y0 + 56 + rowPad, rowEnd = headTop + rowH + rowPad;
    const lastTop = bottom - last - rowPad, picTop = rowEnd + strip, picH = lastTop - rowPad - picTop;
    surfaceWithWindow(f, windowShape(f, 'rect', full, picH), M, picTop, { ground: g });
    texture(f, undefined, g); panorama(f);
    header(f);
    meta(y0);
    const fx = flip ? M + full - leftW : M, tx = flip ? M : hx;
    numeral(fx, headTop, leftW - 10, Math.min(rowH, 300));
    vrule(flip ? M + full - leftW - 18 : M + leftW + 18, y0 + 56, rowEnd);
    emitHead(f, head, { x: tx, top: headTop, wrap: hw, bottom: rowEnd, maxLines: 5 });
    rule(M, rowEnd, full);
    label('meta-fig', `${pad2(f.index + 1)}.1`, M, rowEnd + 31, 'start', full * 0.3);
    rule(M, picTop - 2, full);
    rule(M, picTop + picH + 2, full);
    if (body) ruledBody(body, M, lastTop, bodyW - 20);
    if (ctaH) cta(f, ctaH && body ? M + bodyW : M, lastTop + (last - ctaH) / 2, { height: ctaH - 4, size: 25, maxWidth: ctaCell });
    signature(f, { x: W - M - 120, y: picTop + 16, width: 100, height: 100 });
    footer(f);
    return;
  }

  // ---- bodyA: a tall plate in one column, rows of figure, headline and copy in the other -------------------------------------------------
  if (v === 'bodyA') {
    const cols: Array<[number, number]> = [[0.4, 200], [0.4, 150], [0.3, 150], [0.22, 100], [0.16, 100]];
    const [[picFrac, numMin], { head, body }] = roomy(cols.map((_, i) => i), i => {
      const [pf, nm] = cols[i], tw0 = full - Math.round(full * pf) - 40;
      return [cols[i], f.fitPair(headFits(tw0, 8), bodyFits(tw0, 10), (h, b) => 56 + nm + rowPad * 2 + heightOf(h) + rowPad * 2 + (b ? heightOf(b) + 8 : 0) + rowPad <= bottom - y0)] as const;
    });
    const picW = Math.round(full * picFrac), tw = full - picW - 40, tx = flip ? M : M + picW + 40, px = flip ? M + tw + 40 : M;
    const top = y0 + 56;
    surfaceWithWindow(f, windowShape(f, 'rect', picW, bottom - top - 2), px, top + 1, { ground: g });
    texture(f, undefined, g); panorama(f);
    header(f);
    meta(y0);
    const spare = bottom - y0 - 56 - rowPad * 2 - heightOf(head) - rowPad * 2 - (body ? heightOf(body) + 8 : 0) - rowPad;
    const numH = Math.max(numMin, Math.min(f.geo.sy(300), spare)), numTop = top + rowPad + 12;
    numeral(tx, numTop, tw, numH - 22, flip ? 'start' : 'start');
    const r1 = numTop + numH + rowPad * 0.5;
    rule(tx, r1, tw);
    const headTop = r1 + rowPad;
    emitHead(f, head, { x: tx, top: headTop, wrap: tw, bottom, maxLines: 7 });
    const r2 = headTop + heightOf(head) + rowPad;
    rule(tx, r2, tw);
    if (body) ruledBody(body, tx, r2 + rowPad, tw);
    vrule(flip ? px - 20 : px + picW + 19, top, bottom);
    if (ctaH) cta(f, tx, bottom - ctaH, { height: ctaH - 4, size: 25, maxWidth: tw });
    signature(f, { x: tx + tw - 100, y: numTop + 10, width: 100, height: 100 });
    footer(f);
    return;
  }

  // ---- bodyB: the headline spans the table, then figure and plate side by side, the copy ruled beneath ----------------------------------------
  if (v === 'bodyB') {
    const [, { head, body }] = roomy([280, 200, 130, 80], pm => [pm, f.fitPair(headFits(full, 4), bodyFits(full, 5), (h, b) => 56 + rowPad * 2 + heightOf(h) + 40 + pm + rowPad * 2 + (b ? heightOf(b) : 0) <= bottom - y0)] as const);
    const headTop = y0 + 56 + rowPad, headEnd = headTop + heightOf(head) + rowPad;
    const bodyH = body ? heightOf(body) : 0, bodyTop = bottom - bodyH - rowPad, rowTop = headEnd + 40, rowBottom = bodyTop - rowPad - 2;
    const rowH = rowBottom - rowTop, picW = Math.round(full * 0.56), numW = full - picW - 40;
    const px = flip ? M : M + full - picW;
    surfaceWithWindow(f, windowShape(f, 'rect', picW, rowH), px, rowTop, { ground: g });
    texture(f, undefined, g); panorama(f);
    header(f);
    meta(y0);
    emitHead(f, head, { x: M, top: headTop, wrap: full, bottom: headEnd, maxLines: 4 });
    rule(M, headEnd, full);
    label('meta-fig', `${pad2(f.index + 1)}.1`, flip ? M + picW + 40 : M, rowTop - 8, 'start', numW);
    numeral(flip ? M + picW + 40 : M, rowTop + 14, numW - 30, Math.min(rowH - 14, 300));
    vrule(flip ? M + picW + 19 : M + numW + 19, headEnd, bodyTop - rowPad);
    rule(M, rowBottom, full);
    if (body) ruledBody(body, M, bodyTop, full);
    signature(f, { x: flip ? M + picW + 40 : M, y: rowBottom - 130, width: 120, height: 120 });
    footer(f);
    return;
  }

  // ---- closing: headline beside a small plate, the copy ruled, the button in a filled cell ----------------------------------------------------
  const plateW = Math.round(full * 0.34), hw = full - plateW - 40, hx = flip ? M + plateW + 40 : M, px = flip ? M : M + hw + 40;
  const bodyRoom = full;
  const { head, body } = f.fitPair(headFits(hw, 6), bodyFits(bodyRoom, 4), (h, b) => 56 + rowPad * 2 + Math.max(heightOf(h), 260) + rowPad + (b ? heightOf(b) + rowPad * 2 : 0) + (ctaH ? ctaH + 56 : 0) <= bottom - y0);
  const headTop = y0 + 56 + rowPad, rowH = Math.max(heightOf(head), 260), rowEnd = headTop + rowH + rowPad;
  surfaceWithWindow(f, windowShape(f, 'rect', plateW, rowH), px, headTop, { ground: g });
  texture(f, undefined, g); panorama(f);
  header(f);
  meta(y0);
  emitHead(f, head, { x: hx, top: headTop, wrap: hw, bottom: rowEnd, maxLines: 6 });
  vrule(flip ? M + plateW + 19 : px - 21, y0 + 56, rowEnd);
  rule(M, rowEnd, full);
  if (body) ruledBody(body, M, rowEnd + rowPad, bodyRoom);
  const gapTop = rowEnd + rowPad + (body ? heightOf(body) : 0) + 44, gapBottom = (ctaH ? bottom - ctaH - 40 - 16 : bottom) - 30;
  if (gapBottom - gapTop >= 130) numeral(M, gapTop, full * 0.6, Math.min(gapBottom - gapTop, 360));
  if (ctaH) {
    const cy = bottom - ctaH - 40;
    f.rect('deco-cta-cell', M, cy - 16, full, ctaH + 56, f.pal.field.bg);
    cta(f, M + 28, cy + 4, { height: ctaH - 8, size: 26, ground: f.pal.field, maxWidth: full - 56 });
  }
  signature(f, { x: W - M - 120, y: rowEnd + rowPad, width: 100, height: 100 });
  footer(f);
}
