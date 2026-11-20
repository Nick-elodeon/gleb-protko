/** Small pure helpers of the approval screens (safe for server and client). */
import { t, intlLocale } from "@/i18n";
const TZ = "Europe/Riga";

export const RISK_WORD = { get low() { return t("decisions.format.nizkiy"); }, get medium() { return t("decisions.format.sredniy"); }, get high() { return t("decisions.format.vysokiy"); } } as const;
/** Literal class names (Tailwind must see them): the 3 px risk bar on the left. */
export const RISK_BAR = { low: "before:bg-risk-low", medium: "before:bg-risk-mid", high: "before:bg-risk-high" } as const;
export const RISK_TEXT = { low: "text-risk-low", medium: "text-risk-mid", high: "text-risk-high" } as const;

/** «осталось 2 дн» / «осталось 5 ч» / «осталось 40 мин» / «срок вышел». */
export function leftLabel(expiresAt: string | null, now = Date.now()): string | null {
  if (!expiresAt) return null;
  const ms = new Date(expiresAt).getTime() - now;
  if (ms <= 0) return t("decisions.format.srokVyshel");
  const min = Math.round(ms / 60_000);
  if (min < 60) return t("decisions.format.ostalosMin", { min: Math.max(1, min) });
  const h = Math.round(min / 60);
  if (h < 48) return t("decisions.format.ostalosCh", { h });
  return t("decisions.format.ostalosDn", { h: Math.round(h / 24) });
}

export const fmtWhen = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "";

export const eur = (cents: number | null) => (cents == null ? "" : `${(cents / 100).toLocaleString(intlLocale(), { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })} €`);

const VIA = { get web() { return t("decisions.format.vBrauzere"); }, get batch() { return t("decisions.format.paketom"); }, get telegram() { return t("decisions.format.vTelegram"); }, get delegate() { return t("decisions.format.poDelegirovaniyu"); }, get system() { return t("decisions.format.avtomaticheski"); } } as const;
export const viaWord = (v: string | null) => (v ? VIA[v as keyof typeof VIA] ?? v : "");

export function resultLine(a: { status: string; decidedByName: string | null; decidedVia: string | null; decidedAt: string | null; closedReason: string | null; rejectReason: string | null }): string {
  const when = fmtWhen(a.decidedAt);
  switch (a.status) {
    case "approved": return t("decisions.format.utverzhdeno", { decidedByName: a.decidedByName ?? "—", decidedVia: viaWord(a.decidedVia), when });
    case "rejected": return t("decisions.format.otkloneno", { decidedByName: a.decidedByName ?? "—", rejectReason: a.rejectReason ? ` · «${a.rejectReason}»` : "", when });
    case "expired": return t("decisions.format.isteklo", { closedReason: a.closedReason ? ` · ${a.closedReason}` : "", when });
    case "cancelled": return t("decisions.format.otozvano", { closedReason: a.closedReason ?? "" });
    case "superseded": return t("decisions.format.zamenenoNovymZaprosom", { closedReason: a.closedReason ? ` · ${a.closedReason}` : "" });
    default: return "";
  }
}
