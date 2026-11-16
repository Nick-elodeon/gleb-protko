import { clamp01, easeOut, easeOutBack, roundRect, wrapWords, type Ctx } from './draw-util';
import { drawIcon } from './icons';
import type { MontageStyle, Overlay, Rect } from './types';

const font = (style: MontageStyle, weight: number, px: number) => `${weight} ${px}px ${style.fontFamily}`;

function envelope(o: Overlay, t: number, enterDur = 0.28, exitDur = 0.2) {
  return { enter: clamp01((t - o.start) / enterDur), exit: clamp01((o.end - t) / exitDur), age: t - o.start, p: clamp01((t - o.start) / Math.max(0.1, o.end - o.start)) };
}

function chip(ctx: Ctx, style: MontageStyle, text: string, cx: number, y: number, px: number, color: string, s: number): Rect {
  ctx.save();
  ctx.font = font(style, 800, px);
  const w = ctx.measureText(text).width, padX = px * 0.7, h = px * 1.75;
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = color; roundRect(ctx, cx - w / 2 - padX, y, w + padX * 2, h, px * 0.45); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, cx, y + h / 2 + px * 0.04);
  ctx.restore();
  void s;
  return { x: cx - w / 2 - padX, y, w: w + padX * 2, h };
}

/** Slightly lighter accent for small labels on dark footage. */
function lighten(hex: string) {
  const n = parseInt(hex.slice(1), 16), mix = (c: number) => Math.min(255, Math.round(c + (255 - c) * 0.45));
  return `rgb(${mix(n >> 16)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
}

function tagLine(ctx: Ctx, style: MontageStyle, text: string, x: number, y: number, px: number, accent: string, align: 'left' | 'center', s: number) {
  ctx.save();
  ctx.font = font(style, 700, px); ctx.textBaseline = 'middle'; ctx.fillStyle = style.palette.text;
  const w = ctx.measureText(text.toUpperCase()).width;
  const barW = 34 * s, gap = 12 * s;
  const total = barW + gap + w;
  const left = align === 'center' ? x - total / 2 : x;
  ctx.fillStyle = accent; ctx.fillRect(left, y - 2 * s, barW, 4 * s);
  ctx.fillStyle = lighten(accent); ctx.textAlign = 'left'; ctx.fillText(text.toUpperCase(), left + barW + gap, y);
  ctx.restore();
  return { x: left, w: total };
}

/** Animated "light spectrum feeds a growing plant" diagram. p = 0..1 progress through the scene. */
function drawGrow(ctx: Ctx, W: number, H: number, p: number, s: number) {
  const cx = W / 2, barY = H * 0.30, barW = W * 0.42, baseY = H * 0.75, maxH = H * 0.3;
  const glow = ctx.createRadialGradient(cx, H * 0.58, 10, cx, H * 0.58, W * 0.75);
  glow.addColorStop(0, 'rgba(70,170,80,.30)'); glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
  const grow = easeOut(clamp01((p - 0.12) / 0.7));
  const barScale = 0.25 + 0.75 * easeOut(p / 0.18);
  const half = barW * barScale / 2;
  const topPlant = baseY - maxH * grow;
  // light cone
  ctx.save();
  for (let i = -3; i <= 3; i++) {
    const edge = Math.abs(i) === 3;
    ctx.globalAlpha = (edge ? 0.5 : 0.14) * clamp01(p / 0.2);
    ctx.strokeStyle = '#cfd8ff'; ctx.lineWidth = (edge ? 3 : 2) * s;
    ctx.beginPath(); ctx.moveTo(cx + (i / 3) * half, barY + 8 * s); ctx.lineTo(cx + i * 7 * s, topPlant); ctx.stroke();
  }
  ctx.restore();
  // LED bar
  const g = ctx.createLinearGradient(cx - half, 0, cx + half, 0);
  g.addColorStop(0, '#4f7bff'); g.addColorStop(0.35, '#b25bff'); g.addColorStop(0.5, '#ffffff'); g.addColorStop(0.7, '#ff6fb4'); g.addColorStop(1, '#4f7bff');
  ctx.save(); ctx.shadowColor = 'rgba(190,140,255,.9)'; ctx.shadowBlur = 24 * s;
  ctx.strokeStyle = g; ctx.lineWidth = 9 * s; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(cx - half, barY); ctx.lineTo(cx + half, barY); ctx.stroke(); ctx.restore();
  // stem
  const green = '#7CFF4F';
  ctx.save(); ctx.shadowColor = 'rgba(124,255,79,.8)'; ctx.shadowBlur = 18 * s;
  ctx.strokeStyle = green; ctx.lineWidth = 9 * s; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(cx, baseY); ctx.lineTo(cx, topPlant); ctx.stroke();
  // leaves
  [0.32, 0.52, 0.72].forEach((f, i) => {
    const leafP = clamp01((grow - f) / 0.22);
    if (leafP <= 0) return;
    const side = i % 2 === 0 ? -1 : 1, y = baseY - maxH * f, L = (70 + i * 14) * s * easeOutBack(leafP);
    ctx.beginPath(); ctx.moveTo(cx, y);
    ctx.quadraticCurveTo(cx + side * L * 0.7, y - L * 0.9, cx + side * L * 1.15, y - L * 0.3);
    ctx.quadraticCurveTo(cx + side * L * 0.6, y + L * 0.1, cx, y);
    ctx.fillStyle = 'rgba(100,230,70,.28)'; ctx.fill(); ctx.stroke();
  });
  ctx.restore();
  // light focus dot at the top of the plant
  ctx.save(); ctx.shadowColor = '#ffffff'; ctx.shadowBlur = 16 * s; ctx.fillStyle = '#fff'; ctx.globalAlpha = clamp01(p / 0.3);
  ctx.beginPath(); ctx.arc(cx, topPlant - 4 * s, 6 * s, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  // ground
  const gr = ctx.createLinearGradient(cx - W * 0.2, 0, cx + W * 0.2, 0);
  gr.addColorStop(0, 'rgba(124,255,79,0)'); gr.addColorStop(0.5, 'rgba(124,255,79,.8)'); gr.addColorStop(1, 'rgba(124,255,79,0)');
  ctx.fillStyle = gr; ctx.fillRect(cx - W * 0.2, baseY, W * 0.4, 3 * s);
}

/** Draws one overlay and returns its bounding box. Editing text/colour/position only changes the Overlay data. */
/** `bleed` is how far a full-bleed scene backdrop extends beyond the drawn area (the unsafe bands of the frame). */
export function drawOverlay(ctx: Ctx, W: number, H: number, o: Overlay, t: number, style: MontageStyle, bleed = { top: 0, bottom: 0 }): Rect {
  const { enter, exit, age, p } = envelope(o, t, o.kind === 'scene' ? 0.4 : 0.28, o.kind === 'scene' ? 0.35 : 0.2);
  const accent = o.accent ?? style.palette.accent;
  const s = (o.scale ?? 1) * W / 1080;
  const cx = o.x * W, cy = o.y * H;
  let rect: Rect = { x: cx, y: cy, w: 0, h: 0 };
  ctx.save();
  ctx.globalAlpha = easeOut(enter) * exit;
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';

  if (o.kind === 'hook') {
    const lines = o.text.split('\n');
    const big = 124 * s, small = 64 * s, tagPx = 21 * s;
    const slide = (1 - easeOut(enter)) * 50 * s;
    ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 14 * s;
    let y = cy;
    if (o.tag) tagLine(ctx, style, o.tag, cx + slide * 0.2, y, tagPx, accent, 'left', s);
    y += 30 * s;
    let maxW = 1;
    lines.forEach((ln, i) => {
      const px = i === 0 ? big : small;
      const stagger = clamp01((age - i * 0.09) / 0.26);
      ctx.save(); ctx.globalAlpha *= easeOut(stagger);
      ctx.font = font(style, 800, px); ctx.fillStyle = i === 0 ? accent : style.palette.text;
      y += px * (i === 0 ? 0.86 : 1.0);
      const x = cx - (1 - easeOut(stagger)) * 60 * s;
      ctx.fillText(ln, x, y); maxW = Math.max(maxW, ctx.measureText(ln).width);
      ctx.restore();
    });
    if (o.icon) {
      const ip = clamp01((age - 0.25) / 0.5);
      const ix = cx + maxW + 28 * s, iy = y - small * 0.4, size = 92 * s;
      ctx.save(); ctx.shadowColor = 'transparent'; ctx.globalAlpha *= ip;
      ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 2 * s; ctx.beginPath();
      ctx.moveTo(cx, y + 26 * s); ctx.quadraticCurveTo(cx + maxW * 0.5, y + 70 * s, ix - 10 * s, iy + 30 * s); ctx.stroke();
      drawIcon(ctx, o.icon, ix, iy, size, accent, ip); ctx.restore();
    }
    rect = { x: cx, y: cy - 10 * s, w: maxW + (o.icon ? 130 * s : 0), h: y - cy + 70 * s };
  } else if (o.kind === 'price') {
    const px = 150 * s, tagPx = 21 * s;
    const sc = 0.88 + 0.12 * easeOutBack(enter);
    ctx.translate(cx, cy); ctx.scale(sc, sc); ctx.translate(-cx, -cy);
    ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 18 * s;
    ctx.textAlign = 'center';
    ctx.font = font(style, 800, px);
    const w = ctx.measureText(o.text).width;
    if (o.tag) tagLine(ctx, style, o.tag, cx, cy - px * 0.98, tagPx, accent, 'center', s);
    ctx.textAlign = 'center'; ctx.font = font(style, 800, px); ctx.fillStyle = style.palette.text; ctx.fillText(o.text, cx, cy);
    let bottom = cy + px * 0.12;
    if (o.chip) {
      const c = chip(ctx, style, o.chip.toUpperCase(), cx, cy + px * 0.14, 28 * s, accent, s);
      bottom = c.y + c.h;
    } else { ctx.fillStyle = accent; ctx.fillRect(cx - w / 2, cy + px * 0.12, w, 6 * s); }
    rect = { x: cx - w / 2, y: cy - px * 1.0, w, h: bottom - (cy - px * 1.0) };
  } else if (o.kind === 'stat') {
    const valuePx = 120 * s, labelPx = 28 * s, pad = 36 * s;
    ctx.font = font(style, 800, valuePx);
    const vw = ctx.measureText(o.text).width;
    ctx.font = font(style, 600, labelPx);
    const lw = o.sub ? ctx.measureText(o.sub).width : 0;
    const w = Math.max(vw, lw) + pad * 2, h = valuePx * 0.9 + (o.sub ? labelPx * 1.9 : 0) + pad * 1.4;
    const slide = (1 - easeOut(enter)) * 40 * s;
    const x = cx - w / 2, y = cy - h / 2 + slide;
    ctx.fillStyle = style.palette.dark; roundRect(ctx, x, y, w, h, 24 * s); ctx.fill();
    ctx.strokeStyle = accent; ctx.lineWidth = 4 * s; ctx.stroke();
    ctx.textAlign = 'center';
    ctx.font = font(style, 800, valuePx); ctx.fillStyle = style.palette.text; ctx.fillText(o.text, cx, y + pad * 0.7 + valuePx * 0.8);
    if (o.sub) { ctx.font = font(style, 600, labelPx); ctx.fillStyle = accent; ctx.fillText(o.sub, cx, y + h - pad * 0.7); }
    rect = { x, y, w, h };
  } else if (o.kind === 'scene') {
    ctx.save();
    const bg = ctx.createRadialGradient(W / 2, H * 0.5, 20, W / 2, H * 0.5, H * 0.75);
    bg.addColorStop(0, '#0d2418'); bg.addColorStop(1, '#040807');
    ctx.fillStyle = bg; ctx.fillRect(0, -bleed.top, W, H + bleed.top + bleed.bottom);
    if ((o.diagram ?? 'grow') === 'grow') drawGrow(ctx, W, H, p, s);
    ctx.textAlign = 'center'; ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 10 * s;
    if (o.tag) tagLine(ctx, style, o.tag, W / 2, H * 0.085, 20 * s, accent, 'center', s);
    ctx.font = font(style, 800, 52 * s); ctx.fillStyle = style.palette.text;
    const title = wrapWords(ctx, o.text.split(/\s+/u), W * 0.86).map(l => l.join(' '));
    title.forEach((l, i) => ctx.fillText(l, W / 2, H * 0.125 + i * 56 * s));
    if (o.sub) { ctx.globalAlpha *= easeOut((p - 0.35) / 0.12); ctx.font = font(style, 600, 27 * s); ctx.fillStyle = 'rgba(255,255,255,.88)'; ctx.fillText(o.sub.toUpperCase(), W / 2, H * 0.125 + title.length * 56 * s + 14 * s); }
    ctx.restore();
    if (o.chip) { ctx.save(); ctx.globalAlpha *= easeOut((p - 0.5) / 0.2); ctx.font = font(style, 700, 24 * s); ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(255,255,255,.5)'; ctx.fillText(o.chip.toUpperCase(), W / 2, H * 0.915); ctx.restore(); }
    rect = { x: 0, y: 0, w: W, h: H };
  } else if (o.kind === 'iconlabel') {
    const size = 150 * s, label = 36 * s;
    const sc = 0.7 + 0.3 * easeOutBack(enter);
    ctx.translate(cx, cy); ctx.scale(sc, sc); ctx.translate(-cx, -cy);
    ctx.fillStyle = 'rgba(20,22,26,.78)'; roundRect(ctx, cx - size * 0.8, cy - size * 0.8, size * 1.6, size * 1.6, size * 0.4); ctx.fill();
    ctx.strokeStyle = accent; ctx.lineWidth = 4 * s; ctx.stroke();
    drawIcon(ctx, o.icon ?? 'circle-check', cx, cy, size, accent, clamp01((age - 0.05) / 0.45));
    ctx.font = font(style, 800, label); ctx.textAlign = 'center'; ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = 12 * s;
    const lines = wrapWords(ctx, o.text.toUpperCase().split(/\s+/u), W * 0.8).map(l => l.join(' '));
    ctx.fillStyle = style.palette.text;
    lines.forEach((l, i) => ctx.fillText(l, cx, cy + size * 0.8 + label * 1.3 + i * label * 1.15));
    rect = { x: cx - size * 0.8, y: cy - size * 0.8, w: size * 1.6, h: size * 1.6 + label * (1.6 + lines.length) };
  } else if (o.kind === 'list') {
    const items = o.text.split('\n').filter(Boolean);
    const px = 44 * s, rowH = px * 1.9, pad = 34 * s;
    ctx.font = font(style, 700, px);
    const textW = Math.max(...items.map(i => ctx.measureText(i).width));
    const w = textW + pad * 2 + px * 1.6, h = items.length * rowH + pad * 1.2;
    const x = cx - w / 2, y = cy - h / 2;
    ctx.fillStyle = style.palette.dark; roundRect(ctx, x, y, w, h, 24 * s); ctx.fill();
    ctx.strokeStyle = accent; ctx.lineWidth = 4 * s; ctx.stroke();
    items.forEach((it, i) => {
      const ip = clamp01((age - 0.15 - i * 0.35) / 0.3);
      ctx.save(); ctx.globalAlpha *= easeOut(ip);
      const ry = y + pad * 0.6 + i * rowH + rowH / 2;
      drawIcon(ctx, o.icon ?? 'circle-check', x + pad + px * 0.5, ry, px * 1.1, accent, ip);
      ctx.font = font(style, 700, px); ctx.fillStyle = style.palette.text; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(it, x + pad + px * 1.4 + (1 - easeOut(ip)) * 20 * s, ry);
      ctx.restore();
    });
    rect = { x, y, w, h };
  } else {
    // endcard: address (white) over site chip (accent).
    const addrPx = 66 * s, sitePx = 70 * s;
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 16 * s;
    ctx.font = font(style, 800, addrPx);
    const aw = ctx.measureText(o.text).width;
    const rise = (1 - easeOut(enter)) * 40 * s;
    ctx.fillStyle = style.palette.text; ctx.fillText(o.text, cx, cy + rise);
    let w = aw, h = addrPx;
    if (o.sub) {
      ctx.font = font(style, 800, sitePx);
      const sw = ctx.measureText(o.sub).width, padX = 34 * s, chipH = sitePx * 1.35;
      ctx.shadowColor = 'transparent';
      ctx.fillStyle = accent; roundRect(ctx, cx - sw / 2 - padX, cy + rise + addrPx * 0.35, sw + padX * 2, chipH, 16 * s); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillText(o.sub, cx, cy + rise + addrPx * 0.35 + chipH * 0.72);
      w = Math.max(aw, sw + padX * 2); h = addrPx * 0.35 + chipH + addrPx * 0.9;
    }
    rect = { x: cx - w / 2, y: cy + rise - addrPx, w, h };
  }
  ctx.restore();
  return rect;
}
