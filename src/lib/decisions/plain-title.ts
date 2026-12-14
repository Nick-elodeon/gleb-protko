/**
 * Round 4 (14.12): the rows of «Ждут вас» in plain words. Stored titles carry internal task numbers («T-646 Собрать слайды…») and
 * old technical names; the person sees neither. Pure.
 */
const OLD: [RegExp, string][] = [
  [/Собрать слайды карусели вручную/gu, "Сделать слайды карусели без ИИ"],
  [/\b2FA\b/gu, "код из приложения"],
];

export function plainTitle(text: string): string {
  let out = text.replace(/(^|[\s:«(])T-\d+\s+/gu, "$1").replace(/\s{2,}/gu, " ");
  for (const [re, to] of OLD) out = out.replace(re, to);
  return out;
}
