import { describe, expect, it } from 'vitest';
import { metricsFontResolver as bundledFontResolver } from '@/lib/content-core/font-metrics';
import { buildDefaultSlideLayout, CANVAS_FORMATS, layoutToSvg, slideLayout, type CanvasFormat, type LayoutElement, type SlideLayout } from '@/lib/content-core/carousel-layout';
import { SAMPLE_COPY, SAMPLE_KITS, sampleInput, type CopySet } from '@/lib/content-core/carousel-design/fixtures';
import { buildSlideLayoutWithQa } from '@/lib/content-core/carousel-design/index';
import type { SlideKind, SlidePosition, TemplateId } from '@/lib/content-core/carousel-design/ids';
import { checkLayout, fixLayout, layoutQaEntry, qaEntry, QA_MAX_STEPS, roleOf, textGeometry, truncateWideWords } from '@/lib/content-core/carousel-design/layout-qa';

const fonts = bundledFontResolver;
const layoutOf = (elements: LayoutElement[], format: CanvasFormat = '4:5'): SlideLayout => slideLayout.parse({ version: 1, ...(format === '4:5' ? {} : { canvas: CANVAS_FORMATS[format] }), background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements });
const text = (id: string, value: string, x: number, y: number, extra: Partial<Extract<LayoutElement, { kind: 'text' }>> = {}): LayoutElement => ({ id, kind: 'text', text: value, x, y, fontSize: 32, weight: 400, fill: '#FFFFFF', wrapWidth: 840, maxLines: 6, fontFamily: 'Manrope, sans-serif', ...extra }) as LayoutElement;
const codes = (layout: SlideLayout, options = {}) => checkLayout(layout, { fonts, contrast: false, ...options }).filter(issue => issue.severity === 'error').map(issue => `${issue.code}:${issue.id}${issue.other ? `>${issue.other}` : ''}`);
const BODY = 'Small businesses are moving Instagram planning into one single monthly session, saving hours every week and keeping the feed consistent. Here is why.';
const OWNER_COPY: CopySet = { ...SAMPLE_COPY['en-typical'], headline: 'Your month of posts, planned', body: BODY, accent: 'planned' };
/** Fills four lines, so the last lines sit beside the arrow whatever the card height. */
const FOUR_LINES = 'Small businesses are moving Instagram planning into one monthly session. Owners write every caption, schedule every story and answer comments in a single sitting. Here is why.';

describe('roles', () => {
  it('uses the explicit qa field and otherwise the id conventions', () => {
    expect(roleOf(text('headline', 'x', 0, 0))).toBe('text-headline');
    expect(roleOf(text('body', 'x', 0, 0))).toBe('text-body');
    expect(roleOf(text('counter', '01 / 05', 0, 0))).toBe('text-meta');
    expect(roleOf({ id: 'deco-next', kind: 'circle', cx: 0, cy: 0, r: 4, fill: '#000000' })).toBe('obstacle');
    expect(roleOf({ id: 'deco-dot-3', kind: 'circle', cx: 0, cy: 0, r: 4, fill: '#000000' })).toBe('decor');
    expect(roleOf({ id: 'bg-glow', kind: 'gradient', x: 0, y: 0, width: 9, height: 9, fill: '#000000', from: 1, to: 0, direction: 'down' })).toBe('decor');
    expect(roleOf({ id: 'panel-card', kind: 'rect', x: 0, y: 0, width: 9, height: 9, fill: '#000000' })).toBe('container');
    expect(roleOf(text('deco-number', '02', 0, 0, { fontSize: 560 }))).toBe('decor');
    expect(roleOf({ id: 'whatever', kind: 'rect', x: 0, y: 0, width: 9, height: 9, fill: '#000000', qa: 'obstacle' })).toBe('obstacle');
  });
  it('is optional and backward compatible in the layout schema', () => {
    expect(slideLayout.safeParse(buildDefaultSlideLayout({ headline: 'A', body: 'b', role: 'hook', strategy: 'typographic', brandName: 'B', colors: [], index: 0, total: 2, hasBackgroundImage: false })).success).toBe(true);
    expect(slideLayout.safeParse({ version: 1, background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: [{ id: 'a', kind: 'rect', x: 0, y: 0, width: 1, height: 1, fill: '#000000', qa: 'nonsense' }] }).success).toBe(false);
  });
});

