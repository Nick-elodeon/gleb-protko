/** Ported from Social Assist (server/carousel-pixel-qa.ts, G2): reads the rendered slide and asks for a safer look when copy is unreadable. */

import sharp from 'sharp';
import { canvasOf, type FontResolver, type LayoutElement, type SlideLayout } from '@/lib/content-core/carousel-layout';
import { contrastRatio } from '@/lib/content-core/carousel-theme';
import { roleOf, textGeometry } from '@/lib/content-core/carousel-design/layout-qa';
import type { LayoutQaEntry } from '@/lib/content-core/carousel-design/layout-qa';

// G2: the pixel gate. The layout QA (G1) reasons about geometry; this one looks at the rendered slide. It finds copy that cannot be
// read on what is actually behind it (a bright photo, a busy picture) and a slide that came out blank, then asks for the next
// safer look: a plate behind the copy, the DNA's safe variant, the best-matching template, the classic layout.

type Pixels = { data: Buffer; width: number; height: number; channels: number };
export type PixelIssue = { id: string; kind: 'contrast' | 'blank'; ratio?: number };
export type PixelReport = { ok: boolean; issues: PixelIssue[]; checked: number };

/** Readable text over a picture needs this contrast against the typical background, and half of it against the worst part. */
export const PIXEL_MIN_RATIO = 3;
export const PIXEL_MIN_WORST_RATIO = 1.8;

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
const parse = (color: string): [number, number, number] => { const v = color.replace('#', ''); return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)]; };
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export async function decodeSlide(png: Buffer): Promise<Pixels | null> {
  try {
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, channels: info.channels };
  } catch { return null; }
}

/** Text elements the gate reads: visible copy, labels and meta (decor such as ghost numerals is meant to be quiet). */
const readable = (element: LayoutElement): element is Extract<LayoutElement, { kind: 'text' }> => element.kind === 'text' && !element.hidden && !element.hollow && roleOf(element) !== 'decor' && element.text.trim().length > 0;

export function pixelQa(layout: SlideLayout, pixels: Pixels, fonts?: FontResolver): PixelReport {
  const canvas = canvasOf(layout), sx = pixels.width / canvas.width, sy = pixels.height / canvas.height;
  const issues: PixelIssue[] = [];
  // A slide that is one flat colour is a broken render.
  let sum = 0, sum2 = 0, n = 0;
  for (let i = 0; i < pixels.data.length; i += pixels.channels * 97) { const l = lum(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]); sum += l; sum2 += l * l; n++; }
  const mean = sum / Math.max(1, n);
  if (n > 50 && Math.sqrt(Math.max(0, sum2 / n - mean * mean)) < 1) issues.push({ id: 'canvas', kind: 'blank' });
  let checked = 0;
  for (const element of layout.elements) {
    if (!readable(element)) continue;
    const geometry = textGeometry(element, fonts);
    if (!geometry.rects.length) continue;
    const box = { x0: Math.min(...geometry.rects.map(r => r.x0)), y0: Math.min(...geometry.rects.map(r => r.y0)), x1: Math.max(...geometry.rects.map(r => r.x1)), y1: Math.max(...geometry.rects.map(r => r.y1)) };
    const [tr, tg, tb] = parse(element.fill);
    const lums: number[] = [], rgb: Array<[number, number, number]> = [];
    const x0 = Math.max(0, Math.floor((box.x0 - 6) * sx)), x1 = Math.min(pixels.width - 1, Math.ceil((box.x1 + 6) * sx));
    const y0 = Math.max(0, Math.floor((box.y0 - 6) * sy)), y1 = Math.min(pixels.height - 1, Math.ceil((box.y1 + 6) * sy));
    const stepX = Math.max(1, Math.floor((x1 - x0) / 120)), stepY = Math.max(1, Math.floor((y1 - y0) / 60));
    for (let y = y0; y <= y1; y += stepY) for (let x = x0; x <= x1; x += stepX) {
      const o = (y * pixels.width + x) * pixels.channels;
      const r = pixels.data[o], g = pixels.data[o + 1], b = pixels.data[o + 2];
      // The glyphs themselves (and their anti-aliasing) are not background.
      if (Math.abs(r - tr) + Math.abs(g - tg) + Math.abs(b - tb) < 90) continue;
      lums.push(lum(r, g, b)); rgb.push([r, g, b]);
    }
    if (lums.length < 24) continue;
    checked++;
    const order = lums.map((value, index) => [value, index] as const).sort((a, b) => a[0] - b[0]);
    const at = (q: number) => rgb[order[Math.min(order.length - 1, Math.floor(q * order.length))][1]];
    const opacity = element.opacity ?? 1;
    const effective = (bg: [number, number, number]) => hex(tr * opacity + bg[0] * (1 - opacity), tg * opacity + bg[1] * (1 - opacity), tb * opacity + bg[2] * (1 - opacity));
    const ratioOn = (bg: [number, number, number]) => contrastRatio(effective(bg), hex(...bg));
    const typical = ratioOn(at(0.5));
    const worst = Math.min(ratioOn(at(0.1)), ratioOn(at(0.9)));
    // Large display type needs less; the layout QA's own gate uses 3:1 for it too.
    if (typical < PIXEL_MIN_RATIO || worst < PIXEL_MIN_WORST_RATIO) issues.push({ id: element.id, kind: 'contrast', ratio: Math.round(Math.min(typical, worst * 1.6) * 100) / 100 });
  }
  return { ok: issues.length === 0, issues, checked };
}

