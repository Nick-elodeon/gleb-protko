/**
 * Публичный вход i18n (03-spec §9). `t(ключ, параметры)` отдаёт строку на языке текущего запроса:
 *   — сервер (RSC, серверные функции): язык кладёт `initLocale()` / `withLocale()` из `@/i18n/server`;
 *   — браузер и SSR клиентских компонентов: язык кладёт `<I18nProvider>` (один раз на рендер; клиентский код вне провайдера видит `ru`).
 * Язык получателя вне запроса (бот, дайджест, уведомления) передаётся явно: `tr(locale, ключ, параметры)`.
 */
import { tr as trCore, type Locale, type Params, DEFAULT_LOCALE } from "./core";

export { tr, plural, format, lookup, normalizeLocale, LOCALES, DEFAULT_LOCALE } from "./core";
export type { Locale, Param, Params } from "./core";

let clientLocale: Locale = DEFAULT_LOCALE;
// По умолчанию язык берётся у провайдера (браузер и SSR клиентских компонентов); сервер подменяет это в `@/i18n/server`.
let resolver: () => Locale = () => clientLocale;

/** Серверная часть подключает свой способ узнать язык запроса (`@/i18n/server`). */
export function installLocaleResolver(fn: () => Locale): void {
  resolver = fn;
}
/** Клиентская часть (`<I18nProvider>`) запоминает язык пользователя; серверный резолвер им не пользуется. */
export function setClientLocale(l: Locale): void {
  clientLocale = l;
}
export const currentLocale = (): Locale => resolver();

/** Строка на языке текущего запроса. */
export function t(key: string, params?: Params): string {
  return trCore(resolver(), key, params);
}

/** Язык для `Intl` и `toLocaleString`: даты, числа, валюта на языке пользователя. */
export const INTL_LOCALE: Record<Locale, string> = { ru: "ru-RU", lv: "lv-LV" };
export function intlLocale(): string {
  return INTL_LOCALE[resolver()];
}
