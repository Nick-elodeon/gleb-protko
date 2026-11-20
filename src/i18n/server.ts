/**
 * Язык на сервере. `initLocale()` — в начале страницы и в корневом `layout.tsx`: читает язык пользователя (`users.locale`, до входа cookie
 * `gp_lang`, иначе `ru`) и кладёт его в кэш запроса React, после чего `t()` в любом серверном коде этого запроса отвечает на нужном языке.
 * `withLocale(locale, fn)` — для серверных действий, API и фоновых задач, где страницы нет.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { cache } from "react";
import { installLocaleResolver, type Locale, DEFAULT_LOCALE } from "./index";
import { getLocale, getLocaleFast } from "@/lib/locale";

const als = new AsyncLocalStorage<Locale>();
const holder = cache(() => ({ locale: undefined as Locale | undefined }));

installLocaleResolver(() => als.getStore() ?? holder().locale ?? DEFAULT_LOCALE);

export async function initLocale(): Promise<Locale> {
  const l = await getLocale();
  holder().locale = l;
  return l;
}

export function withLocale<T>(locale: Locale, fn: () => T): T {
  return als.run(locale, fn);
}

/** Серверное действие или API: выполняет `fn` с языком из cookie (без запроса к БД; cookie ставят вход и смена языка в профиле). */
export async function withUserLocale<T>(fn: () => Promise<T>): Promise<T> {
  return withLocale(await getLocaleFast(), fn);
}
