import { groupWords } from '@/lib/montage/grouping';
import type { Word } from '@/lib/montage/types';
import type { MontageDoc } from '@/lib/video-editor/doc';
import { wordsOnOutput } from '@/lib/video-editor/from-materials';
import type { VariantPlan } from './variants';

/**
 * A variant → the document of a GP video project (what `createProject` stores as version 1). The rendered MP4 carries the
 * cut only; the editor draws the brand captions on export, so the person can still change them.
 *  - captions on: every phrase as a caption card in the brand style;
 *  - no captions but a hook (recipe B): only the payoff sentence is shown, in the hook look, then captions are off;
 *  - neither: captions are off for the whole video (the words stay, for the transcript and later edits).
 * There are no overlays at all: no end card, no logo, no plaque at the end.
 */
type Defaults = { style: MontageDoc['style']; frame?: MontageDoc['frame'] };

export function variantDoc(plan: VariantPlan, sourceWords: readonly Word[], defaults: Defaults, opts: { duration: number; language: 'lv' | 'ru' | 'en' | null }): MontageDoc {
  const duration = Math.round(opts.duration * 1000) / 1000;
  const words = wordsOnOutput(plan.segments.map(s => ({ clip: 0, start: s.start, end: s.end })), [sourceWords as Word[]]).filter(w => w.end <= duration + 0.001);
  const look = defaults.style.hookLook && defaults.style.looks[defaults.style.hookLook] ? defaults.style.hookLook : undefined;
  let cards = groupWords(words, defaults.style.group as Parameters<typeof groupWords>[1]);
  let captionOff: Array<{ start: number; end: number }> = [];
  if (!plan.captions) {
    const hookWords = plan.hook ? plan.hook.text.split(/\s+/u).filter(Boolean).length : 0;
    const hookEnd = hookWords > 0 && words.length >= hookWords ? Math.min(duration, words[hookWords - 1].end + 0.05) : 0;
    if (hookEnd > 0) {
      cards = cards.map(c => (c.start < hookEnd && look ? { ...c, look } : c));
      if (hookEnd < duration - 0.05) captionOff = [{ start: +hookEnd.toFixed(3), end: duration }];
    } else if (words.length) captionOff = [{ start: 0, end: duration }];
  }
  return {
    duration, speechLanguage: opts.language ?? undefined, cuts: [], words: words as MontageDoc['words'], cards: cards as MontageDoc['cards'],
    overlays: [], zooms: [], captionOff, style: defaults.style, frame: defaults.frame ?? { format: 'reel', fit: 'cover', pan: 0.5 },
  } as MontageDoc;
}

/** The owner's rule, checked on every document before it is stored: no end card / logo plaque in a remix. */
export function assertNoEndCard(doc: Pick<MontageDoc, 'overlays'>): void {
  if (doc.overlays.some(o => o.kind === 'endcard')) throw new Error('REMIX_END_CARD_FORBIDDEN');
}