describe('the reported bug: cover body under the round next-arrow (aurora)', () => {
  const input = (kind: SlideKind, body = BODY) => sampleInput({ kit: SAMPLE_KITS.madgrow, kind, position: 'cover', copy: { ...OWNER_COPY, body }, template: 'aurora', fonts, cta: false });
  const WORDS = 'Owners write every caption schedule every story and answer comments in a single sitting without switching tools or losing the brand voice across channels'.split(' ');
  /** The same widened body the old geometry produced: longer and longer copy until its lines reach the arrow. */
  function widened(kind: SlideKind) {
    for (let n = 0; n <= WORDS.length; n++) {
      const { layout: shipped } = buildSlideLayoutWithQa(input(kind, `${BODY} ${WORDS.slice(0, n).join(' ')}`));
      const wide = layoutOf(shipped.elements.map(element => element.id === 'body' && element.kind === 'text' ? { ...element, wrapWidth: element.wrapWidth! + 120, maxLines: 8 } : element));
      if (codes(wide).includes('text-obstacle:body>deco-next')) return { shipped, wide };
    }
    throw new Error('no body reaches the arrow');
  }

  it.each(['S', 'P'] as SlideKind[])('the shipped aurora cover %s keeps its copy clear of the arrow', kind => {
    for (const body of ['Small businesses are moving Instagram planning into one monthly session. Here is why.', BODY, `${BODY} ${WORDS.slice(0, 5).join(' ')}`]) {
      const { layout, qa } = buildSlideLayoutWithQa(input(kind, body));
      expect(layout.elements.some(element => element.id === 'deco-next' && !element.hidden)).toBe(true);
      expect(qa.fallback).toBeUndefined();
      expect(codes(layout)).toEqual([]);
    }
  });

  it.each(['S', 'P'] as SlideKind[])('is caught and repaired when the body spans the whole card again (%s, the pre-fix geometry)', kind => {
    const { wide } = widened(kind);
    const { layout, report } = fixLayout(wide, { fonts });
    expect(report.ok, JSON.stringify(report.issues)).toBe(true);
    expect(report.fixes.map(fix => fix.action)).toContain('narrow');
    expect(codes(layout)).toEqual([]);
    const arrow = layout.elements.find(element => element.id === 'deco-next');
    const fixedBody = layout.elements.find(element => element.id === 'body');
    if (arrow?.kind !== 'circle' || fixedBody?.kind !== 'text') throw new Error('arrow or body missing');
    for (const line of textGeometry(fixedBody, fonts).rects) if (line.y1 > arrow.cy - arrow.r - 16 && line.y0 < arrow.cy + arrow.r + 16) expect(line.x1).toBeLessThanOrEqual(arrow.cx - arrow.r - 16 + 0.5);
  });
});

