import type { RuleKey } from "../settings-defaults";
import { SETTINGS_DEFAULTS } from "../settings-defaults";

type Lang = "lv" | "ru" | "en";

/** Ready-to-send client texts of the rules in the client's language. Only used while the owner has not edited the Russian default. */
const TEXTS: Partial<Record<RuleKey, Record<"lv" | "en", string>>> = {
  quote_followup: {
    lv: "{имя}, labdien! Vai jau paspējāt iepazīties ar mūsu piedāvājumu? Labprāt atbildēsim uz jautājumiem.",
    en: "Hello {имя}! Have you had a chance to look through our offer? We are happy to answer any questions.",
  },
  debt: {
    lv: "{имя}, atgādinām par atlikušo maksājumu pēc pasūtījuma Nr. {номер}: {сумма}.",
    en: "Hello {имя}, a reminder about the remaining balance for order no. {номер}: {сумма}.",
  },
};

/**
 * The template text for a client: the default (Russian) text of the rule is replaced by the Latvian/English one for LV/EN clients.
 * A text the owner edited in Settings is always used as is.
 */
export function localizedRuleText(key: RuleKey, configured: string, lang: Lang | null | undefined): string {
  if (!lang || lang === "ru") return configured;
  const isDefault = configured.trim() === SETTINGS_DEFAULTS.rules[key].text.trim();
  return (isDefault && TEXTS[key]?.[lang]) || configured;
}
