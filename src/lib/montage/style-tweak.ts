import { GROUP_PRESETS, groupWords } from './grouping';
import { markEmphasis } from './plan';
import { readableOn } from './from-brand';
import { withAccent } from './styles';
import type { StyleTweak } from './style-tweak-schema';
import type { MontageProject } from './types';

export { StyleTweakSchema, type StyleTweak } from './style-tweak-schema';

/** Apply a tweak to a project: keeps accent readable, regroups caption cards when the grouping changes. */
export function applyStyleTweak(project: MontageProject, tweak: StyleTweak | undefined): { project: MontageProject; group?: string } {
  if (!tweak) return { project };
  let style = project.style;
  if (tweak.accent) style = withAccent(style, readableOn(tweak.accent, style.palette.dark));
  if (tweak.look && style.looks[tweak.look]) style = { ...style, defaultLook: tweak.look };
  if (tweak.emphasisTerms?.length) style = { ...style, emphasis: { ...style.emphasis, terms: [...new Set([...style.emphasis.terms, ...tweak.emphasisTerms.map(t => t.toLowerCase())])] } };
  let words = markEmphasis(project.words, style);
  let cards = project.cards;
  if (tweak.group) cards = groupWords(words, GROUP_PRESETS[tweak.group]);
  words = words.map(w => w);
  return { project: { ...project, style, words, cards }, group: tweak.group };
}
