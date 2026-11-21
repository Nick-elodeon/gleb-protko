/**
 * Names, short sources and «?» texts of the owner numbers (03-spec §5.2). Texts live in `src/messages/{ru,lv}/numbers.json` (`numbers.label.<key>.name|source|tip`).
 */
import { lookup, currentLocale } from "@/i18n";

export type NumKey = "received" | "owed" | "newLeads" | "adLeads" | "adSpend" | "costPerLead" | "platformResults" | "revenueNet" | "altegioEstimate" | "profit";

export type NumLabel = { ru: string; lv: string; tipRu: string; tipLv: string; sourceRu: string; sourceLv: string };

const L = (key: string): NumLabel => {
  const f = (loc: "ru" | "lv", part: "name" | "source" | "tip") => lookup(loc, `numbers.label.${key}.${part}`) ?? "";
  return { ru: f("ru", "name"), lv: f("lv", "name"), tipRu: f("ru", "tip"), tipLv: f("lv", "tip"), sourceRu: f("ru", "source"), sourceLv: f("lv", "source") };
};

export const NUM_LABELS: Record<NumKey, NumLabel> = {
  received: L("received"),
  owed: L("owed"),
  newLeads: L("newLeads"),
  adLeads: L("adLeads"),
  adSpend: L("adSpend"),
  costPerLead: L("costPerLead"),
  platformResults: L("platformResults"),
  revenueNet: L("revenueNet"),
  altegioEstimate: L("altegioEstimate"),
  profit: L("profit"),
};

/** Название числа на языке текущего запроса (экраны); у рассылок язык получателя передаётся явно: `NUM_LABELS[k][locale]`. */
export const numLabelNow = (k: NumKey): string => NUM_LABELS[k][currentLocale()];
