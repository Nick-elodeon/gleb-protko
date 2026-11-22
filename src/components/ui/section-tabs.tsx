import Link from "next/link";
import clsx from "clsx";
import { ScrollStrip } from "./scroll-strip";

export type SectionTab = { href: string; label: string; count?: number; /** Дополнительные пути, на которых вкладка считается активной. */ match?: string[]; /** Флаг функции (`session.features`): вкладка видна, только если он включён. */ flag?: string };

/** Совпадение пути с вкладкой: точный путь или вложенный (`/orders/day/…`), но «длиннейшая» вкладка побеждает. */
export function activeTab(path: string, tabs: SectionTab[], tab?: string | null): string | null {
  // Вкладки на одном адресе различаются параметром `?tab=`: такая вкладка активна только при своём значении.
  if (tab) { const q = tabs.find((t) => t.href === `${path}?tab=${tab}`); if (q) return q.href; }
  let best: { href: string; len: number } | null = null;
  for (const t of tabs) {
    if (t.href.includes("?")) continue;
    for (const base of [t.href.split("?")[0], ...(t.match ?? [])]) {
      const hit = path === base || path.startsWith(base + "/");
      if (hit && (!best || base.length > best.len)) best = { href: t.href, len: base.length };
    }
  }
  return best?.href ?? null;
}

/**
 * Вкладки раздела поверх существующих URL (Клиенты: Люди · Сделки; Заказы: Доска · Выезды…).
 * Ссылки обычные, поэтому работают без JS; активная вкладка считается по пути.
 */
export function SectionTabs({ tabs, active, label = "Вкладки раздела", className }: { tabs: SectionTab[]; active: string | null; label?: string; className?: string }) {
  return (
    <ScrollStrip label={label} className={className} watch={active ?? ""}>
      <ul className="flex min-w-max gap-1">
        {tabs.map((t) => {
          const on = active === t.href;
          return (
            <li key={t.href}>
              <Link href={t.href} aria-current={on ? "page" : undefined}
                className={clsx("-mb-px flex min-h-[44px] items-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-sm font-semibold transition-colors duration-fast",
                  on ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>
                {t.label}
                {!!t.count && t.count > 0 && <span className="num rounded-full bg-surface-sunken px-1.5 text-micro text-muted">{t.count}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </ScrollStrip>
  );
}