describe('checks', () => {
  const card = (width = 960): LayoutElement => ({ id: 'panel-card', kind: 'rect', x: 60, y: 200, width, height: 700, fill: '#071018', rx: 40 });
  const arrow = (cx = 924, cy = 600): LayoutElement => ({ id: 'deco-next', kind: 'circle', cx, cy, r: 44, fill: '#7C5CFF', qa: 'obstacle' });

  it('flags copy running under a circular obstacle and keeps the 16 px gap', () => {
    const base = [card(), text('body', BODY, 120, 560)];
    expect(codes(layoutOf([...base, arrow()]))).toContain('text-obstacle:body>deco-next');
    const clear = layoutOf([card(), text('body', BODY, 120, 560, { wrapWidth: 700 }), arrow()]);
    expect(codes(clear)).toEqual([]);
    // 10 px from the arrow is still too close.
    const line = text('body', 'Short line', 120, 600, { wrapWidth: 900 });
    const end = line.kind === 'text' ? textGeometry(line, fonts).rects[0].x1 : 0;
    const near = layoutOf([card(), line, arrow(end + 44 + 10, 600)]);
    expect(codes(near)).toContain('text-obstacle:body>deco-next');
  });
  it('measures only the lines that sit beside the obstacle, not the whole block', () => {
    const lines = layoutOf([card(), text('body', BODY, 120, 300), arrow(924, 800)]);
    expect(codes(lines)).toEqual([]);
  });
  it('flags text over a button, logo or badge, but not over decoration', () => {
    const body = text('body', BODY, 120, 560);
    const over = (obstacle: LayoutElement) => codes(layoutOf([card(), body, obstacle]));
    expect(over({ id: 'cta-button', kind: 'rect', x: 120, y: 520, width: 300, height: 76, fill: '#FF0000' })).toContain('text-obstacle:body>cta-button');
    expect(over({ id: 'logo', kind: 'logo', assetId: 'logo0123456789', x: 600, y: 540, width: 300, height: 46 })).toContain('text-obstacle:body>logo');
    expect(over({ id: 'deco-sticker', kind: 'rect', x: 500, y: 520, width: 300, height: 90, fill: '#FF0000', rotate: { deg: -6, cx: 650, cy: 565 } })).toContain('text-obstacle:body>deco-sticker');
    expect(over({ id: 'deco-glow-disc', kind: 'circle', cx: 500, cy: 560, r: 300, fill: '#FF0000' })).toEqual([]);
    expect(over({ id: 'bg-glow', kind: 'gradient', x: 0, y: 0, width: 1080, height: 1350, fill: '#FF0000', from: 1, to: 0, direction: 'down' })).toEqual([]);
  });
  it('uses the true outline of a tilted badge, not its bounding box', () => {
    const badge: LayoutElement = { id: 'deco-sticker', kind: 'rect', x: 100, y: 200, width: 400, height: 90, fill: '#FF0000', rotate: { deg: 20, cx: 300, cy: 245 } };
    // The bounding box of the tilted badge reaches down to this corner, the badge itself does not.
    expect(codes(layoutOf([text('headline', 'W', 100, 330, { fontSize: 40, wrapWidth: 200, maxLines: 1 }), badge]))).toEqual([]);
  });
  it('keeps the footer row clear of the logo', () => {
    const logo: LayoutElement = { id: 'logo', kind: 'logo', assetId: 'logo0123456789', x: 676, y: 1214, width: 320, height: 46, align: 'end' };
    const centred = text('brand-address', 'MADGROW.LV  ·  Rīga · online', 540, 1246, { fontSize: 24, weight: 700, anchor: 'middle', wrapWidth: 800, maxLines: 1, fontFamily: 'Arial,sans-serif' });
    expect(codes(layoutOf([centred, logo]))).toContain('text-obstacle:brand-address>logo');
    expect(codes(layoutOf([text('brand-address', 'MADGROW.LV  ·  Rīga · online', 84, 1246, { fontSize: 24, weight: 700, wrapWidth: 600, maxLines: 1, fontFamily: 'Arial,sans-serif' }), logo]))).toEqual([]);
  });
  it('flags headline over body, and body over the kicker', () => {
    const layout = layoutOf([text('headline', 'Three lines of a very long headline wrapped around', 84, 300, { fontSize: 80, lineHeight: 86, weight: 700, wrapWidth: 600, maxLines: 8 }), text('body', BODY, 84, 420, { wrapWidth: 800 })]);
    expect(codes(layout)).toContain('text-text:headline>body');
    expect(codes(layoutOf([text('body', BODY, 84, 300), text('brand-name', 'KICKER', 84, 300, { fontSize: 24 })]))).toContain('text-obstacle:body>brand-name');
  });
  it('flags text outside the canvas, the safe area and its card', () => {
    expect(codes(layoutOf([text('body', BODY, 300, 400, { wrapWidth: 900, maxLines: 9 })]))).toContain('outside-canvas:body');
    expect(codes(layoutOf([text('body', BODY, 20, 400, { wrapWidth: 800 })]))).toContain('outside-safe:body');
    expect(codes(layoutOf([text('body', BODY, 100, 1340, { wrapWidth: 800 })]))).toEqual(expect.arrayContaining(['outside-safe:body']));
    expect(codes(layoutOf([card(500), text('body', BODY, 100, 400, { wrapWidth: 800 })]))).toContain('outside-container:body>panel-card');
  });
  it('uses the story safe zones on 9:16', () => {
    const body = text('body', BODY, 100, 150, { wrapWidth: 800 });
    expect(codes(layoutOf([body], '9:16'))).toContain('outside-safe:body');
    expect(codes(layoutOf([text('body', BODY, 100, 700, { wrapWidth: 800 })], '9:16'))).toEqual([]);
    expect(codes(layoutOf([text('body', BODY, 100, 1700, { wrapWidth: 800 })], '9:16'))).toContain('outside-safe:body');
  });
  it('flags overflow past the line limit and a word wider than the box', () => {
    expect(codes(layoutOf([text('body', BODY, 100, 400, { wrapWidth: 500, maxLines: 2 })]))).toContain('overflow-lines:body');
    expect(codes(layoutOf([text('headline', 'Pārkvalifikācijas', 100, 400, { fontSize: 120, weight: 700, wrapWidth: 300 })]))).toContain('word-too-wide:headline');
  });
  it('reports low contrast as a warning only', () => {
    const layout = layoutOf([{ id: 'base', kind: 'rect', x: 0, y: 0, width: 1080, height: 1350, fill: '#FFFFFF' }, text('body', 'Pale on white', 100, 400, { fill: '#EEEEEE' })]);
    const issues = checkLayout(layout, { fonts });
    expect(issues.some(issue => issue.code === 'contrast' && issue.severity === 'warn')).toBe(true);
    expect(fixLayout(layout, { fonts }).report.ok).toBe(true);
  });
  it('ignores hidden elements', () => {
    expect(codes(layoutOf([card(), text('body', BODY, 120, 560), { ...arrow(), hidden: true }]))).toEqual([]);
  });
  it('falls back to approximate widths without fonts', () => {
    expect(checkLayout(layoutOf([card(), text('body', BODY, 120, 560), arrow()]), { contrast: false }).some(issue => issue.code === 'text-obstacle')).toBe(true);
  });
});

