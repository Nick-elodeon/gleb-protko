/**
 * Round 3 (14.12): «Проверьте перед одобрением» said «Текст у самого края — deco-opt-ticker-t»: the layer id of the layout. A check names the
 * element as a person sees it — «бегущая строка», «заголовок», «призыв»… — or «элемент на слайде N». Client-safe and pure.
 */
import { t } from "@/i18n";

const RULES: [RegExp, string][] = [
  [/ticker|marquee|running/i, "ticker"], [/plate|badge|tag|chip|label|sticker|pill/i, "plate"], [/sub-?title|subhead/i, "subtitle"], [/head(line|ing)?|title|\bh1\b/i, "headline"],
  [/cta|button|btn/i, "cta"], [/logo|brand-?mark/i, "logo"], [/counter|page-?num|index|pager/i, "counter"], [/price|cost/i, "price"],
  [/bullet|item|list|point/i, "bullet"], [/handle|user-?name|account/i, "handle"],
  [/photo|image|img|picture|bg|background/i, "photo"], [/body|text|copy|para|caption|desc/i, "text"],
];

/** A layer id («deco-opt-ticker-t», «plate-h1», «bullet-2») — not words a person wrote. */
export const looksLikeId = (value: string): boolean => /^[a-z0-9][a-z0-9_:.-]*$/i.test(value.trim()) && (/[-_:.]/.test(value) || /^[a-z]+\d*$/.test(value));

/** The element's name for a person; a detail that already is words stays as it is. */
export function elementName(value: string | null | undefined, slide?: number | null): string {
  const v = (value ?? "").trim();
  if (!v) return "";
  if (!looksLikeId(v)) return v;
  const hit = RULES.find(([re]) => re.test(v));
  return hit ? t(`content.el.${hit[1]}`) : slide ? t("content.el.onSlide", { n: slide }) : t("content.el.any");
}
