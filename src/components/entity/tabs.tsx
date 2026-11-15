"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import clsx from "clsx";

export type EntityTab = { key: string; label: string; count?: number; alert?: boolean };

/**
 * Вкладки карточки-страницы (≤5–6, SPEC §2.1): состояние в `?tab=`, первая вкладка — без параметра.
 * Остальные параметры адреса сохраняются; на телефоне — лента с прокруткой.
 */
export function EntityTabs({ tabs, active }: { tabs: EntityTab[]; active: string }) {
  const path = usePathname();
  const sp = useSearchParams();
  const href = (key: string) => {
    const q = new URLSearchParams(sp.toString());
    q.delete("pay");
    if (key === tabs[0]?.key) q.delete("tab"); else q.set("tab", key);
    const s = q.toString();
    return s ? `${path}?${s}` : path;
  };
  return (
    <nav aria-label="Вкладки карточки" className="-mx-4 mb-5 overflow-x-auto border-b border-line px-4 md:-mx-0 md:px-0">
      <ul className="flex min-w-max gap-1">
        {tabs.map((t) => {
          const on = t.key === active;
          return (
            <li key={t.key}>
              <Link href={href(t.key)} scroll={false} aria-current={on ? "page" : undefined} data-tab={t.key}
                className={clsx("-mb-px flex min-h-[44px] items-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-sm font-semibold transition-colors duration-fast",
                  on ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>
                {t.label}
                {!!t.count && t.count > 0 && <span className={clsx("num rounded-full px-1.5 text-[11px]", t.alert ? "bg-bad/10 text-bad" : "bg-surface-sunken text-muted")}>{t.count}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
