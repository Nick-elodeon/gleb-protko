/** Ответы API «PIN для Telegram» на языке человека (S13). */
import type { Locale } from "../locale";
import { tr } from "./strings";

export type PinApiError = "format" | "weak" | "password" | "many" | "owner";
export function pinApiError(L: Locale, code: PinApiError): string {
  switch (code) {
    case "format": return tr(L, "settings.pin.err.format");
    case "weak": return tr(L, "settings.pin.err.weak");
    case "password": return tr(L, "settings.pin.err.password");
    case "many": return tr(L, "settings.pin.err.many");
    case "owner": return tr(L, "money.panel");
  }
}
