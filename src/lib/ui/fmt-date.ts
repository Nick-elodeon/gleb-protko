/** «12 окт 2026» in Riga time. */
export const fmtDate = (iso: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", year: "numeric" }).format(new Date(iso)).replace(" г.", "");