describe('fix ladder', () => {
  const panel: LayoutElement = { id: 'panel-card', kind: 'rect', x: 60, y: 200, width: 960, height: 700, fill: '#071018', rx: 40 };
  const arrow = (cx = 924, cy = 600): LayoutElement => ({ id: 'deco-next', kind: 'circle', cx, cy, r: 44, fill: '#7C5CFF', qa: 'obstacle' });
  const actions = (report: { fixes: Array<{ action: string }> }) => report.fixes.map(fix => fix.action);

  it('narrows the box to reserve the obstacle column, then re-wraps', () => {
    const { layout, report } = fixLayout(layoutOf([panel, text('body', BODY, 120, 560, { maxLines: 8 }), arrow()]), { fonts });
    expect(report.ok).toBe(true);
    expect(actions(report)).toEqual(['narrow']);
    const body = layout.elements.find(element => element.id === 'body');
    expect(body?.kind === 'text' && body.wrapWidth).toBeLessThanOrEqual(924 - 44 - 16 - 120);
  });
  it('shrinks the type when narrowing alone would add a line the template does not allow', () => {
    const { layout, report } = fixLayout(layoutOf([panel, text('body', BODY, 120, 560, { maxLines: 3 }), arrow()]), { fonts });
    expect(report.ok, JSON.stringify(report.issues)).toBe(true);
    const body = layout.elements.find(element => element.id === 'body');
    expect(body?.kind === 'text' && body.fontSize).toBeLessThan(32);
    expect(body?.kind === 'text' && body.fontSize).toBeGreaterThanOrEqual(24);
  });
  it('shrinks stepwise when the obstacle cannot be narrowed around (it sits on the left)', () => {
    const left: LayoutElement = { id: 'deco-next', kind: 'circle', cx: 160, cy: 580, r: 44, fill: '#7C5CFF', qa: 'obstacle' };
    const { report } = fixLayout(layoutOf([panel, text('body', BODY, 140, 560, { maxLines: 8 }), left]), { fonts });
    expect(actions(report)).toContain('shrink');
  });
  it('moves the copy below the obstacle when narrowing and shrinking are not enough', () => {
    const bar: LayoutElement = { id: 'cta-button', kind: 'rect', x: 120, y: 420, width: 840, height: 76, fill: '#FF0000', qa: 'obstacle' };
    const { layout, report } = fixLayout(layoutOf([panel, bar, text('body', BODY, 120, 450, { maxLines: 6 })]), { fonts });
    expect(report.ok, JSON.stringify(report.issues)).toBe(true);
    expect(actions(report)).toContain('relocate');
    const body = layout.elements.find(element => element.id === 'body');
    expect(body?.kind === 'text' && textGeometry(body, fonts).rects[0].y0).toBeGreaterThanOrEqual(420 + 76 + 16 - 0.5);
  });
  it('hides a purely decorative obstacle as the last resort, never a functional one', () => {
    // The arrow fills the whole row: nothing narrower, smaller or moved can clear it inside the card.
    const huge: LayoutElement = { id: 'deco-next', kind: 'circle', cx: 540, cy: 560, r: 330, fill: '#7C5CFF', qa: 'obstacle' };
    const hidden = fixLayout(layoutOf([panel, text('body', BODY, 120, 560, { maxLines: 8 }), huge]), { fonts });
    expect(hidden.report.ok).toBe(true);
    expect(actions(hidden.report)).toContain('drop-obstacle');
    expect(hidden.layout.elements.find(element => element.id === 'deco-next')?.hidden).toBe(true);
    const logo: LayoutElement = { id: 'logo', kind: 'logo', assetId: 'logo0123456789', x: 100, y: 215, width: 880, height: 670 };
    const kept = fixLayout(layoutOf([panel, text('body', BODY, 120, 560, { maxLines: 8 }), logo]), { fonts });
    expect(kept.layout.elements.find(element => element.id === 'logo')?.hidden).toBeUndefined();
    expect(kept.report.ok).toBe(false);
    expect(kept.report.issues.some(issue => issue.code === 'text-obstacle')).toBe(true);
  });
  it('moves the lower of two overlapping texts and everything stacked under it', () => {
    const layout = layoutOf([panel, text('headline', 'A headline over two lines of the card', 120, 330, { fontSize: 80, lineHeight: 86, weight: 700, wrapWidth: 700, maxLines: 4 }), text('body', BODY, 120, 440, { maxLines: 6 }), { id: 'cta-button', kind: 'rect', x: 120, y: 600, width: 300, height: 76, fill: '#FF0000' }, text('cta-label', 'GO', 270, 650, { anchor: 'middle', wrapWidth: 300, maxLines: 1 })]);
    expect(codes(layout)).toContain('text-text:headline>body');
    const { layout: fixed, report } = fixLayout(layout, { fonts });
    expect(report.ok, JSON.stringify(report.issues)).toBe(true);
    const ctaBefore = layout.elements.find(element => element.id === 'cta-button');
    const ctaAfter = fixed.elements.find(element => element.id === 'cta-button');
    expect(ctaBefore?.kind === 'rect' && ctaAfter?.kind === 'rect' && ctaAfter.y >= ctaBefore.y).toBe(true);
  });
  it('shrinks a headline whose word cannot fit, never below the role minimum', () => {
    const layout = layoutOf([text('headline', 'Pārkvalifikācijas', 100, 400, { fontSize: 120, weight: 700, wrapWidth: 500, maxLines: 2 })]);
    const { layout: fixed, report } = fixLayout(layout, { fonts });
    const headline = fixed.elements[0];
    expect(headline.kind === 'text' && headline.fontSize).toBeGreaterThanOrEqual(44);
    expect(report.ok).toBe(headline.kind === 'text' && headline.fontSize > 44 ? true : report.ok);
  });
  it('is bounded and deterministic', () => {
    const impossible = layoutOf([panel, text('body', BODY.repeat(3), 120, 560, { maxLines: 2, wrapWidth: 200 })]);
    const a = fixLayout(impossible, { fonts }), b = fixLayout(impossible, { fonts });
    expect(a.report.steps).toBeLessThanOrEqual(QA_MAX_STEPS);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.report.ok).toBe(false);
    expect(fixLayout(impossible, { fonts }, 2).report.steps).toBeLessThanOrEqual(2);
  });
  it('leaves a clean layout untouched', () => {
    const clean = layoutOf([panel, text('body', 'Fine.', 120, 560)]);
    const { layout, report } = fixLayout(clean, { fonts });
    expect(layout).toEqual(clean);
    expect(report).toMatchObject({ ok: true, fixes: [], steps: 0 });
  });
  it('never invents or removes elements', () => {
    const before = layoutOf([panel, text('body', BODY, 120, 560, { maxLines: 8 }), arrow()]);
    expect(fixLayout(before, { fonts }).layout.elements.map(element => element.id)).toEqual(before.elements.map(element => element.id));
  });
});

