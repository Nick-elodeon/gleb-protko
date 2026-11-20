/**
 * Язык интерфейса (03-spec §9): `users.locale` вошедшего пользователя; до входа — cookie `gp_lang`; иначе `ru`.
 * Для `<html lang>` и серверных строк (`@/i18n/server`). Сам словарь и `t()` — в `@/i18n`.
 */
import { LOCALES, DEFAULT_LOCALE, normalizeLocale, type Locale } from "@/i18n/core";

export { LOCALES, DEFAULT_LOCALE, normalizeLocale };
export type { Locale };
export const LOCALE_COOKIE = "gp_lang";
/** Прежнее имя cookie (волна 1): читаем, пока старые браузеры не обновятся. */
const LEGACY_LOCALE_COOKIE = "gp_locale";

export async function getLocale(): Promise<Locale> {
  try {
    const { cookies } = await import("next/headers");
    const jar = await cookies();
    try {
      const { getSession } = await import("@/lib/auth");
      const s = await getSession();
      if (s?.locale) return s.locale;
    } catch { /* нет БД/сессии: берём cookie */ }
    return normalizeLocale(jar.get(LOCALE_COOKIE)?.value ?? jar.get(LEGACY_LOCALE_COOKIE)?.value);
  } catch { return DEFAULT_LOCALE; }
}
