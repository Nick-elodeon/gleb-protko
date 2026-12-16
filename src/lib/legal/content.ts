import en from "./content/en.json";
import ru from "./content/ru.json";
import lv from "./content/lv.json";
import type { LegalLang } from "./lang";

export type Section = { h: string; p?: string[]; ul?: string[]; p2?: string[] };
export type Doc = { title: string; lead: string; sections: Section[] };
export type DeletionDoc = Doc & { statusTitle: string; statusOk: string; statusUnknown: string };
export type LegalContent = {
  ui: { language: string; privacy: string; terms: string; deletion: string; updated: string; regNo: string; vat: string; address: string; email: string; contents: string };
  privacy: Doc; terms: Doc; deletion: DeletionDoc;
};

const ALL: Record<LegalLang, LegalContent> = { en, ru, lv };
export const legalContent = (lang: LegalLang): LegalContent => ALL[lang];
export type LegalKind = "privacy" | "terms" | "deletion";
