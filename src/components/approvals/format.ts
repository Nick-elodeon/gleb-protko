/** Small pure helpers of the approval screens (safe for server and client). */
const TZ = "Europe/Riga";

export const RISK_WORD = { low: "низкий", medium: "средний", high: "высокий" } as const;
/** Literal class names (Tailwind must see them): the 3 px risk bar on the left. */
export const RISK_BAR = { low: "before:bg-risk-low", medium: "before:bg-risk-mid", high: "before:bg-risk-high" } as const;
export const RISK_TEXT = { low: "text-risk-low", medium: "text-risk-mid", high: "text-risk-high" } as const;

/** «осталось 2 дн» / «осталось 5 ч» / «осталось 40 мин» / «срок вышел». */
export function leftLabel(expiresAt: string | null, now = Date.now()): string | null {
  if (!expiresAt) return null;
  const ms = new Date(expiresAt).getTime() - now;
  if (ms <= 0) return "срок вышел";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `осталось ${Math.max(1, min)} мин`;
  const h = Math.round(min / 60);
  if (h < 48) return `осталось ${h} ч`;
  return `осталось ${Math.round(h / 24)} дн`;
}

export const fmtWhen = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "";

export const eur = (cents: number | null) => (cents == null ? "" : `${(cents / 100).toLocaleString("ru-RU", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })} €`);

const VIA = { web: "в браузере", batch: "пакетом", telegram: "в Telegram", delegate: "по делегированию", system: "автоматически" } as const;
export const viaWord = (v: string | null) => (v ? VIA[v as keyof typeof VIA] ?? v : "");

export function resultLine(a: { status: string; decidedByName: string | null; decidedVia: string | null; decidedAt: string | null; closedReason: string | null; rejectReason: string | null }): string {
  const when = fmtWhen(a.decidedAt);
  switch (a.status) {
    case "approved": return `Утверждено · ${a.decidedByName ?? "—"} · ${viaWord(a.decidedVia)} · ${when}`;
    case "rejected": return `Отклонено · ${a.decidedByName ?? "—"}${a.rejectReason ? ` · «${a.rejectReason}»` : ""} · ${when}`;
    case "expired": return `Истекло${a.closedReason ? ` · ${a.closedReason}` : ""} · ${when}`;
    case "cancelled": return `Отозвано · ${a.closedReason ?? ""}`;
    case "superseded": return `Заменено новым запросом${a.closedReason ? ` · ${a.closedReason}` : ""}`;
    default: return "";
  }
}
