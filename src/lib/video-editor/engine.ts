/** Pure editing operations on a montage project (what the editor buttons do). Every function returns a new project. */
import { groupWords } from "@/lib/montage/grouping";
import { markEmphasis } from "@/lib/montage/plan";
import { buildTimeMap, type CutRange, type TimeMap } from "@/lib/montage/time-map";
import { manualCutForSelection, captionOmissionForSelection, restoreCaptionWords, type ManualCutResult } from "@/lib/montage/transcript-selection";
import { DEFAULT_FRAME } from "@/lib/montage/frame";
import type { MontageProject, MontageStyle, Word, Overlay } from "@/lib/montage/types";
import type { MontagePlan } from "@/lib/montage/plan-schema";
import { applyPlan } from "@/lib/montage/plan-schema";
import { applyStyleTweak } from "@/lib/montage/style-tweak";
import type { MontageDoc } from "./doc";

export type SpeechLang = "lv" | "ru" | "en";

export function emptyProject(style: MontageStyle, duration: number): MontageProject {
  return { duration, cuts: [], words: [], cards: [], overlays: [], zooms: [], captionOff: [], style, frame: { ...DEFAULT_FRAME } };
}

/** New transcript: cards are rebuilt by the style's grouping. Cuts stay (they are time ranges), their word links are dropped. */
export function withWords(p: MontageProject, words: Word[], lang?: SpeechLang): MontageProject {
  const marked = markEmphasis(words.map((w, i) => ({ ...w, id: i })), p.style);
  return {
    ...p, words: marked, cards: groupWords(marked, p.style.group), speechLanguage: lang ?? p.speechLanguage, captionOmittedWordIds: [],
    cuts: (p.cuts ?? []).map((c) => ({ ...c, wordIds: undefined })),
  };
}

export const timeMapOf = (p: MontageProject): TimeMap | null => (p.cuts?.length ? buildTimeMap(p.duration, p.cuts) : null);
export const outputDuration = (p: MontageProject): number => timeMapOf(p)?.outputDuration ?? p.duration;

export function cutWords(p: MontageProject, anchorId: number, focusId: number, id: string): { project: MontageProject; result: ManualCutResult } {
  const result = manualCutForSelection(p.words, { anchorId, focusId }, p.duration, p.cuts ?? [], id);
  return { project: result.ok ? { ...p, cuts: [...(p.cuts ?? []), result.cut] } : p, result };
}
export const restoreCut = (p: MontageProject, id: string): MontageProject => ({ ...p, cuts: (p.cuts ?? []).filter((c) => c.id !== id) });
export const setCuts = (p: MontageProject, cuts: CutRange[]): MontageProject => ({ ...p, cuts });

/** «Исправить титр»: changes what is shown, never the audio or the cuts. */
export function fixCaptionWord(p: MontageProject, wordId: number, text: string): MontageProject {
  const t = text.replace(/\s+/gu, " ").trim();
  if (!t || t.includes(" ")) return p;
  return { ...p, words: p.words.map((w) => (w.id === wordId ? { ...w, text: t, raw: w.raw ?? w.text } : w)) };
}
export const omitCaptionWords = (p: MontageProject, ids: number[]): MontageProject => ({ ...p, captionOmittedWordIds: captionOmissionForSelection(p.captionOmittedWordIds, ids) });
export const showCaptionWords = (p: MontageProject, ids: number[]): MontageProject => ({ ...p, captionOmittedWordIds: restoreCaptionWords(p.captionOmittedWordIds, ids) });

/** Per-word styling: the chosen words get the brand accent colour in the captions (or lose it). The rules for numbers and brand terms no longer touch them. */
export function setWordEmphasis(p: MontageProject, ids: number[], on: boolean): MontageProject {
  const set = new Set(ids);
  return { ...p, words: p.words.map((w) => (set.has(w.id) ? { ...w, emphasis: on, emphasisSet: true } : w)) };
}

/** Look of one caption card (empty = the default look of the style). */
export function setCardLook(p: MontageProject, cardId: string, look: string | undefined): MontageProject {
  return { ...p, cards: p.cards.map((c) => (c.id === cardId ? { ...c, look: look && p.style.looks[look] ? look : undefined } : c)) };
}

/** Caption size and height for every look of the style: `size` is a factor of the look's own size, `y` the vertical centre (0.3..0.9). */
export function setCaptionBox(p: MontageProject, o: { sizeFactor?: number; y?: number }): MontageProject {
  const looks = Object.fromEntries(Object.entries(p.style.looks).map(([k, l]) => [k, {
    ...l, ...(o.sizeFactor ? { sizePct: Math.max(2, Math.min(14, +(l.sizePct * o.sizeFactor).toFixed(2))) } : {}), ...(o.y !== undefined ? { y: Math.max(0.3, Math.min(0.9, o.y)) } : {}),
  }]));
  return { ...p, style: { ...p.style, looks } };
}

export function setOverlays(p: MontageProject, overlays: Overlay[]): MontageProject {
  return { ...p, overlays: [...overlays].sort((a, b) => a.start - b.start).map((o, i) => ({ ...o, id: o.id || `o${i}` })) };
}
export function addOverlay(p: MontageProject, o: Omit<Overlay, "id">): MontageProject {
  const ids = new Set(p.overlays.map((x) => x.id));
  let n = p.overlays.length;
  while (ids.has(`o${n}`)) n++;
  return setOverlays(p, [...p.overlays, { ...o, id: `o${n}` }]);
}
export const patchOverlay = (p: MontageProject, id: string, patch: Partial<Overlay>): MontageProject =>
  setOverlays(p, p.overlays.map((o) => (o.id === id ? { ...o, ...patch } : o)));
export const removeOverlay = (p: MontageProject, id: string): MontageProject => ({ ...p, overlays: p.overlays.filter((o) => o.id !== id) });

/** The model's plan replaces plaques, zooms and caption pauses; style tweaks (if the brief asked) are applied too. */
export function adoptPlan(p: MontageProject, plan: MontagePlan): MontageProject {
  return applyStyleTweak(applyPlan(p, plan), plan.style).project;
}

export const toDoc = (p: MontageProject, extra: { music?: MontageDoc["music"]; template?: string } = {}): MontageDoc =>
  ({ ...p, cuts: p.cuts ?? [], ...(extra.music ? { music: extra.music } : {}), ...(extra.template ? { template: extra.template } : {}) }) as MontageDoc;
