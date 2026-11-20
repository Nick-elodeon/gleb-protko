/**
 * Язык интерфейса (03-spec §9): `users.locale` вошедшего пользователя; до входа — cookie `gp_lang`; иначе `ru`.
 * Для `<html lang>` и серверных строк (`@/i18n/server`). Сам словарь и `t()` — в `@/i18n`.
 */
import { cache } from "react";
import { LOCALES, DEFAULT_LOCALE, normalizeLocale, type Locale } from "@/i18n/core";

export { LOCALES, DEFAULT_LOCALE, normalizeLocale };
export type { Locale };
export const LOCALE_COOKIE = "gp_lang";
/** Прежнее имя cookie (волна 1): читаем, пока старые браузеры не обновятся. */
const LEGACY_LOCALE_COOKIE = "gp_locale";

/** Язык из cookie (без базы): для API и серверных действий, где каждый лишний запрос к БД дорог. */
export async function getLocaleFast(): Promise<Locale> {
  try {
    const { cookies } = await import("next/headers");
    const jar = await cookies();
    return normalizeLocale(jar.get(LOCALE_COOKIE)?.value ?? jar.get(LEGACY_LOCALE_COOKIE)?.value);
  } catch { return DEFAULT_LOCALE; }
}

/** Язык страницы: `users.locale` вошедшего (источник правды), иначе cookie, иначе `ru`. В запросе страницы считается один раз. */
export const getLocale = cache(async (): Promise<Locale> => {
  try {
    const { getSession } = await import("@/lib/auth");
    const s = await getSession();
    if (s?.locale) return s.locale;
  } catch { /* нет БД или сессии: берём cookie */ }
  return getLocaleFast();
});

/** Запоминает язык в cookie: вход и смена языка в профиле. */
export async function setLocaleCookie(locale: Locale): Promise<void> {
  try {
    const { cookies } = await import("next/headers");
    (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 });
  } catch { /* вне запроса cookie не ставим */ }
}
