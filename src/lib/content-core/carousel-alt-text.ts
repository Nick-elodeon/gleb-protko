import type { CarouselComposition } from './carousel-composition';

/** Instagram shows roughly the first 100 characters in some surfaces; keep stored text compact. */
export const ALT_TEXT_MAX = 300;
const DERIVED_MAX = 200;

type SlideCopy = Pick<CarouselComposition['slides'][number]['copy'], 'headline' | 'body'>;

function clip(text: string, max: number) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—]+$/u, '')}…`;
}

/**
 * Deterministic alt text from the slide's own copy. The copy is already in the carousel language,
 * so no translation or model call is needed. The headline always comes first.
 */
export function deriveSlideAlt(copy: SlideCopy) {
  const headline = copy.headline.replace(/\s+/gu, ' ').trim();
  const body = copy.body.replace(/\s+/gu, ' ').trim();
  const text = headline && body ? `${/[.!?…]$/u.test(headline) ? headline : `${headline}.`} ${body}` : headline || body;
  return clip(text, DERIVED_MAX);
}

/** The alt text to use for a slide: the stored one when present, otherwise derived. */
export function slideAlt(slide: { copy: SlideCopy & { alt?: string } }) {
  return slide.copy.alt?.trim() || deriveSlideAlt(slide.copy);
}

export function carouselAltTexts(composition: Pick<CarouselComposition, 'slides'>) {
  return composition.slides.map(slideAlt);
}

/** Store derived alt text on every slide that has none yet; existing text is never overwritten. */
export function withDerivedAlt(composition: CarouselComposition): CarouselComposition {
  return { ...composition, slides: composition.slides.map(slide => slide.copy.alt?.trim() ? slide : { ...slide, copy: { ...slide.copy, alt: deriveSlideAlt(slide.copy) } }) };
}

/**
 * Before the slide's text changes (SA compositionWithLayoutText): an alt text that is only the one derived from the OLD text is
 * dropped so it follows the new text; an alt the person wrote stays. Mutates `copy`.
 */
export function dropDerivedAlt(copy: SlideCopy & { alt?: string }): void {
  if (copy.alt !== undefined && copy.alt.trim() === deriveSlideAlt(copy)) delete copy.alt;
}
