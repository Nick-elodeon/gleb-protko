/**
 * The captions of the document in another language (the same cards, times and montage; only the words on screen and the plaque texts
 * change, the spoken words stay in `raw`): one call to /translate. Used by the «Титры на языке» buttons and by «Сделать титры» when the
 * captions language differs from the speech and the server could not translate (the browser recognised, or «Перевести ещё раз»).
 */
import { applyCardTexts, applyPlaqueTexts, cardTexts, plaqueSlots, rememberTrack, shownLanguage } from "@/lib/video-editor/caption-text";
import type { MontageDoc } from "@/lib/video-editor/doc";

export type Translation = { lang: "lv" | "ru" | "en"; lines: string[]; extra: string[]; cards: number };

export async function fetchTranslation(projectId: string, doc: MontageDoc, lang: "lv" | "ru" | "en", consent: boolean, failed: string): Promise<Translation> {
  const cards = cardTexts(doc), pl = plaqueSlots(doc as { anims?: unknown });
  const r = await fetch(`/api/video/projects/${projectId}/translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lang, lines: cards, extra: pl.texts, consent }) });
  const j = await r.json().catch(() => ({})) as { lines?: string[]; extra?: string[]; error?: string };
  if (!r.ok || !Array.isArray(j.lines)) throw new Error(j.error ?? failed);
  return { lang, lines: j.lines, extra: j.extra ?? [], cards: cards.length };
}

/** Pure: the translation put into the document; null when its cards changed meanwhile (the lines no longer fit). */
export function applyTranslation(doc: MontageDoc, tr: Translation): MontageDoc | null {
  if (doc.cards.length !== tr.cards) return null;
  const pl = plaqueSlots(doc as { anims?: unknown });
  // the words on screen now are stored under their real language first, then the translation under its own
  const before = { ...doc, captionLanguage: shownLanguage(doc as never) ?? doc.captionLanguage } as MontageDoc;
  return rememberTrack(applyPlaqueTexts(applyCardTexts(rememberTrack(before as never) as MontageDoc, tr.lines, tr.lang), pl.slots, tr.extra) as never) as MontageDoc;
}
