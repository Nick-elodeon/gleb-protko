/**
 * Язык интерфейса пользователя для `<html lang>`. Пока в базе нет поля языка (каркас i18n — волна 2, П10), язык читается из cookie
 * `gp_locale` (`ru` | `lv`); нет cookie или значение чужое — `ru`. Когда появится `user.locale`, меняется только `getLocale()`.
 */
export const LOCALES = ["ru", "lv"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "ru";
export const LOCALE_COOKIE = "gp_locale";

export function normalizeLocale(v: string | null | undefined): Locale {
  const x = (v ?? "").trim().toLowerCase().slice(0, 2);
  return (LOCALES as readonly string[]).includes(x) ? (x as Locale) : DEFAULT_LOCALE;
}

export async function getLocale(): Promise<Locale> {
  try {
    const { cookies } = await import("next/headers");
    return normalizeLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  } catch { return DEFAULT_LOCALE; }
}
