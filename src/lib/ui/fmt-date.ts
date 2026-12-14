import { intlLocale } from "@/i18n";

/**
 * «9 июля 2026» in Riga time — round 4: one date word for «Фото и видео» (genitive month in full, as the day headers «9 июля, чт»;
 * no «июл.» next to «июля»). The language follows the user (LV: «2026. gada 9. jūlijs»).
 */
export const fmtDate = (iso: string) => new Intl.DateTimeFormat(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "long", year: "numeric" }).format(new Date(iso)).replace(/\s?г\.$/u, "");
