/**
 * Разбор имени объявления по конвенции `09` §5.5: `PRC_P-CHOICE_R20_HOBJ_TRN_RU_v1_2611` = бизнес_угол_формат+длина_хук_персонаж_язык_версия_ГГММ.
 * The name is only a HINT (раздел 10, Р-6): the truth is `creative_tags`. Anything that does not match returns null — no guessing.
 */
import type { Business } from "@/lib/db/schema";
import { ANGLES, CHARACTER_CODES, FORMAT_CODES, HOOK_CODES } from "./catalog";

export type ParsedAdName = {
  business: Business; angle: string; format: string; lengthBucket: string | null; hookType: string; character: string; lang: "ru" | "lv" | "en"; version: string; yymm: string;
};

const BIZ: Record<string, Business> = { PRC: "polar", POLAR: "polar", HS: "homestory", HOMESTORY: "homestory" };
const bucket = (sec: number) => (sec <= 15 ? "≤15" : sec <= 30 ? "16-30" : "31-60");

export function parseAdName(name: string): ParsedAdName | null {
  const parts = name.trim().toUpperCase().split("_");
  if (parts.length !== 8) return null;
  const [b, angle, fmt, hook, ch, lang, ver, yymm] = parts;
  const business = BIZ[b];
  if (!business) return null;
  if (!(ANGLES[business] as readonly string[]).includes(angle)) return null;
  const fm = fmt.match(/^(RSA|SH|[RCPSG])(\d{1,3})?$/);
  if (!fm) return null;
  const base = FORMAT_CODES[fm[1]];
  const sec = fm[2] ? Number(fm[2]) : null;
  const format = base === "reel" ? (sec != null && sec > 15 ? "reel30" : "reel15") : base;
  const hookType = HOOK_CODES[hook];
  const character = CHARACTER_CODES[ch];
  if (!hookType || !character) return null;
  if (!["RU", "LV", "EN"].includes(lang)) return null;
  if (!/^V\d{1,3}$/.test(ver) || !/^\d{4}$/.test(yymm)) return null;
  return { business, angle, format, lengthBucket: sec != null ? bucket(sec) : null, hookType, character, lang: lang.toLowerCase() as "ru" | "lv" | "en", version: ver.toLowerCase(), yymm };
}
