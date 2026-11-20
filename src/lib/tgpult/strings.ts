/**
 * Строки бота по языку получателя (`users.locale`, 03-spec §9). Словари — общие: `src/messages/{ru,lv}/bot.json` (ключи `bot.*`), ядро — `@/i18n`.
 * Нет LV-строки — берётся RU (экран не ломается). Склонения: ICU-ветки в самой строке (`{n, plural, one{…} few{…} other{…}}`)
 * или `plural(locale, n, forms)` для редких мест. Здесь только короткие имена, чтобы вызовы бота не менялись.
 */
import { normalizeLocale, tr as trCore, plural as pluralCore, type Locale, type Params } from "@/i18n";

export const localeOf = (u: { locale?: string | null } | null | undefined): Locale => normalizeLocale(u?.locale);

/** Строка бота по ключу без префикса (`"brief.title"` = `bot.brief.title`) и языку получателя. */
export const tr = (locale: Locale, key: string, params?: Params): string => trCore(locale, `bot.${key}`, params);

export const plural = pluralCore;

export const ACTIONS_WORD = { ru: ["действие", "действия", "действий"], lv: ["darbību", "darbības"] } as { ru: [string, string, string]; lv: [string, string] };
