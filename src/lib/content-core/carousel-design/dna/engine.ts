import { slideLayout, type DefaultLayoutInput, type SlideLayout } from '../../carousel-layout';
import { fixLayout, qaEntry, type LayoutQaEntry, type LayoutQaReport } from '../layout-qa';
import { ARCHETYPE_BUILDERS } from './archetypes';
import { Frame } from './frame';
import { composeSafe } from './safe';
import type { Dna } from './types';

export type UniqueSlide = {
  layout: SlideLayout;
  qa: LayoutQaEntry;
  /** `normal`: the archetype's own variant. `safe`: the archetype failed QA and the opaque-plate variant was used. `failed`: even the safe variant has errors (the caller falls back to a template). */
  mode: 'normal' | 'safe' | 'failed';
  report: LayoutQaReport;
};

type Attempt = { layout: SlideLayout; report: LayoutQaReport };

function attempt(dna: Dna, input: DefaultLayoutInput, safe: boolean): Attempt | undefined {
  try {
    const frame = new Frame(dna, input, { safe });
    const grade = dna.photo.grade === 'natural' || frame.product ? undefined : dna.photo.grade;
    const background = { zoom: dna.photo.zoom, focusX: dna.photo.focus.x, focusY: dna.photo.focus.y, ...(grade ? { grade, gradeTint: frame.pal.signal } : {}) };
    if (safe) composeSafe(frame); else ARCHETYPE_BUILDERS[dna.composition.archetype](frame);
    const built = slideLayout.parse(frame.layout(background));
    return fixLayout(built, { fonts: input.fonts });
  } catch (error) {
    if (error instanceof Error && /^CAROUSEL_RENDER_(COPY_OVERFLOW|WORD_TOO_WIDE)$/u.test(error.message)) return undefined;
    throw error;
  }
}

const clean = (a: Attempt | undefined): a is Attempt => Boolean(a && a.report.ok && !a.report.issues.some(issue => issue.code === 'contrast'));

/**
 * Composes one slide from a DNA: the archetype's variant for the slide's place in the carousel, then the layout QA
 * (with its bounded auto-fix). On any error, overflow or contrast problem the archetype's safe variant (opaque plate, no
 * overlap risk) is used instead. Deterministic: the same DNA and slide always give the same layout.
 */
export function buildUniqueSlide(dna: Dna, input: DefaultLayoutInput, options: { forceSafe?: boolean } = {}): UniqueSlide {
  const slide = Math.min(20, Math.max(1, input.index + 1));
  const first = options.forceSafe ? undefined : attempt(dna, input, false);
  if (clean(first)) return { layout: first.layout, qa: qaEntry(slide, first.report), mode: 'normal', report: first.report };
  const safe = attempt(dna, input, true);
  if (safe) {
    const ok = safe.report.ok && !safe.report.issues.some(issue => issue.code === 'contrast');
    return { layout: safe.layout, qa: qaEntry(slide, safe.report, { reason: first ? 'qa-failed' : 'overflow' }), mode: ok ? 'safe' : 'failed', report: safe.report };
  }
  throw new Error('CAROUSEL_RENDER_COPY_OVERFLOW');
}
