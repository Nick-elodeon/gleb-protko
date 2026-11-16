/**
 * Fonts the editor can use (package C, rows 29–30). Pure: the same list feeds the picker, the preview (`@font-face`) and the
 * server render. Free fonts (SIL OFL 1.1 / Apache 2.0) with Cyrillic and Latvian diacritics ship with the app in
 * `assets/fonts/free/<dir>/`; a brand's own fonts are private files referenced from a layout by an alias `gpf-<8 hex>`.
 */
export type BundledFont = { family: string; dir: string; prefix: string; license: "OFL-1.1" | "Apache-2.0"; kind: "sans" | "serif" | "display" };

export const BUNDLED_FONTS: readonly BundledFont[] = [
  { family: "Manrope", dir: "Manrope", prefix: "Manrope", license: "OFL-1.1", kind: "sans" },
  { family: "Inter", dir: "Inter", prefix: "Inter", license: "OFL-1.1", kind: "sans" },
  { family: "Montserrat", dir: "Montserrat", prefix: "Montserrat", license: "OFL-1.1", kind: "sans" },
  { family: "Roboto", dir: "Roboto", prefix: "Roboto", license: "Apache-2.0", kind: "sans" },
  { family: "Open Sans", dir: "OpenSans", prefix: "OpenSans", license: "Apache-2.0", kind: "sans" },
  { family: "PT Sans", dir: "PTSans", prefix: "PTSans", license: "OFL-1.1", kind: "sans" },
  { family: "PT Serif", dir: "PTSerif", prefix: "PTSerif", license: "OFL-1.1", kind: "serif" },
  { family: "Lora", dir: "Lora", prefix: "Lora", license: "OFL-1.1", kind: "serif" },
  { family: "Playfair Display", dir: "PlayfairDisplay", prefix: "PlayfairDisplay", license: "OFL-1.1", kind: "serif" },
  { family: "Oswald", dir: "Oswald", prefix: "Oswald", license: "OFL-1.1", kind: "display" },
];

export const bundledFile = (f: BundledFont, weight: 400 | 700) => `${f.prefix}_${weight === 700 ? "700Bold" : "400Regular"}.ttf`;

/** First family of a CSS font-family list, without quotes. */
export function primaryFamily(css: string | undefined): string | undefined {
  const first = css?.split(",")[0]?.trim().replace(/^['"]|['"]$/gu, "");
  return first || undefined;
}
export function bundledFont(css: string | undefined): BundledFont | undefined {
  const fam = primaryFamily(css)?.toLowerCase();
  return BUNDLED_FONTS.find((f) => f.family.toLowerCase() === fam);
}

const ALIAS = /^gpf-[0-9a-f]{8}$/u;
export const isBrandAlias = (family: string | undefined): boolean => Boolean(family && ALIAS.test(family));
export const cssFamilyOf = (family: string) => `${family}, sans-serif`;

/** Languages the brand writes in: a font is checked against all three. */
export const REQUIRED_CHARS = {
  latin: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:;!?%€+-–—/&@#()'\"«»„“”",
  latinExt: "ĀāČčĒēĢģĪīĶķĻļŅņŠšŪūŽž",
  cyrillic: "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя",
} as const;
export type Script = keyof typeof REQUIRED_CHARS;
export const SCRIPT_LABEL: Record<Script, string> = { latin: "латиница", latinExt: "латышские буквы", cyrillic: "кириллица" };

/** Text of a slide that the font must be able to draw: the characters of `text` missing from `covered`. */
export function missingFor(text: string, covered: (cp: number) => boolean): string {
  const out = new Set<string>();
  for (const ch of text) { if (/\s/u.test(ch)) continue; if (!covered(ch.codePointAt(0)!)) out.add(ch); }
  return [...out].join("");
}
