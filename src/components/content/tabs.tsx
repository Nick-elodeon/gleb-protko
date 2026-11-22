"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { CONTENT_TABS, sectionForV2, visibleTabs } from "@/components/nav-config";

const REDIRECTED = new Set(["/content/calendar", "/content/approvals"]);

/** Tabs of «Контент»: the list and the feature flags live in nav-config (`CONTENT_TABS`, wave 5). On a phone the strip scrolls inside itself and opens on the current tab. */
export function ContentTabs({ features, v2 = false }: { features?: Record<string, boolean>; v2?: boolean }) {
  const path = usePathname();
  const ref = useRef<HTMLElement>(null);
  // Есть ли ещё вкладки за краем строки (на телефоне): справа/слева показываем затухание со стрелкой.
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const upd = () => setMore({ left: nav.scrollLeft > 4, right: nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 4 });
    upd();
    nav.addEventListener("scroll", upd, { passive: true });
    window.addEventListener("resize", upd);
    return () => { nav.removeEventListener("scroll", upd); window.removeEventListener("resize", upd); };
  }, [path]);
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
    <div className="relative mb-6">
      <nav ref={ref} className="flex gap-1 overflow-x-auto border-b border-line" aria-label="Разделы контента">
        {tabs.map((t) => {
          const on = path.startsWith(t.href);
          return <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold", on ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>{t.label}</Link>;
        })}
      </nav>
      {more.left && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 flex w-10 items-center justify-start bg-gradient-to-r from-surface to-transparent pl-1 text-muted sm:hidden">‹</span>}
      {more.right && <span aria-hidden className="pointer-events-none absolute inset-y-0 right-0 flex w-12 items-center justify-end bg-gradient-to-l from-surface to-transparent pr-1 text-base font-bold text-muted sm:hidden">›</span>}
    </div>
  );
}