describe('helpers', () => {
  it('cuts only the words that cannot fit', () => {
    const measure = (value: string) => value.length * 20;
    expect(truncateWideWords('short Pārkvalifikācijas ok', 200, measure)).toBe('short Pārkvalif… ok');
  });
  it('stores a small report without copy', () => {
    const entry = qaEntry(2, { ok: false, issues: [{ code: 'text-obstacle', severity: 'error', id: 'body', other: 'deco-next', detail: 'secret copy text' }], fixes: [{ step: 1, action: 'narrow', id: 'body', detail: 'wrap 840→700px' }], initialIssues: 1, steps: 1 }, { fallback: 'classic', reason: 'qa-failed' });
    expect(layoutQaEntry.safeParse(entry).success).toBe(true);
    expect(JSON.stringify(entry)).not.toContain('secret');
  });
});

// ---- property-style sweep: every template x kind x role x stress copy ----

const TEMPLATES: TemplateId[] = ['split-panel', 'float-card', 'aurora', 'steps', 'editorial', 'minimal', 'dark-premium', 'pop', 'gallery-frame'];
const KINDS: SlideKind[] = ['S', 'P', 'C'];
const POSITIONS: SlidePosition[] = ['cover', 'middle', 'closing'];
const STRESS: Record<string, { headline: string; body: string }> = {
  'very-long-headline': { headline: 'Why every small business should plan a whole month of Instagram posts in one single sitting and never panic again', body: BODY },
  'long-body': { headline: 'Your month of posts, planned', body: `${BODY} ${BODY}` },
  'lv-long-words': { headline: 'Apgaismojumsistēmu uzstādīšana veikaliem', body: 'Elektroiekārtu pārkvalifikācijas pakalpojumi uzņēmumiem un iedzīvotājiem visā Latvijā, bezmaksas konsultācijas un apkalpošana.' },
  'ru-long-words': { headline: 'Нанотехнологические решения для вашего бизнеса', body: 'Электрооборудование высокотехнологичных производственных предприятий и жизнеобеспечивающие системы управления.' },
  'empty-body': { headline: 'Planned', body: '' },
  'one-word': { headline: 'A', body: 'Short.' },
  'owner': { headline: OWNER_COPY.headline, body: OWNER_COPY.body },
};
const VARIANTS: Array<{ label: string; extra: { logo?: boolean; cta?: boolean; total?: number } }> = [{ label: 'plain', extra: {} }, { label: 'logo+cta', extra: { logo: true, cta: true } }, { label: 'single slide', extra: { total: 1 } }];

