import { tr } from "@/i18n/core";
import { lvDateAccusative } from "./date-text";

/** The calendar speaks the panel's two languages. */
export type EntryLanguage = "ru" | "lv";
export type CalKey = `cal.${string}`;
export type CalVars = Record<string, string | number>;

/** Stops after a sentence: "?." and ".." collapse into one mark. */
export const collapseStops = (text: string): string => text.replace(/([?!…])\.(?=\s|$)/gu, "$1").replace(/(?<!\.)\.\.(?!\.)/g, ".");

/**
 * One calendar text in the interface language (`src/messages/{ru,lv}/content.json`, keys `content.cal.*`; plurals are ICU).
 * A Latvian «uz {date}» takes the accusative: the dictionary asks for `{dateAcc}`, made here from `date`.
 */
export function calText(lang: EntryLanguage, key: CalKey, vars: CalVars = {}): string {
  const full = typeof vars.date === "string" ? { ...vars, dateAcc: lang === "lv" ? lvDateAccusative(vars.date) : vars.date } : vars;
  return collapseStops(tr(lang, `content.${key}`, full));
}

/**
 * Language of an entry title, for the `lang` attribute (hyphenation dictionary): Cyrillic means Russian, Latvian diacritics mean Latvian.
 * Anything else returns undefined, so the title keeps the page language.
 */
export function titleLang(title: string): "ru" | "lv" | undefined {
  if (/[Ѐ-ӿ]/.test(title)) return "ru";
  if (/[āčēģīķļņšūžĀČĒĢĪĶĻŅŠŪŽ]/.test(title)) return "lv";
  return undefined;
}
