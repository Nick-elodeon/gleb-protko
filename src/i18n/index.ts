/**
 * Публичный вход i18n (03-spec §9). `t(ключ, параметры)` отдаёт строку на языке текущего запроса:
 *   — сервер (RSC, серверные функции): язык кладёт `initLocale()` / `withLocale()` из `@/i18n/server`;
 *   — браузер и SSR клиентских компонентов: язык кладёт `<I18nProvider>`.
 * Язык получателя вне запроса (бот, дайджест, уведомления) передаётся явно: `tr(locale, ключ, параметры)`.
 */
import { tr as trCore, type Locale, type Params, DEFAULT_LOCALE } from "./core";

export { tr, plural, format, lookup, normalizeLocale, LOCALES, DEFAULT_LOCALE } from "./core";
export type { Locale, Param, Params } from "./core";

let resolver: () => Locale = () => DEFAULT_LOCALE;
let clientLocale: Locale = DEFAULT_LOCALE;

/** Серверная часть подключает свой способ узнать язык запроса (`@/i18n/server`). */
export function installLocaleResolver(fn: () => Locale): void {
  resolver = fn;
}
/** Клиентская часть (`<I18nProvider>`) запоминает язык пользователя; серверный резолвер им не пользуется. */
export function setClientLocale(l: Locale): void {
  clientLocale = l;
  if (typeof window !== "undefined") resolver = () => clientLocale;
}
export const currentLocale = (): Locale => resolver();

/** Строка на языке текущего запроса. */
export function t(key: string, params?: Params): string {
  return trCore(resolver(), key, params);
}
