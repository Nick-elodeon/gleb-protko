"use client";
import { createContext, useContext, type ReactNode } from "react";
import { setClientLocale, type Locale } from "./index";

const Ctx = createContext<Locale>("ru");

/** Язык пользователя для клиентских компонентов: кладёт в `t()` и в контекст. Стоит в корневом `layout.tsx`. */
export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  setClientLocale(locale); // до рендера детей: при SSR и в браузере `t()` уже знает язык
  return <Ctx.Provider value={locale}>{children}</Ctx.Provider>;
}

/** Язык в клиентском компоненте (например, для `Intl`). Строки берите через `t()`. */
export const useLocale = (): Locale => useContext(Ctx);
