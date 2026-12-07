/**
 * Owner rule: a Russian word must never appear in a Latvian (or English) post, caption, slide or Threads text. The models mix languages
 * rarely but not never (a note «Заметка для сторис», a Russian word inside a Latvian sentence), and the existing checks only caught a text
 * that was MOSTLY Cyrillic. This is the one place that says «a foreign-script word is in the final text»; every writer's validation and the
 * quality check of hand-edited versions use it, so nothing with a leak is shown as finished.
 */
import type { Lang } from "@/lib/db/schema";

const CYRILLIC_WORD = /[\p{L}\p{M}\d-]*\p{Script=Cyrillic}[\p{L}\p{M}\d-]*/gu;

/** Cyrillic words in the given texts (deduplicated, as written). Empty for Russian text: Cyrillic is right there. */
export function cyrillicWords(lang: Lang, texts: ReadonlyArray<string | null | undefined>): string[] {
  if (lang === "ru") return [];
  const found = new Set<string>();
  for (const t of texts) for (const m of (t ?? "").matchAll(CYRILLIC_WORD)) found.add(m[0]);
  return [...found];
}

const LANGUAGE_NAME: Record<Lang, string> = { lv: "латышском", ru: "русском", en: "английском" };

/** Russian explanation for the person and for the model's redo; null when the text is clean. */
export function languageLeak(lang: Lang, texts: ReadonlyArray<string | null | undefined>): string | null {
  const words = cyrillicWords(lang, texts);
  if (!words.length) return null;
  return `в тексте на ${LANGUAGE_NAME[lang]} языке остались русские слова: ${words.slice(0, 5).map((w) => `«${w}»`).join(", ")}`;
}

/** Every text field a post writer produced, for `languageLeak`. */
export function postTexts(g: { caption?: string; hashtags?: string[]; coverTitle?: string; frames?: { fields: Record<string, string> }[] }): string[] {
  return [g.caption, ...(g.hashtags ?? []), g.coverTitle, ...(g.frames ?? []).flatMap((f) => Object.values(f.fields))].filter((x): x is string => typeof x === "string");
}
