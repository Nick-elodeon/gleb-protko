/**
 * Strings of the public zone shell. Russian is complete; lv/en fall back to Russian until the texts are translated
 * (4A/4B/4C add their page strings in their own folders the same way: `t(lang, key)`).
 */
export type PublicLang = "ru" | "lv" | "en";

const RU = {
  personal: "Ссылка личная — не пересылайте её.",
  sentTitle: "Спасибо, отправлено",
  sentText: "Мы получили ваш ответ и свяжемся с вами, если понадобится.",
  send: "Отправить",
  sending: "Отправляем…",
  required: "обязательно",
} as const;
export type PublicKey = keyof typeof RU;

const DICT: Record<PublicLang, Partial<Record<PublicKey, string>>> = { ru: RU, lv: {}, en: {} };

export const normLang = (v: unknown): PublicLang => (v === "lv" || v === "en" ? v : "ru");
export const t = (lang: PublicLang, key: PublicKey): string => DICT[lang][key] ?? RU[key];

/** Business brand on public pages: colour only in the wordmark and the main button (SPEC §3.19). */
export const PUBLIC_BRAND = {
  polar: { name: "Polar Recovery Club", short: "Polar", mark: "text-polar", button: "bg-polar hover:bg-polar/90", bar: "bg-polar" },
  homestory: { name: "HomeStory", short: "HomeStory", mark: "text-home", button: "bg-home hover:bg-home/90", bar: "bg-home" },
} as const;
export type PublicBusiness = keyof typeof PUBLIC_BRAND;
export const normBusiness = (v: unknown): PublicBusiness => (v === "homestory" ? "homestory" : "polar");
