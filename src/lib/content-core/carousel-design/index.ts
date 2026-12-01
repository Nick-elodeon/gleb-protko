import { approximateTextWidth, buildDefaultSlideLayout, slideLayout, type DefaultLayoutInput, type SlideLayout } from '../carousel-layout';
import type { DesignInput } from './common';
import { checkLayout, fixLayout, qaEntry, truncateWideWords, type LayoutQaEntry } from './layout-qa';
import { templateEntry } from './registry';
import { isUniqueDesign, type ResolvedDesign, type TemplateId } from './ids';
import { buildUniqueSlide } from './dna/engine';
import { generateDna } from './dna/generate';
import { parseDna } from './dna/schema';
import { TEMPLATE_DNAS } from './dna/templates';
import { distance } from './dna/vector';
import { TEMPLATE_IDS } from './ids';
import type { Dna } from './dna/types';

export type { DesignInput } from './common';
export { TEMPLATES, enabledTemplates, templateEntry } from './registry';
export { PALETTES, paletteById } from './palettes';
export { templateId, paletteId, resolvedDesign, designChoice, explicitDesign, type DesignChoice, type PaletteId, type ResolvedDesign, type TemplateId } from './ids';
export { themeFor } from './theme';
export { checkLayout, fixLayout, type LayoutQaEntry, type LayoutQaReport, type QaIssue } from './layout-qa';

/** A layout and what the layout QA found and did while building it (store it with the item, never show it as copy). */
export type SlideLayoutResult = { layout: SlideLayout; qa: LayoutQaEntry };

import { COPY_OVERFLOW } from './common';
const OVERFLOW = new Set(['CAROUSEL_RENDER_COPY_OVERFLOW', 'CAROUSEL_RENDER_WORD_TOO_WIDE']);

/**
 * The classic layout. When copy cannot be set at all because one word is wider than a line even at the smallest size,
 * that word is cut with an ellipsis (last resort, only on the fallback path) instead of failing the whole carousel.
 */
function classicLayout(input: DefaultLayoutInput, mayCut: boolean): { layout: SlideLayout; truncated: boolean } {
  try { return { layout: buildDefaultSlideLayout(input), truncated: false }; }
  catch (error) {
    if (!mayCut || !(error instanceof Error && OVERFLOW.has(error.message))) throw error;
    const widthOf = (weight: number, size: number, ls: number, upper: boolean) => {
      const font = input.fonts?.(undefined, weight);
      return (value: string) => { const text = upper ? value.toUpperCase() : value; return font ? font.measure(text, size, ls) : approximateTextWidth(text, size); };
    };
    const headline = truncateWideWords(input.headline, 900, widthOf(700, 52, -1, input.caps !== false));
    const body = truncateWideWords(input.body, 880, widthOf(400, 28, -1, false));
    if (headline === input.headline && body === input.body) throw error;
    return { layout: buildDefaultSlideLayout({ ...input, headline, body }), truncated: true };
  }
}

function classicResult(input: DefaultLayoutInput, slide: number, reason?: string, previous?: ReturnType<typeof fixLayout>['report']): SlideLayoutResult {
  // Only a layout that replaces a failed template may cut a word; a plain classic request keeps failing loudly, as before.
  const { layout, truncated } = classicLayout(input, Boolean(reason));
  // Classic is the known-safe layout: it is only checked (never rewritten), so its golden output cannot change.
  // Its button sits 6 px under the last baseline by design, so only real overlaps count here (a glyph-box slack of 4 px).
  const issues = checkLayout(layout, { fonts: input.fonts, contrast: false, minGap: -4, textGap: -4 });
  const report = previous ?? { ok: !issues.some(issue => issue.severity === 'error'), issues, fixes: [], initialIssues: issues.length, steps: 0 };
  if (!previous && issues.some(issue => issue.severity === 'error')) console.warn('carousel-layout-qa: classic layout has problems', slide, issues.map(issue => `${issue.code}:${issue.id}${issue.other ? `>${issue.other}` : ''}`).join(' '));
  return { layout, qa: qaEntry(slide, truncated ? { ...report, fixes: [...report.fixes, { step: 0, action: 'truncate-word', id: 'headline,body', detail: 'a word wider than a line was cut' }] } : report, reason ? { fallback: 'classic', reason } : {}) };
}

