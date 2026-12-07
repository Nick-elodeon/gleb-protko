"use client";
import { useLocale } from "@/i18n/provider";
import type { EntryLanguage } from "@/lib/content/cal/text";

/** The language of the calendar texts: the panel's interface language. */
export function useEntryLanguage(): { locale: EntryLanguage } {
  return { locale: useLocale() };
}
