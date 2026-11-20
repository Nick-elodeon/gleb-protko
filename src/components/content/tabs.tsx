"use client";
import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { CONTENT_TABS, sectionForV2, visibleTabs } from "@/components/nav-config";

const REDIRECTED = new Set(["/content/calendar", "/content/approvals"]);

/** Tabs of «Контент»: the list and the feature flags live in nav-config (`CONTENT_TABS`, wave 5). On a phone the strip scrolls inside itself and opens on the current tab. */
export function ContentTabs({ features, v2 = false }: { features?: Record<string, boolean>; v2?: boolean }) {
  const path = usePathname();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>("[aria-current]");
    if (el && ref.current) {
      const nav = ref.current, a = el.getBoundingClientRect(), n = nav.getBoundingClientRect();
      nav.scrollLeft = Math.max(0, nav.scrollLeft + (a.left - n.left) - (nav.clientWidth - a.width) / 2);
    }
  }, [path]);
  if (/^\/content\/posts\//.test(path)) return null;
  // ui.owner_v2: на «Плане», «Материалах» и «Опубликовано» вкладки уже рисует оболочка (одна строка). Вторую не добавляем.
  if (v2 && sectionForV2(path)?.id === "content") return null;
  // «Календарь» и «Согласования» — редиректы (next.config): календарь стал видом «План», согласования — лентой «Решения».
  const tabs = visibleTabs(CONTENT_TABS, features).filter((t) => !REDIRECTED.has(t.href));
  return (
    <nav ref={ref} className="mb-6 flex gap-1 overflow-x-auto border-b border-line" aria-label="Разделы контента">
      {tabs.map((t) => {
        const on = path.startsWith(t.href);
        return <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold", on ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>{t.label}</Link>;
      })}
    </nav>
  );
}