describe.each(TEMPLATES)('every layout of %s passes the layout QA', template => {
  it('has no copy under obstacles, no overlaps, nothing off canvas or card: fixed in place or the classic layout', () => {
    for (const [name, stress] of Object.entries(STRESS)) for (const kit of ['madgrow', 'light-cream']) for (const kind of KINDS) for (const position of POSITIONS) for (const variant of VARIANTS) {
      const copy: CopySet = { ...SAMPLE_COPY['en-typical'], ...stress, accent: stress.headline.split(' ')[0] };
      const input = sampleInput({ kit: SAMPLE_KITS[kit], kind, position, copy, template, fonts, ...variant.extra });
      const label = `${template} ${name} ${kit} ${kind} ${position} ${variant.label}`;
      let result: ReturnType<typeof buildSlideLayoutWithQa>;
      try { result = buildSlideLayoutWithQa(input); }
      catch (error) {
        // Copy that not even the classic layout can hold fails loudly (as before); it never ships broken.
        const { design: _design, ...plain } = input;
        expect((error as Error).message, label).toMatch(/^CAROUSEL_RENDER_(COPY_OVERFLOW|WORD_TOO_WIDE)$/u);
        expect(() => buildDefaultSlideLayout(plain), label).toThrow();
        continue;
      }
      expect(slideLayout.safeParse(result.layout).success, label).toBe(true);
      expect(() => layoutToSvg(result.layout, fonts), label).not.toThrow();
      expect(result.qa.slide, label).toBe(input.index + 1);
      if (result.qa.fallback) { expect(result.qa.fallback, label).toBe('classic'); expect(result.qa.reason, label).toBeTruthy(); }
      else expect(result.qa.ok, label).toBe(true);
      // The layout that is delivered never has copy over an obstacle, over other copy, off canvas, off its card or over its line limit.
      // The classic layout sets its button 6 px under the last baseline (a glyph descender at most); only real overlaps count there.
      const bad = checkLayout(result.layout, { fonts, contrast: false, ...(result.qa.fallback ? { minGap: -4, textGap: -4 } : {}) }).filter(issue => issue.severity === 'error');
      if (result.qa.fallback) expect(bad.filter(issue => issue.code === 'outside-canvas' || issue.code === 'text-obstacle' || issue.code === 'text-text'), label).toEqual([]);
      else expect(bad, label).toEqual([]);
    }
  }, 120000);
});

