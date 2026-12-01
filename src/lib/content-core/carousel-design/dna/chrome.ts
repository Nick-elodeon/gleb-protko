import { approximateTextWidth, elementBox } from '../../carousel-layout';
import { ellipsize, measureOf } from '../common';
import { mix } from '../theme';
import { bestTextOn } from '../../carousel-theme';
import type { Ground } from './colors';
import { Frame, W, type Box } from './frame';
import { Rng } from './seed';
import { arcsShape, arrowShape, blobShape, chevronShape, ellipseShape, glyphShape, rectShape, starShape, waveShape, translateD, type Shape } from './shapes';

const sizes = { small: 150, medium: 300, giant: 620 } as const;

/** Radius token of the shape language for a box of this height. */
export const radiusFor = (f: Frame, height: number) => f.dna.shape.radius >= 999 ? height / 2 : f.dna.shape.radius;

/** Hairline weight of the shape language (at least 2). */
export const strokeOf = (f: Frame) => f.dna.shape.stroke || 2;

// ---- header and footer -------------------------------------------------------------------------------------------------------------

export function logoInHeader(f: Frame) { return Boolean(f.input.logoAssetId) && (f.dna.chrome.logo === 'corner' || f.dna.chrome.logo === 'masthead'); }

/** Kicker (or brand name) on the left of the header row; the logo on the right when the DNA puts it there. */
export function header(f: Frame, o: { ink?: string; fill?: string; opacity?: number; align?: 'start' | 'middle' | 'end'; size?: number; ls?: number; x?: number; y?: number; width?: number; skipLogo?: boolean } = {}) {
  const ink = o.ink ?? f.g.ink, size = o.size ?? 24, ls = o.ls ?? 4;
  const logo = !o.skipLogo && logoInHeader(f);
  const room = o.width ?? (f.width - (logo ? 300 : 0));
  const text = ellipsize(f.kickerText(), room, f.measure(f.headFamily, 700, size, ls));
  const y = o.y ?? f.headerY, x = o.x ?? f.M;
  f.text('brand-name', text, o.align === 'middle' ? x + room / 2 : o.align === 'end' ? x + room : x, y, { size, weight: 700, fill: o.fill ?? ink, family: f.headFamily, ls, anchor: o.align, wrap: room + 20, maxLines: 1, opacity: o.opacity ?? 0.85, qa: 'text-label' });
  if (logo) f.logoEl({ x: (o.x !== undefined && o.width !== undefined ? o.x + o.width : W - f.M) - 260, y: y - 28, width: 260, height: 46 }, 'end');
  return { bottom: (o.y ?? f.headerY) + 20, textWidth: f.measure(f.headFamily, 700, size, ls)(text) };
}

function cueWidth(f: Frame) {
  if (f.last) return 0;
  return f.dna.chrome.swipeCue === 'arrow' ? 88 : f.dna.chrome.swipeCue === 'chevrons' ? 84 : 0;
}

/** Swipe cue: a round arrow, three chevrons, or an edge peek. The last slide has none. */
export function swipeCue(f: Frame, o: { cx?: number; cy?: number; fill?: string; ink?: string } = {}) {
  if (f.last || f.dna.chrome.swipeCue === 'none') return;
  const cue = f.dna.chrome.swipeCue;
  const flat = f.g.bg.toLowerCase() === f.pal.signal.toLowerCase();
  const signal = o.fill ?? (flat ? f.g.ink : f.pal.signal), on = o.ink ?? bestOn(signal);
  if (cue === 'arrow') {
    const cx = o.cx ?? W - f.M - 34, cy = o.cy ?? f.metaY - 10;
    f.circle('deco-next', cx, cy, 34, signal, { qa: 'obstacle' });
    const arrow = arrowShape(34, 24, 5);
    f.path('deco-next-a', arrow, cx - 17, cy - 12, { fill: on, qa: 'obstacle' });
  } else if (cue === 'chevrons') {
    const cx = o.cx ?? W - f.M - 30, cy = o.cy ?? f.metaY - 10;
    for (let i = 0; i < 3; i++) f.path(`deco-next-${'abc'[i]}`, chevronShape(18, 34, 7), cx - 30 + i * 20, cy - 17, { fill: signal, opacity: 0.45 + i * 0.27, qa: 'obstacle' });
  } else {
    const h = 150, y = (f.H - h) / 2 + 120;
    f.path('deco-next-peek', rectShape(22, h, 11, 0, 0, 11), W - 22, y, { fill: signal, qa: 'obstacle' });
    f.path('deco-next-peek-a', chevronShape(8, 16, 3), W - 17, y + h / 2 - 8, { fill: on, qa: 'obstacle' });
  }
}