/** A plate behind each failing text: dark under light text, light under dark text (opaque enough to carry it, soft enough to look designed). */
export function addPlates(layout: SlideLayout, ids: readonly string[], fonts?: FontResolver): SlideLayout {
  const out: LayoutElement[] = [];
  for (const element of layout.elements) {
    if (element.kind === 'text' && ids.includes(element.id)) {
      const geometry = textGeometry(element, fonts);
      if (geometry.rects.length) {
        const x0 = Math.min(...geometry.rects.map(r => r.x0)) - 18, y0 = Math.min(...geometry.rects.map(r => r.y0)) - 12;
        const x1 = Math.max(...geometry.rects.map(r => r.x1)) + 18, y1 = Math.max(...geometry.rects.map(r => r.y1)) + 12;
        const [r, g, b] = parse(element.fill);
        const light = lum(r, g, b) > 140;
        out.push({ id: `plate-${element.id}`.slice(0, 41), kind: 'rect', x: Math.round(x0), y: Math.round(y0), width: Math.round(x1 - x0), height: Math.round(y1 - y0), rx: 14, fill: light ? '#0B0B10' : '#FFFFFF', opacity: 0.78, qa: 'container' } as LayoutElement);
      }
    }
    out.push(element);
  }
  return { ...layout, elements: out };
}

export type GateStage = 'ok' | 'plate' | 'safe' | 'template' | 'classic' | 'unfixed' | 'skipped';
export type Candidate = { stage: Exclude<GateStage, 'ok' | 'skipped' | 'unfixed'>; layout: SlideLayout; qa?: LayoutQaEntry };
export type GateInput = {
  slide: number; layout: SlideLayout; png: Buffer; qa?: LayoutQaEntry;
  /** True for the house layout: its output is golden, so it is only reported on, never changed. */
  classic: boolean;
  render: (layout: SlideLayout) => Promise<Buffer>;
  /** Other looks to try, safest first (the DNA's safe variant, the best template, the classic layout). Built lazily. */
  alternatives: Array<() => Candidate | null>;
  fonts?: FontResolver;
};
export type GateResult = { layout: SlideLayout; png: Buffer; qa?: LayoutQaEntry; stage: GateStage; report: PixelReport };

const note = (qa: LayoutQaEntry | undefined, slide: number, report: PixelReport, stage: GateStage): LayoutQaEntry | undefined => {
  if (stage === 'ok' || stage === 'skipped') return qa;
  const base: LayoutQaEntry = qa ?? { slide, ok: true, issues: [], fixes: [] };
  const issues = [...base.issues, ...report.issues.slice(0, 4).map(issue => ({ code: `pixel-${issue.kind}`, severity: 'warn' as const, id: issue.id.slice(0, 60) }))].slice(0, 12);
  const fixes = stage === 'unfixed' ? base.fixes : [...base.fixes, { action: `pixel-${stage}`, id: report.issues.map(issue => issue.id).join(',').slice(0, 120) || 'canvas' }].slice(0, 12);
  return { ...base, issues, fixes };
};

/**
 * G2 for one rendered slide. Clean: nothing changes. Not clean: plates behind the failing copy; then the alternatives in order;
 * the first look that passes is used; when none does, the one with the fewest findings (the slide is never dropped).
 * The classic layout is only reported on. Never throws: a slide that cannot be decoded passes (nothing to judge).
 */
export async function gateSlide(input: GateInput): Promise<GateResult> {
  const pixels = await decodeSlide(input.png);
  if (!pixels) return { layout: input.layout, png: input.png, qa: input.qa, stage: 'skipped', report: { ok: true, issues: [], checked: 0 } };
  const first = pixelQa(input.layout, pixels, input.fonts);
  if (first.ok) return { layout: input.layout, png: input.png, qa: input.qa, stage: 'ok', report: first };
  if (input.classic) return { layout: input.layout, png: input.png, qa: note(input.qa, input.slide, first, 'unfixed'), stage: 'unfixed', report: first };
  let best: GateResult = { layout: input.layout, png: input.png, qa: note(input.qa, input.slide, first, 'unfixed'), stage: 'unfixed', report: first };
  const consider = async (stage: Candidate['stage'], layout: SlideLayout, qa: LayoutQaEntry | undefined): Promise<boolean> => {
    try {
      const png = await input.render(layout);
      const decoded = await decodeSlide(png);
      if (!decoded) return false;
      const report = pixelQa(layout, decoded, input.fonts);
      const result: GateResult = { layout, png, qa: note(qa ?? input.qa, input.slide, first, stage), stage, report };
      if (report.ok) { best = result; return true; }
      if (report.issues.length < best.report.issues.length) best = { ...result, qa: note(qa ?? input.qa, input.slide, report, 'unfixed') };
    } catch { /* this candidate cannot be drawn; try the next */ }
    return false;
  };
  const failing = first.issues.filter(issue => issue.kind === 'contrast').map(issue => issue.id);
  if (failing.length && await consider('plate', addPlates(input.layout, failing, input.fonts), input.qa)) return best;
  for (const build of input.alternatives) {
    let candidate: Candidate | null = null;
    try { candidate = build(); } catch { candidate = null; }
    if (candidate && await consider(candidate.stage, candidate.layout, candidate.qa)) return best;
  }
  return best;
}
