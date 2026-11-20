/**
 * Фаза B (03-spec §3.4): `/decisions` → `/` с сохранением query; `/?open=<id>` открывает карточку.
 * Старые ссылки (`/decisions?open=<uuid>` из Telegram) работают бессрочно. Чистая функция: тест `decisions-redirect-open`.
 *
 *   open есть                                → всегда `/?…` (все параметры сохранены)
 *   нет `kind`, вкладка «Ждут меня» (или нет) → `/?…` только если на странице не осталось ничего, кроме карточек решений
 *                                               (отправить вручную, проверить задачу, упоминания): их у главной ленты нет, их не прячем
 *   другие вкладки и `kind`                   → остаются на `/decisions`: у них пока нет нового адреса
 */
export type DecisionsQuery = Record<string, string | string[] | undefined>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function qs(sp: DecisionsQuery, drop: string[] = []): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (drop.includes(k) || v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) u.append(k, x);
  }
  const s = u.toString();
  return s ? `/?${s}` : "/";
}

export function decisionsRedirect(sp: DecisionsQuery, otherItems: number): string | null {
  const open = typeof sp.open === "string" ? sp.open : "";
  if (open && UUID.test(open)) return qs(sp, ["tab", "kind"]);
  const tab = typeof sp.tab === "string" ? sp.tab : "mine";
  if (tab !== "mine" || sp.kind || open) return null;
  return otherItems > 0 ? null : qs(sp, ["tab"]);
}