/** Footer row: page numbering at the left, the brand mark (or name) at the right, the swipe cue at the far right. */
export function footer(f: Frame, o: { ink?: string; x?: number; rule?: boolean } = {}) {
  const ink = o.ink ?? f.g.ink, M = o.x ?? f.M, c = f.dna.chrome;
  const cue = cueWidth(f);
  if (o.rule ?? c.footer === 'split') f.rect('deco-foot-rule', M, f.geo.by(1204), W - M - f.M, 2, ink, { opacity: 0.25 });
  const logoRight = W - f.M - cue;
  const logoBox = { x: logoRight - 260, y: f.metaY - 32, width: 260, height: 46 };
  const logoInFooter = Boolean(f.input.logoAssetId) && !logoInHeader(f);
  const addrRoom = (logoInFooter ? logoBox.x : logoRight - 20) - M - 28;
  // numbering on the left; on the last slide the contact line replaces it
  numbering(f, ink, M);
  if (f.contact) f.text('brand-address', ellipsize(f.contact, Math.min(620, addrRoom), f.measure('Arial,sans-serif', 700, 26, 0)), M, f.metaY, { size: 26, weight: 700, fill: ink, family: 'Arial,sans-serif', wrap: 640, maxLines: 1, opacity: 0.9 });
  const centered = c.footer === 'center' && !logoInFooter && !f.contact;
  const brandX = centered ? W / 2 : logoRight;
  f.text('brand-footer', f.input.brandName, brandX, f.metaY, { size: 26, weight: 700, fill: ink, anchor: centered ? 'middle' : 'end', family: 'Arial,sans-serif', opacity: 0.92, hidden: logoInFooter || logoInHeader(f), wrap: 420, maxLines: 1 });
  if (logoInFooter) f.logoEl(logoBox, 'end');
  swipeCue(f);
}

