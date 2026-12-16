/** Language of the public legal pages: ?lang= wins (Meta reviewers get ?lang=en), then Accept-Language, otherwise English. */
export const LEGAL_LANGS = ["ru", "lv", "en"] as const;
export type LegalLang = (typeof LEGAL_LANGS)[number];

export const isLegalLang = (v: unknown): v is LegalLang => typeof v === "string" && (LEGAL_LANGS as readonly string[]).includes(v);

/** First supported language of an Accept-Language header, by order of preference (q values), else null. */
export function fromAcceptLanguage(header: string | null | undefined): LegalLang | null {
  if (!header) return null;
  const items = header.split(",").map((part, i) => {
    const [tag, ...params] = part.trim().split(";");
    const q = Number(params.map((p) => p.trim()).find((p) => p.startsWith("q="))?.slice(2) ?? 1);
    return { lang: tag.trim().toLowerCase().slice(0, 2), q: Number.isFinite(q) ? q : 0, i };
  }).filter((x) => x.q > 0).sort((a, b) => b.q - a.q || a.i - b.i);
  for (const x of items) if (isLegalLang(x.lang)) return x.lang;
  return null;
}

export function resolveLegalLang(queryLang: string | string[] | null | undefined, acceptLanguage: string | null | undefined): LegalLang {
  const q = (Array.isArray(queryLang) ? queryLang[0] : queryLang)?.trim().toLowerCase();
  if (isLegalLang(q)) return q;
  return fromAcceptLanguage(acceptLanguage) ?? "en";
}