/**
 * Single entry point for slide layouts, with the layout QA result. Without a design, with `classic`, with an unknown or
 * disabled template, or whenever a template cannot fit the copy or its layout fails QA (copy under a button, off the
 * card or canvas, over other copy) after the bounded auto-fix, the unchanged house layout is returned: a carousel never
 * fails because of a template, and broken geometry never reaches the client.
 */
/** The enabled template whose look is closest to a DNA: what a «Unique» slide falls back to when it cannot be composed. */
export function bestTemplateFor(dna: Dna): TemplateId {
  let best: TemplateId = 'classic', bestDistance = Infinity;
  TEMPLATE_IDS.forEach((id, index) => {
    const vector = TEMPLATE_DNAS[index];
    if (id === 'classic' || !vector || !templateEntry(id)?.enabled) return;
    const gap = distance(dna, vector);
    if (gap < bestDistance) { best = id; bestDistance = gap; }
  });
  return best;
}

/**
 * «Unique»: composed by the DNA engine (its own safe variant is the first fallback). When even that fails, or the stored DNA
 * is unreadable, the slide is built by the best-matching template and, failing that, by the classic layout: safe variant,
 * then best template, then classic. A carousel never fails because of a design.
 */
function uniqueResult(input: DesignInput, design: Extract<ResolvedDesign, { template: 'unique' }>, slide: number): SlideLayoutResult {
  const { design: _design, ...rest } = input;
  void _design;
  let reason = 'unique-failed';
  let dna: Dna | undefined;
  try { dna = parseDna(design.dna).dna; } catch { reason = 'unique-bad-dna'; }
  if (dna) {
    try {
      const built = buildUniqueSlide(dna, rest, { forceSafe: design.safe });
      if (built.mode !== 'failed') return { layout: built.layout, qa: built.qa };
      reason = 'unique-qa-failed';
    } catch (error) {
      reason = error instanceof Error && error.message === COPY_OVERFLOW ? 'unique-overflow' : 'unique-error';
      if (reason === 'unique-error') console.warn('carousel-design: unique composition failed', error instanceof Error ? error.message : error);
    }
  }
  const template = design.fallback ?? bestTemplateFor(dna ?? generateDna({ brandId: rest.brandName, name: rest.brandName, colors: rest.colors }, {}));
  const entry = template !== 'classic' ? templateEntry(template) : undefined;
  if (entry?.build && entry.enabled) {
    try {
      const built = slideLayout.parse(entry.build({ ...rest, design: { template } }));
      const { layout, report } = fixLayout(built, { fonts: input.fonts });
      if (report.ok) return { layout, qa: qaEntry(slide, report, { fallback: 'template', reason }) };
    } catch { /* the classic layout below */ }
  }
  return classicResult(rest, slide, reason);
}

export function buildSlideLayoutWithQa(input: DesignInput): SlideLayoutResult {
  const { design, ...rest } = input;
  const slide = Math.min(20, Math.max(1, input.index + 1));
  if (isUniqueDesign(design)) return uniqueResult(input, design, slide);
  if (!design || design.template === 'classic') return classicResult(rest, slide);
  const entry = templateEntry(design.template);
  if (!entry?.build || !entry.enabled) return classicResult(rest, slide);
  let built: SlideLayout;
  try {
    built = slideLayout.parse(entry.build(input));
  } catch (error) {
    if (!(error instanceof Error && error.message === 'CAROUSEL_RENDER_COPY_OVERFLOW')) console.warn('carousel-design: template failed, using the classic layout', design.template, error instanceof Error ? error.message : error);
    return classicResult(rest, slide, error instanceof Error && error.message === 'CAROUSEL_RENDER_COPY_OVERFLOW' ? 'template-overflow' : 'template-failed');
  }
  const { layout, report } = fixLayout(built, { fonts: input.fonts });
  if (report.ok) return { layout, qa: qaEntry(slide, report) };
  console.warn('carousel-layout-qa: template layout failed QA, using the classic layout', design.template, slide, report.issues.filter(issue => issue.severity === 'error').map(issue => `${issue.code}:${issue.id}${issue.other ? `>${issue.other}` : ''}`).join(' '));
  return classicResult(rest, slide, 'qa-failed', report);
}

export function buildSlideLayout(input: DesignInput): SlideLayout {
  return buildSlideLayoutWithQa(input).layout;
}
