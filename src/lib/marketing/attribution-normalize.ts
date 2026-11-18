/**
 * Source normalization (M1-8; 08-tracking-attribution §3, P1-14): one dictionary for «откуда пришёл человек».
 * Rules fixed by the plan:
 *   - a deal with `source = web` and no UTM / campaign is NOT «сайт»: it is `unknown` (a form on Tilda does not say who brought the visitor);
 *   - `meta_lead` (Lead Ads form) is `meta` with certainty;
 *   - the chat channels (instagram DM, whatsapp, telegram, phone, email, sms) are where the conversation happened, not where the person came from: `unknown`;
 *   - the answer of the client («Откуда узнали?») fills in only what the tracking could not name; it never overrides a tracked source.
 * Pure: no I/O.
 */
export const SOURCE_KEYS = ["meta", "google", "social", "referral", "site", "offline", "other", "unknown"] as const;
export type SourceKey = (typeof SOURCE_KEYS)[number];
export const SOURCE_LABEL: Record<SourceKey, string> = {
  meta: "Реклама Meta", google: "Реклама Google", social: "Соцсети без рекламы", referral: "Рекомендация", site: "Сайт и поиск", offline: "Оффлайн", other: "Другое", unknown: "Не определён",
};

/** Chips of «Откуда узнали?» (one tap; the same list for both businesses plus one extra each). */
export type HowFoundChip = { key: string; label: string; source: SourceKey };
const COMMON: HowFoundChip[] = [
  { key: "instagram", label: "Instagram", source: "social" },
  { key: "facebook", label: "Facebook", source: "social" },
  { key: "google", label: "Google", source: "google" },
  { key: "friends", label: "Друзья, рекомендация", source: "referral" },
  { key: "site", label: "Сайт", source: "site" },
  { key: "passing", label: "Проходил(а) мимо", source: "offline" },
  { key: "returning", label: "Уже был(а) у вас", source: "other" },
  { key: "other", label: "Другое", source: "other" },
  { key: "dont_remember", label: "Не помню", source: "unknown" },
];
export const HOW_FOUND_CHIPS: Record<"polar" | "homestory", HowFoundChip[]> = {
  polar: [...COMMON.slice(0, 5), { key: "club_member", label: "Знакомый из клуба", source: "referral" }, ...COMMON.slice(5)],
  homestory: [...COMMON.slice(0, 5), { key: "designer", label: "Дизайнер или прораб", source: "referral" }, ...COMMON.slice(5)],
};
export const allChips = (): HowFoundChip[] => [...new Map([...HOW_FOUND_CHIPS.polar, ...HOW_FOUND_CHIPS.homestory].map((c) => [c.key, c])).values()];
export const chipByKey = (key: string): HowFoundChip | undefined => allChips().find((c) => c.key === key);

const UTM_META = /^(?:meta|facebook|fb|ig|instagram|an|fbig|facebook[-_ ]?ads|instagram[-_ ]?ads)$/i;
const UTM_GOOGLE = /^(?:google|adwords|g|google[-_ ]?ads|gads|youtube)$/i;
const UTM_PAID = /^(?:cpc|paid|ppc|paid[-_ ]?social|cpm|ads?)$/i;

export type SourceInput = {
  /** `deals.source` / `contacts.source`: the channel enum. */
  channel?: string | null;
  campaign?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  /** The chip key of «Откуда узнали?». */
  howFound?: string | null;
};
export type SourceResult = { key: SourceKey; label: string; via: "tracked" | "declared" | "none"; reason: string };

const res = (key: SourceKey, via: SourceResult["via"], reason: string): SourceResult => ({ key, label: SOURCE_LABEL[key], via, reason });

export function normalizeSource(i: SourceInput): SourceResult {
  const ch = (i.channel ?? "").toLowerCase();
  const us = (i.utmSource ?? "").trim();
  const um = (i.utmMedium ?? "").trim();
  if (ch === "meta_lead") return res("meta", "tracked", "форма Lead Ads");
  if (us) {
    if (UTM_META.test(us)) return res("meta", "tracked", `UTM source=${us}`);
    if (UTM_GOOGLE.test(us)) return UTM_PAID.test(um) || !um ? res("google", "tracked", `UTM source=${us}`) : res("site", "tracked", `UTM source=${us}, medium=${um}`);
    if (/^(?:newsletter|email|mail)$/i.test(us)) return res("other", "tracked", `UTM source=${us}`);
    return res("other", "tracked", `UTM source=${us}`);
  }
  if (i.campaign && i.campaign.trim()) return res("meta", "tracked", "в сделке указана кампания");
  const chip = i.howFound ? chipByKey(i.howFound) : undefined;
  if (chip && chip.source !== "unknown") return res(chip.source, "declared", `ответ клиента: ${chip.label}`);
  if (ch === "web") return res("unknown", "none", "заявка с сайта без UTM: источник неизвестен");
  return res("unknown", "none", chip ? "клиент не помнит" : "источник не зафиксирован");
}

/** A short «как определено» for a table cell. */
export const VIA_LABEL: Record<SourceResult["via"], string> = { tracked: "по метке", declared: "по ответу клиента", none: "не определено" };
