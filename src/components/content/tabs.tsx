"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { CONTENT_TABS, sectionForV2, visibleTabs } from "@/components/nav-config";
import { t as tl } from "@/i18n";

const REDIRECTED = new Set(["/content/calendar", "/content/approvals"]);

/** Tabs of «Контент»: the list and the feature flags live in nav-config (`CONTENT_TABS`, wave 5). On a phone the strip scrolls inside itself and opens on the current tab. */
export function ContentTabs({ features, v2 = false }: { features?: Record<string, boolean>; v2?: boolean }) {
  const path = usePathname();
  const ref = useRef<HTMLElement>(null);
  const moreRef = useRef<HTMLDetailsElement>(null);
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
  // «Ещё ▾» closes after a pick (the route changes) and on a click anywhere else
  useEffect(() => { moreRef.current?.removeAttribute("open"); }, [path]);
  useEffect(() => {
    const close = (e: MouseEvent) => { const d = moreRef.current; if (d?.open && !d.contains(e.target as Node)) d.removeAttribute("open"); };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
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
  // redesign 13.12 + owner 14.12: the row keeps the main path (План · Посты · Материалы · Монтаж); Очередь, Threads, Знания, Тренды, SEO
  // live under «Ещё ▾»; «+ Новый пост» is a visible button at the right end of the row (never inside «Ещё»).
  // A page opened from «Ещё» shows its own tab in the row too (marked current), so the person sees where he is.
  const main = tabs.filter((t) => !t.cta && (!t.more || path.startsWith(t.href)));
  const extra = tabs.filter((t) => t.more && !t.cta);
  const cta = tabs.filter((t) => t.cta);
  const tabClass = (on: boolean) => clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold", on ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink");
  return (
    <div className="relative mb-6 flex items-end border-b border-line">
      <div className="relative flex min-w-0 flex-1">
      <nav ref={ref} className="flex min-w-0 flex-1 gap-1 overflow-x-auto" aria-label="Разделы контента">
        {main.map((t) => {
          const on = path.startsWith(t.href);
          return <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={tabClass(on)}>{t.label}</Link>;
        })}
      </nav>
      {more.left && <span aria-hidden className="pointer-events-none absolute inset-y-0 left-0 flex w-10 items-center justify-start bg-gradient-to-r from-surface to-transparent pl-1 text-muted sm:hidden">‹</span>}
      {more.right && <span aria-hidden className="pointer-events-none absolute inset-y-0 right-0 flex w-12 items-center justify-end bg-gradient-to-l from-surface to-transparent pr-1 text-base font-bold text-muted sm:hidden">›</span>}
      </div>
      {extra.length > 0 && (
        <details ref={moreRef} className="relative shrink-0" data-testid="content-tabs-more">
          <summary className={clsx(tabClass(false), "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>{tl("common.common.esche")} ▾</summary>
          <div className="absolute right-0 top-full z-30 mt-1 min-w-[12rem] rounded-xl border border-line bg-surface p-1 shadow-lg" role="menu">
            {extra.map((t) => {
              const on = path.startsWith(t.href);
              return <Link key={t.href} href={t.href} role="menuitem" className={clsx("block rounded-lg px-3 py-2 text-sm", on ? "bg-primary/10 font-semibold text-ink" : "text-ink hover:bg-ink/5")}>{t.label}</Link>;
            })}
          </div>
        </details>
      )}
      {cta.map((t) => {
        const on = path.startsWith(t.href);
        return <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} data-testid="content-new-post"
          className="mb-1.5 ml-2 inline-flex min-h-[36px] shrink-0 items-center whitespace-nowrap rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink hover:border-primary">
          <span aria-hidden className="mr-1">+</span>{t.label}</Link>;
      })}
    </div>
  );
}
