/**
 * Round 3 (14.12): «Проверьте перед одобрением» said «Текст у самого края — deco-opt-ticker-t»: the layer id of the layout. A check names the
 * element as a person sees it — «бегущая строка», «заголовок», «призыв»… — or «элемент на слайде N». Client-safe and pure.
 */
import { t } from "@/i18n";

const RULES: [RegExp, string][] = [
  [/ticker|marquee|running/i, "content.el.ticker"], [/plate|badge|tag|chip|label|sticker|pill/i, "content.el.plate"], [/sub-?title|subhead/i, "content.el.subtitle"],
  [/head(line|ing)?|title|\bh1\b/i, "content.el.headline"], [/cta|button|btn/i, "content.el.cta"], [/logo|brand-?mark/i, "content.el.logo"],
  [/counter|page-?num|index|pager/i, "content.el.counter"], [/price|cost/i, "content.el.price"], [/bullet|item|list|point/i, "content.el.bullet"],
  [/handle|user-?name|account/i, "content.el.handle"], [/photo|image|img|picture|bg|background/i, "content.el.photo"], [/body|text|copy|para|caption|desc/i, "content.el.text"],
];

/** A layer id («deco-opt-ticker-t», «plate-h1», «bullet-2») — not words a person wrote. */
export const looksLikeId = (value: string): boolean => /^[a-z0-9][a-z0-9_:.-]*$/i.test(value.trim()) && (/[-_:.]/.test(value) || /^[a-z]+\d*$/.test(value));

/** The element's name for a person; a detail that already is words stays as it is. */
export function elementName(value: string | null | undefined, slide?: number | null): string {
  const v = (value ?? "").trim();
  if (!v) return "";
  if (!looksLikeId(v)) return v;
  const hit = RULES.find(([re]) => re.test(v));
  return hit ? t(hit[1]) : slide ? t("content.el.onSlide", { n: slide }) : t("content.el.any");
}

/**
 * Round 6: a check line a person can act on. «Текст у самого края — бегущая строка» said what, not where or what to do; now:
 * «Бегущая строка почти у края слайда 2 — сдвиньте ближе к центру». Other checks: «{label} — {element}» as before (slide named once).
 */
export function issueText(i: { code: string; label: string; detail?: string | null; slide?: number | null }, opts: { withSlide?: boolean } = {}): string {
  const el = elementName(i.detail, i.slide);
  if (i.code === "SAFE_ZONE") {
    const who = el && el !== t("content.el.onSlide", { n: i.slide ?? 0 }) ? el : t("content.el.text");
    const what = who.charAt(0).toUpperCase() + who.slice(1);
    return i.slide ? t("content.checks.safeZoneAt", { what, n: i.slide }) : t("content.checks.safeZone", { what });
  }
  const slide = opts.withSlide && i.slide ? ` (${t("content.cw.slideN", { n: i.slide })})` : "";
  return `${i.label}${slide}${el ? ` — ${el}` : ""}`;
}
