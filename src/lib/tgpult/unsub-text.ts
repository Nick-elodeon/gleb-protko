/** Тексты S14 на языке получателя (лента владельца и менеджеров, журнал шлюза). Живут рядом с остальными строками бота. */
import type { Locale } from "../locale";
import { tr } from "./strings";

export const unsubTexts = (L: Locale, yes: boolean, name: string) => ({
  ...(yes ? { title: tr(L, "unsub.title"), body: tr(L, "unsub.body", { name }) } : { title: tr(L, "unsub.maybe.title"), body: tr(L, "unsub.maybe.body", { name }) }),
  open: tr(L, "btn.open"),
});

/** Причина в журнале, когда автосообщение остановлено (для журнала владельца: по-русски). */
export const unsubBlockReason = (L: Locale = "ru") => tr(L, "unsub.reason.auto");