export function numbering(f: Frame, ink: string, x: number) {
  const style = f.dna.chrome.numbering, i = f.index, total = f.total;
  const label = `${String(i + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
  const hide = Boolean(f.contact);
  const plain = (hidden: boolean) => f.text('counter', label, x, f.metaY, { size: 28, weight: 700, fill: ink, ls: 1, family: 'Arial,sans-serif', opacity: 0.8, hidden });
  if (hide || style === 'none' || style === 'ghost-numeral') { plain(true); return; }
  const signal = f.g.accent, track = mix(f.g.bg, ink, 0.22);
  const count = Math.min(total, 12);
  if (style === 'counter') { plain(false); return; }
  plain(true);
  if (style === 'bar') {
    const w = Math.min(280, count * 30), seg = (w - (count - 1) * 6) / count;
    for (let k = 0; k < count; k++) f.rect(`deco-bar-${k + 1}`, x + k * (seg + 6), f.metaY - 12, seg, 8, k <= Math.min(i, count - 1) ? signal : track, { rx: 4 });
  } else if (style === 'dots') {
    for (let k = 0; k < count; k++) {
      const active = k === Math.min(i, count - 1);
      f.circle(`deco-dot-${k + 1}`, x + 8 + k * 26, f.metaY - 10, active ? 9 : 6, active ? signal : track);
    }
  } else if (style === 'ring') {
    const r = 30, cx = x + r, cy = f.metaY - 10;
    f.path('deco-ring', ellipseShape(r, r), cx - r, cy - r, { stroke: track, strokeWidth: 4 });
    const pts: string[] = [];
    const sweep = Math.max(0.04, (i + 1) / total) * Math.PI * 2;
    for (let k = 0; k <= 36; k++) { const a = -Math.PI / 2 + (sweep * k) / 36; pts.push(`${k ? 'L' : 'M'}${(r + Math.cos(a) * r).toFixed(1)} ${(r + Math.sin(a) * r).toFixed(1)}`); }
    f.path('deco-ring-fill', { d: pts.join(''), width: r * 2, height: r * 2 }, cx - r, cy - r, { stroke: signal, strokeWidth: 4, cap: 'round' });
    f.text('deco-ring-n', String(i + 1), cx, cy + 8, { size: 22, weight: 700, fill: ink, anchor: 'middle', family: 'Arial,sans-serif', qa: 'decor' });
  } else if (style === 'tab') {
    f.rect('deco-tab', x, f.metaY - 36, 128, 48, signal, { rx: radiusFor(f, 48), qa: 'obstacle' });
    f.text('deco-tab-n', label, x + 64, f.metaY - 2, { size: 24, weight: 700, fill: bestTextOn(signal), ls: 1, anchor: 'middle', family: 'Arial,sans-serif', qa: 'decor' });
  } else if (style === 'ticker') {
    const w = Math.min(300, count * 24);
    f.rect('deco-tick-rail', x, f.metaY - 4, w, 2, track);
    for (let k = 0; k < count; k++) {
      const active = k === Math.min(i, count - 1);
      f.rect(`deco-tick-${k + 1}`, x + k * (w / (count - 1 || 1)) - (active ? 2 : 1), f.metaY - (active ? 24 : 16), active ? 4 : 2, active ? 22 : 14, active ? signal : track);
    }
  }
}


// ---- calls to action ---------------------------------------------------------------------------------------------------------------

/** The call to action in the DNA's style at (x, top). Returns its size, or undefined when the slide has none. */
export function cta(f: Frame, x: number, top: number, o: { height?: number; size?: number; ground?: Ground; maxWidth?: number; fill?: string; ink?: string; /** `x` is the centre line, not the left edge. */ center?: boolean } = {}) {
  if (!f.cta) return undefined;
  const g = o.ground ?? f.g, style = f.dna.chrome.cta;
  const height = o.height ?? 84, ls = 2;
  const pad = style === 'underline' ? 110 : style === 'arrow-circle' || style === 'ticket' ? height + 70 : 70;
  const MIN_SIZE = 20;
  // The label is never cut short and never wraps: the button is allowed to grow past the room offered (up to the content width) so that it fits at 20 px or more.
  const need = Math.ceil(f.measure(f.headFamily, 700, MIN_SIZE, ls)(f.cta)) + pad;
  const max = Math.min(f.width, Math.max(o.maxWidth ?? f.width, need));
  let size = o.size ?? 28;
  while (size > MIN_SIZE && f.measure(f.headFamily, 700, size, ls)(f.cta) > max - pad) size -= 1;
  const [padding, least]: [number, number] = ({ pill: [96, 220], block: [88, 220], underline: [70, 160], 'arrow-circle': [height + 64, 300], stamp: [84, 260], ticket: [height + 90, 320], outline: [92, 220] } as Record<string, [number, number]>)[style] ?? [120, 280];
  const planned = Math.min(max, Math.max(least, Math.round(f.measure(f.headFamily, 700, size, ls)(f.cta)) + padding));
  if (o.center) x = Math.round(W / 2 - planned / 2);
  else x = Math.min(x, Math.max(f.M, W - f.M - planned));
  const fill = o.fill ?? (g.bg.toLowerCase() === f.pal.signal.toLowerCase() || g.bg.toLowerCase() === f.pal.marker.toLowerCase() ? g.ink : f.pal.marker);
  const on = o.ink ?? bestOn(fill);
  const room = max - pad;
  const ctaText = ellipsize(f.cta, Math.max(120, room), f.measure(f.headFamily, 700, size, ls));
  const textW = f.measure(f.headFamily, 700, size, ls)(ctaText);
  const rx = radiusFor(f, height);
  const widthFor = (pad: number, min = 220) => Math.min(max, Math.max(min, Math.round(textW) + pad));
  const label = (cx: number, y: number, fillColor: string, anchor: 'middle' | 'start' = 'middle', rotate?: { deg: number; cx: number; cy: number }) =>
    f.text('cta-label', ctaText, cx, y, { size, weight: 700, fill: fillColor, family: f.headFamily, ls, anchor, wrap: max, maxLines: 1, qa: 'text-label', rotate });
  const baseline = top + height / 2 + size * 0.36;
  switch (style) {
    case 'pill': case 'block': {
      const w = widthFor(style === 'pill' ? 96 : 88);
      const r = style === 'pill' ? height / 2 : Math.min(rx, 16);
      if (f.dna.shape.shadow === 'hard-offset') f.rect('deco-cta-shadow', x + 8, top + 8, w, height, mix(g.bg, g.ink, 0.9), { rx: r });
      f.rect('cta-button', x, top, w, height, fill, { rx: r, qa: 'obstacle' });
      label(x + w / 2, baseline, on);
      return { width: w, height, bottom: top + height };
    }
    case 'underline': {
      const w = widthFor(70, 160);
      label(x, top + height / 2 + size * 0.2, g.ink, 'start');
      f.rect('cta-button', x, top + height / 2 + size * 0.2 + 14, w - 40, 4, fill === g.bg ? g.ink : g.accent, { qa: 'obstacle' });
      const arrow = arrowShape(34, 22, 4);
      f.path('deco-cta-arrow', arrow, x + w - 34, top + height / 2 - 6, { fill: g.accent, qa: 'decor' });
      return { width: w, height: height * 0.9, bottom: top + height / 2 + size * 0.2 + 22 };
    }
    case 'arrow-circle': {
      const w = widthFor(height + 64, 300);
      f.rect('cta-button', x, top, w, height, fill, { rx: height / 2, qa: 'obstacle' });
      label(x + (w - height) / 2 + 12, baseline, on);
      f.circle('deco-cta-ring', x + w - height / 2, top + height / 2, height / 2 - 10, on, { opacity: 0.18, qa: 'decor' });
      f.path('deco-cta-arrow', arrowShape(30, 22, 4), x + w - height / 2 - 15, top + height / 2 - 11, { fill: on, qa: 'decor' });
      return { width: w, height, bottom: top + height };
    }
    case 'stamp': {
      const w = widthFor(84, 260), a = -3, cx = x + w / 2, cy = top + height / 2;
      f.rect('deco-cta-shadow', x + 7, top + 7, w, height, mix(g.bg, g.ink, 0.85), { rx: 6, rotate: { deg: a, cx: cx + 7, cy: cy + 7 } });
      f.rect('cta-button', x, top, w, height, fill, { rx: 6, rotate: { deg: a, cx, cy }, qa: 'obstacle' });
      label(cx, baseline, on, 'middle', { deg: a, cx, cy });
      return { width: w, height, bottom: top + height + 6 };
    }
    case 'ticket': {
      const w = widthFor(height + 90, 320), notch = 13;
      const shape: Shape = { d: `M0 ${r(rx / 3)}Q0 0 ${r(rx / 3)} 0H${w - 8}Q${w} 0 ${w} 8V${height / 2 - notch}Q${w - notch * 1.3} ${height / 2} ${w} ${height / 2 + notch}V${height - 8}Q${w} ${height} ${w - 8} ${height}H${r(rx / 3)}Q0 ${height} 0 ${height - r(rx / 3)}V${height / 2 + notch}Q${notch * 1.3} ${height / 2} 0 ${height / 2 - notch}Z`, width: w, height };
      f.path('cta-button', shape, x, top, { fill, qa: 'obstacle' });
      f.path('deco-cta-perf', { d: `M${w - height + 8} 10V${height - 10}`, width: w, height }, x, top, { stroke: on, strokeWidth: 2, dash: [5, 6], opacity: 0.6, qa: 'decor' });
      label(x + (w - height) / 2 + 10, baseline, on);
      f.path('deco-cta-arrow', arrowShape(28, 20, 4), x + w - height / 2 - 6, top + height / 2 - 10, { fill: on, qa: 'decor' });
      return { width: w, height, bottom: top + height };
    }
    case 'outline': {
      const w = widthFor(92);
      f.path('cta-button', rectShape(w, height, rx), x, top, { stroke: g.ink, strokeWidth: 3, qa: 'obstacle' });
      label(x + w / 2, baseline, g.ink);
      return { width: w, height, bottom: top + height };
    }
    default: {
      // handle-tag: a small tag with a pointer
      const w = widthFor(120, 280), h = height - 8;
      f.path('cta-button', { d: `M0 ${h / 2}L${h / 2} 0H${w}V${h}H${h / 2}Z`, width: w, height: h }, x, top, { fill, qa: 'obstacle' });
      f.circle('deco-cta-hole', x + h / 2 - 4, top + h / 2, 6, g.bg, { qa: 'decor' });
      label(x + h / 2 + 14 + (w - h / 2 - 14) / 2 - 8, top + h / 2 + size * 0.36, on);
      return { width: w, height: h, bottom: top + h };
    }
  }
  function r(v: number) { return Math.round(Math.max(4, v)); }
}

// ---- grade, texture, motif, panorama ----------------------------------------------------------------------------------------------

/** The photo grade is a property of the layout background (`background.grade`, applied where the photo is composited), so there is nothing to draw here. */
export function grade(f: Frame) { void f; }

/** Texture over a box: film grain, paper, halftone, hatch or grid at the DNA's opacity. */
export function texture(f: Frame, box: Box = { x: 0, y: 0, width: W, height: f.H }, ground: Ground = f.g) {
  const m = f.dna.motif, kind = m.texture;
  if (kind === 'none') return;
  const ink = ground.dark ? '#FFFFFF' : '#000000';
  const seed = (f.brng.fork('tex').int(1, 9000));
  const op = m.textureOpacity;
  switch (kind) {
    case 'grain': f.pattern('tex-grain', 'grain', box, ink, 2.2, { seed, opacity: Math.min(0.7, op * 6) }); break;
    case 'paper': f.pattern('tex-paper', 'grain', box, ground.dark ? '#E8D9BE' : '#6B5B3E', 5, { seed, opacity: Math.min(0.6, op * 5) }); break;
    case 'halftone': f.pattern('tex-halftone', 'dots', box, ink, 14, { weight: 2.6, angle: 30, opacity: op * 1.6 }); break;
    case 'hatch': f.pattern('tex-hatch', 'lines', box, ink, 12, { weight: 1.2, angle: -45, opacity: op * 1.6 }); break;
    default: f.pattern('tex-grid', 'grid', box, ink, 54, { weight: 1, opacity: op * 1.8 }); break;
  }
}

/** Where the motif goes by the DNA's placement, for a given free box. The motif is anchored inside or across the box edge. */
export function motifZone(f: Frame, box: Box, size?: number): Box {
  const m = f.dna.motif;
  const s = size ?? sizes[m.scale];
  const mirror = f.dna.composition.mirror;
  switch (m.placement) {
    case 'edge': return { x: mirror ? box.x - s * 0.45 : box.x + box.width - s * 0.55, y: box.y + box.height / 2 - s / 2, width: s, height: s };
    // The last slide has no next slide to continue onto: there the motif stays inside instead of being cut by the edge.
    case 'seam': return { x: box.x + box.width - s * (f.last && box.x + box.width >= W - 1 ? 0.95 : 0.5), y: box.y + box.height * (f.index % 2 ? 0.2 : 0.62) - s / 2, width: s, height: s };
    case 'behind-type': return { x: box.x + box.width / 2 - s / 2, y: box.y + box.height / 2 - s / 2, width: s, height: s };
    default: return { x: mirror ? box.x - s * 0.12 : box.x + box.width - s * 0.88, y: box.y - s * 0.1, width: s, height: s };
  }
}

/** One seeded motif (the same family on every slide of the brand, its position and phase varying by slide). */
export function motif(f: Frame, zone: Box, o: { ground?: Ground; opacity?: number; color?: string; color2?: string; id?: string } = {}) {
  const m = f.dna.motif;
  if (m.kind === 'none') return;
  const g = o.ground ?? f.g, rng = f.brng.fork(`motif${f.index}`);
  const c1 = o.color ?? g.deco, c2 = o.color2 ?? (g.deco === f.pal.signal ? f.pal.signal2 : g.deco);
  const id = o.id ?? 'deco-motif';
  const s = Math.min(zone.width, zone.height);
  const op = o.opacity ?? 1;
  const at = (shape: Shape) => ({ x: zone.x + (zone.width - shape.width) / 2, y: zone.y + (zone.height - shape.height) / 2 });
  switch (m.kind) {
    case 'blob': {
      const blobRng = f.brng.fork(`blob${f.index % 3}`);
      const shape = blobShape(blobRng, s / 2, 0.2 + m.density * 0.04, 6 + m.density);
      const p = at(shape);
      f.path(id, shape, p.x, p.y, { fill: c1, fill2: c2, angle: 135, opacity: op });
      break;
    }
    case 'arcs': {
      const shape = arcsShape(s, 2 + m.density);
      const p = at(shape);
      f.path(id, shape, p.x, p.y, { stroke: c1, strokeWidth: Math.max(4, f.dna.shape.stroke * 2 || 5), opacity: op, rotate: f.dna.composition.mirror ? { deg: 90, cx: p.x + s / 2, cy: p.y + s / 2 } : undefined });
      break;
    }
    case 'stars': {
      const count = m.density + 1;
      for (let k = 0; k < count; k++) {
        const r = s * (k === 0 ? 0.36 : 0.14 + rng.range(0, 0.06));
        const shape = starShape(rng.pick([4, 5, 8]), r, r * rng.range(0.38, 0.5), -90 + rng.range(-12, 12), f.dna.shape.family === 'soft' || f.dna.shape.family === 'pill');
        const px = zone.x + (k === 0 ? zone.width * 0.45 - r : zone.width * rng.range(0.1, 0.85)), py = zone.y + (k === 0 ? zone.height * 0.5 - r : zone.height * rng.range(0.05, 0.9));
        f.path(`${id}-${k + 1}`, shape, px, py, { fill: k === 0 ? c1 : c2, opacity: op });
      }
      break;
    }
    case 'wave': {
      const rows = 2 + m.density, amp = Math.max(8, s * 0.04), period = Math.max(40, s * 0.17);
      for (let k = 0; k < rows; k++) {
        const shape = waveShape(Math.max(s, 160), amp, period);
        f.path(`${id}-${k + 1}`, shape, zone.x, zone.y + k * amp * 3.4, { stroke: k % 2 ? c2 : c1, strokeWidth: Math.max(4, f.dna.shape.stroke * 1.5 || 5), cap: 'round', opacity: op });
      }
      break;
    }
    case 'halftone': {
      const cols = 9 + m.density * 2, cell = s / cols;
      let d = '';
      for (let row = 0; row < cols; row++) for (let col = 0; col < cols; col++) {
        const t = Math.max(0, 1 - Math.hypot((col - cols * 0.78) / cols, (row - cols * 0.22) / cols) * 1.5);
        const r = cell * 0.5 * Math.max(0.12, t);
        if (r < 1.2) continue;
        const rr = Math.round(r * 10) / 10, cx = Math.round((col * cell + cell / 2 - rr) * 10) / 10, cy = Math.round((row * cell + cell / 2) * 10) / 10;
        d += `M${cx} ${cy}a${rr} ${rr} 0 1 0 ${rr * 2} 0a${rr} ${rr} 0 1 0 ${-rr * 2} 0Z`;
      }
      f.path(id, { d: d || 'M0 0Z', width: s, height: s }, zone.x, zone.y, { fill: c1, opacity: op });
      break;
    }
    case 'crosshair': {
      const half = s / 2, gap = s * 0.12;
      const d = `M${half} 0V${half - gap}M${half} ${half + gap}V${s}M0 ${half}H${half - gap}M${half + gap} ${half}H${s}`;
      f.path(id, { d, width: s, height: s }, zone.x, zone.y, { stroke: c1, strokeWidth: 3, opacity: op });
      f.path(`${id}-ring`, ellipseShape(s * 0.22, s * 0.22), zone.x + half - s * 0.22, zone.y + half - s * 0.22, { stroke: c1, strokeWidth: 3, opacity: op });
      break;
    }
    case 'stripes': f.pattern(id, 'lines', zone, c1, 22 - m.density * 3, { weight: 8 + m.density * 2, angle: f.dna.composition.mirror ? -45 : 45, opacity: Math.min(1, op), rx: f.dna.shape.radius >= 999 ? s / 2 : f.dna.shape.radius }); break;
    case 'rings': {
      const count = 2 + m.density;
      for (let k = 0; k < count; k++) {
        const r = (s / 2) * (1 - k / (count + 0.4));
        f.path(`${id}-${k + 1}`, ellipseShape(r, r), zone.x + s / 2 - r, zone.y + s / 2 - r, { stroke: k % 2 ? c2 : c1, strokeWidth: Math.max(3, f.dna.shape.stroke * 1.2 || 4), opacity: op });
      }
      break;
    }
    default: {
      const shape = glyphShape(m.glyph ?? 'burst', s, rng);
      const p = at(shape);
      const stroked = m.glyph === 'spiral';
      f.path(id, shape, p.x, p.y, { ...(stroked ? { stroke: c1, strokeWidth: 6, cap: 'round' as const } : { fill: c1 }), opacity: op, rotate: { deg: rng.range(-18, 18), cx: p.x + s / 2, cy: p.y + s / 2 } });
    }
  }
  void g;
}

/** Elements that continue across the swipe seam, drawn under the copy. */
export function panorama(f: Frame, o: { ground?: Ground } = {}) {
  const mode = f.dna.composition.panorama;
  if (mode === 'none' || f.total < 2) return;
  const g = o.ground ?? f.g, c = f.pal.signal;
  if (mode === 'line') {
    const y = f.geo.by(1196);
    f.rect('deco-pano', f.index === 0 ? f.M : 0, y, W - (f.index === 0 ? f.M : 0) - (f.last ? f.M : 0), 3, mix(g.bg, g.ink, 0.35));
    f.circle('deco-pano-dot', f.last ? W - f.M : f.index === 0 ? f.M : -100, y + 1.5, f.last || f.index === 0 ? 7 : 0.5, c);
  } else if (mode === 'band') {
    f.rect('deco-pano', 0, f.H - 16, W, 16, c);
  } else {
    // A blob that straddles each odd seam: the same disc, shifted by one slide width.
    const r = 250, rng = f.brng.fork('pano');
    for (let seam = f.index; seam <= f.index + 1; seam++) {
      if (seam < 1 || seam > f.total - 1 || seam % 2 === 0) continue;
      const gy = f.geo.my(380 + rng.int(0, 7) * 80 + (seam % 4) * 40);
      const cx = seam * W - f.index * W;
      f.circle('deco-pano-blob', cx, gy, r, c, { opacity: g.dark ? 0.22 : 0.16 });
    }
  }
}

/** Ghost numeral behind the copy (numbering style `ghost-numeral`). */
export function ghostNumeral(f: Frame, o: { x?: number; y?: number; size?: number; ground?: Ground; anchor?: 'start' | 'end' } = {}) {
  if (f.dna.chrome.numbering !== 'ghost-numeral') return;
  const g = o.ground ?? f.g, size = o.size ?? 520;
  f.text('deco-ghost', String(f.index + 1).padStart(2, '0'), o.x ?? W - f.M + 40, o.y ?? f.geo.by(1180), { size, weight: 700, fill: g.accent, family: f.lining(f.accentFamily ?? f.headFamily), ls: -10, anchor: o.anchor ?? 'end', opacity: g.dark ? 0.14 : 0.1, qa: 'decor', hollow: f.dna.type.numeralStyle === 'outline', strokeWidth: 3 });
}

/** Boxes of everything already placed that carries copy or must stay readable (headline, body, labels, buttons): decorations keep clear of these. */
export function copyBoxes(f: Frame): Box[] {
  return f.els.flatMap(element => {
    if (element.hidden) return [];
    const copy = element.kind === 'text' ? Boolean(element.qa?.startsWith('text-')) : element.qa === 'obstacle';
    return copy ? [elementBox(element, { width: W, height: f.H })] : [];
  });
}

/** The signature move, for the archetypes to place in a free zone (never over copy: obstacles are droppable by the layout QA). */
export function signature(f: Frame, zone: Box, o: { ground?: Ground } = {}) {
  const g = o.ground ?? f.g, s = f.dna.signature, c = f.pal.signal;
  switch (s) {
    case 'corner-brackets': {
      const inset = Math.max(22, f.M - 40), len = 64, t = 4;
      const x0 = inset, y0 = inset, x1 = W - inset, y1 = f.H - inset;
      const d = (x: number, y: number, dx: number, dy: number) => `M${x + dx * len} ${y}H${x}V${y + dy * len}`;
      f.path('deco-brackets', { d: [d(x0, y0, 1, 1), d(x1, y0, -1, 1), d(x0, y1, 1, -1), d(x1, y1, -1, -1)].join(''), width: W, height: f.H }, 0, 0, { stroke: g.accent, strokeWidth: t, cap: 'square', qa: 'decor' });
      break;
    }
    case 'cropped-initial': {
      const initial = (f.input.brandName.trim()[0] ?? 'A').toUpperCase();
      // A ghost letter is a flourish: it never sits behind or against copy (what is already placed), so where the zone is taken it is left out.
      const cx = zone.x + zone.width * 0.5;
      const size = Math.min(900, zone.height * 1.15), baseline = zone.y + zone.height;
      const taken = copyBoxes(f).some(box => box.x < cx + size * 0.4 && box.x + box.width > cx - size * 0.4 && box.y + box.height > baseline - size * 0.76 - 8 && box.y < baseline + 8);
      if (taken) break;
      f.text('deco-initial', initial, cx, baseline, { size, weight: 700, fill: g.accent, family: f.accentFamily ?? f.headFamily, anchor: 'middle', opacity: g.dark ? 0.16 : 0.12, qa: 'decor' });
      break;
    }
    case 'name-ticker': {
      const name = f.input.brandName.toUpperCase();
      // On a Stories canvas the ribbon sits just under the app's top bar, so its words stay readable.
      const y = f.geo.safeTop, h = 46;
      f.rect('deco-opt-ticker', 0, y, W, h, c, { qa: 'obstacle' });
      const one = `${name}   ·   `;
      const w = approximateTextWidth(one, 28);
      f.text('deco-opt-ticker-t', one.repeat(Math.ceil((W + 80) / Math.max(120, w * 0.8)) + 1), -20, y + 31, { size: 28, weight: 700, fill: f.pal.onSignal, family: f.headFamily, ls: 4, qa: 'decor' });
      break;
    }
    case 'dotted-leaders': {
      f.path('deco-leader', { d: `M0 0H${zone.width}`, width: zone.width, height: 4 }, zone.x, zone.y, { stroke: g.accent, strokeWidth: 4, dash: [0.1, 14], cap: 'round', qa: 'decor' });
      break;
    }
    case 'stamp-circle': {
      const r = Math.min(zone.width, zone.height) / 2;
      const cx = zone.x + zone.width / 2, cy = zone.y + zone.height / 2;
      f.circle('deco-opt-stamp', cx, cy, r, c, { qa: 'obstacle' });
      f.path('deco-opt-stamp-ring', ellipseShape(r - 10, r - 10), cx - r + 10, cy - r + 10, { stroke: f.pal.onSignal, strokeWidth: 2, dash: [4, 6], qa: 'decor' });
      f.text('deco-opt-stamp-i', (f.input.brandName.trim()[0] ?? 'A').toUpperCase(), cx, cy + r * 0.3, { size: r * 0.95, weight: 700, fill: f.pal.onSignal, family: f.accentFamily ?? f.headFamily, anchor: 'middle', qa: 'decor' });
      break;
    }
    case 'tape-label': {
      const label = ellipsize(f.kickerText(), 340, f.measure(f.headFamily, 700, 24, 3));
      const w = Math.min(420, f.measure(f.headFamily, 700, 24, 3)(label) + 56);
      // The tape is never cut by the canvas edge: it slides in until it fits (a tilt of 4° needs a few px more).
      const left = Math.max(28, Math.min(zone.x + 12, W - 28 - w)), cx = left + w / 2, cy = zone.y + 28;
      f.rect('deco-opt-tape', left, zone.y + 4, w, 52, f.pal.signal2, { rotate: { deg: -4, cx, cy }, qa: 'obstacle', opacity: 0.96 });
      f.text('deco-opt-tape-t', label, cx, cy + 9, { size: 24, weight: 700, fill: bestOn(f.pal.signal2), family: f.headFamily, ls: 3, anchor: 'middle', rotate: { deg: -4, cx, cy }, qa: 'decor' });
      break;
    }
    default: break; // outlined-numerals, marker-highlight, squiggle-underline, offset-echo act inside the type and numerals
  }
}

const bestOn = (hex: string) => bestTextOn(hex);

export { measureOf, Rng, blobShape };