describe('classic stays the safe layout', () => {
  it('leaves the classic output byte-identical (check only, never rewritten)', () => {
    const input = sampleInput({ kit: SAMPLE_KITS.madgrow, kind: 'S', position: 'cover', copy: SAMPLE_COPY['en-typical'], fonts });
    const { design: _design, ...plain } = input;
    expect(JSON.stringify(buildSlideLayoutWithQa(input).layout)).toBe(JSON.stringify(buildDefaultSlideLayout(plain)));
  });
  it('cuts a word that cannot fit any layout instead of failing the carousel (fallback path only)', () => {
    const input = sampleInput({ kit: SAMPLE_KITS.madgrow, kind: 'S', position: 'middle', copy: { ...SAMPLE_COPY['lv-typical'], headline: 'Elektroiekārtupārkvalifikācijasuzņēmumuapkalpošanasbezmaksas', body: 'Īss teksts.' }, template: 'aurora', fonts });
    const result = buildSlideLayoutWithQa(input);
    expect(result.qa.fallback).toBe('classic');
    expect(result.qa.fixes.map(fix => fix.action)).toContain('truncate-word');
    expect(() => layoutToSvg(result.layout, fonts)).not.toThrow();
    // A plain classic request keeps failing loudly, as before.
    const { design: _design, ...plain } = input;
    expect(() => buildSlideLayoutWithQa(plain)).toThrow();
  });
});

// ---- other canvas formats: the same checks and fixes on 1:1 and 9:16 layouts ----

