/** Consent purposes: labels and the mapping to the legacy `contacts.consent` cache keys. Pure (safe for client components). */
import type { ConsentPurpose, ConsentSource } from "../db/schema/consent";

export const PURPOSE_LABEL: Record<ConsentPurpose, string> = {
  marketing_whatsapp: "Рассылки: WhatsApp", marketing_email: "Рассылки: e-mail", marketing_sms: "Рассылки: SMS",
  marketing_telegram: "Рассылки: Telegram", marketing_instagram: "Рассылки: Instagram",
  data_processing: "Обработка персональных данных", health_data: "Сведения о здоровье (анкета)",
  photo_work: "Фото работы", photo_portfolio: "Фото в портфолио", photo_social: "Публикация фото в соцсетях", ai_processing: "Обработка ИИ",
  photo_organic: "Фото в соцсетях и на сайте", photo_paid_ads: "Фото в платной рекламе",
  ad_matching: "Передача данных рекламным платформам для измерения (Meta, Google)",
};

export const SOURCE_LABEL: Record<ConsentSource, string> = {
  form: "форма на сайте", chat: "переписка", staff: "отметил сотрудник", link: "ссылка клиента", import: "импорт", web_banner: "баннер cookie на сайте",
};

/** Marketing purposes by channel; the cache key in `contacts.consent` is the channel itself. */
export const MARKETING_PURPOSE: Record<string, ConsentPurpose> = {
  whatsapp: "marketing_whatsapp", email: "marketing_email", sms: "marketing_sms", telegram: "marketing_telegram", instagram: "marketing_instagram",
};
export const MARKETING_PURPOSES = Object.values(MARKETING_PURPOSE);
export const isMarketingPurpose = (p: string): boolean => (MARKETING_PURPOSES as string[]).includes(p);
/** `marketing_whatsapp` → `whatsapp`. */
export const cacheKey = (p: ConsentPurpose): string | null => (isMarketingPurpose(p) ? p.slice("marketing_".length) : null);

export const CHANNEL_WORD: Record<string, string> = { whatsapp: "WhatsApp", email: "e-mail", sms: "SMS", telegram: "Telegram", instagram: "Instagram" };

/**
 * Automatic messages that count as marketing (need a marketing consent). Everything else the engine sends is service
 * (booking, reminder, order status, waiver link): STOP never blocks it. Matches the `refKey` of the draft task.
 */
export const MARKETING_REF = /^(auto:(winback_30|clean_again|birthday)|campaign:|rule:(winback|clean_again))/;
export const isMarketingRef = (refKey: string | null | undefined): boolean => !!refKey && MARKETING_REF.test(refKey);

/**
 * Inbound «STOP»: the whole message is a stop word (RU / LV / EN). A longer text that merely contains the word is a normal
 * conversation and never withdraws a consent by itself.
 */
const STOP_WORDS = new Set([
  "stop", "стоп", "отписаться", "отписаться от рассылки", "отписка", "отпишите меня", "не пишите", "не пишите мне", "unsubscribe", "unsub", "opt out", "optout",
  "atteikties", "atrakstities", "atcelt abonesanu", "nesutiet", "stop reklama", "stop рассылка",
]);
export const isStopMessage = (text: string): boolean => {
  const t = text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
  return t.length > 0 && t.length <= 40 && STOP_WORDS.has(t);
};