function synthetic(format: CanvasFormat, headline: string, body: string, withCta: boolean): SlideLayout {
  const { width, height } = CANVAS_FORMATS[format];
  const safeTop = format === '9:16' ? 300 : 120;
  const panelH = Math.min(height - safeTop - 300, 760);
  const elements: LayoutElement[] = [
    { id: 'base', kind: 'rect', x: 0, y: 0, width, height, fill: '#101820' },
    { id: 'panel-card', kind: 'rect', x: 60, y: safeTop, width: width - 120, height: panelH, fill: '#071018', rx: 40 },
    text('headline', headline, 120, safeTop + 140, { fontSize: 72, lineHeight: 78, weight: 700, wrapWidth: width - 240, maxLines: 4 }),
    ...(body ? [text('body', body, 120, safeTop + 140 + 4 * 78 + 20, { wrapWidth: width - 240, maxLines: 5 })] : []),
    { id: 'deco-next', kind: 'circle', cx: width - 130, cy: safeTop + panelH - 100, r: 44, fill: '#7C5CFF', qa: 'obstacle' },
    text('counter', '01 / 05', 84, height - 120, { fontSize: 28, wrapWidth: undefined, maxLines: undefined }),
  ];
  if (withCta) elements.push({ id: 'cta-button', kind: 'rect', x: 120, y: safeTop + panelH - 120, width: 320, height: 76, fill: '#7C5CFF', rx: 38 }, text('cta-label', 'START', 280, safeTop + panelH - 70, { anchor: 'middle', fontSize: 30, wrapWidth: 300, maxLines: 1 }));
  return layoutOf(elements, format);
}

describe.each(['4:5', '1:1', '9:16'] as CanvasFormat[])('canvas %s', format => {
  it.each(Object.entries(STRESS))('%s: no overlap with the arrow, counter or button after the fix', (_name, copy) => {
    const layout = synthetic(format, copy.headline, copy.body, true);
    const { layout: fixed, report } = fixLayout(layout, { fonts });
    const remaining = checkLayout(fixed, { fonts, contrast: false }).filter(issue => issue.severity === 'error' && (issue.code === 'text-obstacle' || issue.code === 'text-text' || issue.code === 'outside-canvas'));
    // Either clean, or the problem is reported (never silently shipped): the dispatcher then uses the classic layout.
    if (report.ok) expect(remaining).toEqual([]);
    else expect(report.issues.some(issue => issue.severity === 'error')).toBe(true);
    expect(report.steps).toBeLessThanOrEqual(QA_MAX_STEPS);
    expect(() => layoutToSvg(fixed, fonts)).not.toThrow();
  });
});

describe('big decorative type is an obstacle for other text', () => {
  // The report from the Madgrow closing slide: the kicker was drawn over the outlined «05» numeral.
  const numeral = (extra: Partial<Extract<LayoutElement, { kind: 'text' }>> = {}) => text('deco-art-numeral', '05', 56, 260, { fontSize: 270, weight: 700, hollow: true, strokeWidth: 4, qa: 'decor', letterSpacing: -16, ...extra });
  const kicker = text('kicker', 'СОЦСЕТИ ПОД КЛЮЧ', 56, 82, { fontSize: 22, weight: 700, qa: 'text-label' });

  it('reports a label over an outlined numeral, and a clear label passes', () => {
    const over = layoutOf([numeral(), kicker]);
    expect(codes(over)).toContain('text-obstacle:kicker>deco-art-numeral');
    const clear = layoutOf([numeral({ y: 480, fontSize: 200 }), kicker]);
    expect(codes(clear)).toEqual([]);
  });

  it('applies to the headline and body too, and to solid numerals', () => {
    const layout = layoutOf([numeral({ hollow: false }), text('headline', 'НАЧНИТЕ СЕГОДНЯ', 56, 200, { fontSize: 80, weight: 700, wrapWidth: 900, qa: 'text-headline' })]);
    expect(codes(layout).some(code => code.startsWith('text-obstacle:headline>deco-art-numeral'))).toBe(true);
  });

  it('ignores faint ghost numerals and small decorative text', () => {
    expect(codes(layoutOf([numeral({ opacity: 0.12 }), kicker]))).toEqual([]);
    expect(codes(layoutOf([numeral({ fontSize: 90, y: 200, hollow: false }), kicker]))).toEqual([]);
  });

  it('the fixer hides the numeral rather than shipping an overlap', () => {
    const { layout, report } = fixLayout(layoutOf([numeral(), kicker]), { fonts });
    expect(report.ok).toBe(true);
    expect(report.fixes.some(fix => fix.action === 'drop-obstacle' && fix.id.includes('deco-art-numeral'))).toBe(true);
    expect(layout.elements.find(element => element.id === 'deco-art-numeral')?.hidden).toBe(true);
  });
});
